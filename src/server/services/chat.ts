// Members-only chat rooms (FR-06, NFR-02). The flow that confirms a meeting creates its room with
// exactly the confirmed members (`createRoom`). Every read, post and live subscription checks
// membership here: a non-member gets 403, a missing room 404. Messages get a server-assigned `seq`
// and are pushed live to subscribed members once their transaction commits.
import type {
  ChatMemberView,
  ChatMessageView,
  ChatRoomListItem,
  ChatRoomResponse,
  ChatRoomSummary,
  ChatRoomsResponse,
} from '../../shared/api.ts';
import { categoryLabel, type CategoryId, type DistrictId, type MeetingStatus } from '../../shared/domain.ts';
import { ageBand } from '../../shared/match-text.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { afterCommit, transaction } from '../db.ts';
import { forbidden, notFound, validationError } from '../http/errors.ts';
import { POLICY } from '../policy.ts';
import type { RealtimeConnection } from '../realtime.ts';
import { notify } from './notifications.ts';
import { initializeAttendance } from './attendance.ts';
import { scheduleMention } from './chat-bot.ts';
import { ageOf } from './users.ts';

export interface MessageRow {
  id: number;
  seq: number;
  sender_id: string | null;
  nickname: string | null;
  body: string;
  labels: string;
  created_at: string;
}

const MESSAGE_SELECT = `SELECT m.id, m.seq, m.sender_id, u.nickname, m.body, m.labels, m.created_at
  FROM chat_messages m LEFT JOIN users u ON u.id = m.sender_id`;

function toMessageView(row: MessageRow, viewerId: string): ChatMessageView {
  return {
    seq: row.seq,
    kind: row.sender_id === null ? 'bot' : 'member',
    sender: row.nickname,
    mine: row.sender_id === viewerId,
    body: row.body,
    labels: JSON.parse(row.labels) as string[],
    createdAt: row.created_at,
  };
}

// ---------- Rooms ----------

/**
 * Opens the chat room of a confirmed meeting with exactly its members and tells each of them
 * (`room_opened`). Call it inside the transaction that confirms the meeting.
 */
export function createRoom(app: AppContext, meetingId: string): void {
  transaction(app.db, () => {
    const meeting = app.db
      .prepare('SELECT m.status, m.category, m.starts_at FROM meetings m WHERE m.id = ?')
      .get(meetingId) as { status: MeetingStatus; category: CategoryId; starts_at: string } | undefined;
    if (!meeting) throw new Error(`meeting ${meetingId} does not exist`);
    if (meeting.status !== 'confirmed') throw new Error(`only a confirmed meeting gets a chat room (${meetingId} is ${meeting.status})`);
    app.db.prepare('INSERT INTO chat_rooms (id, created_at) VALUES (?, ?)').run(meetingId, app.clock.now().toISOString());
    initializeAttendance(app, meetingId);
    const members = app.db.prepare('SELECT user_id FROM meeting_members WHERE meeting_id = ? ORDER BY request_id').all(meetingId) as {
      user_id: string;
    }[];
    const insertMember = app.db.prepare('INSERT INTO chat_room_members (room_id, user_id) VALUES (?, ?)');
    for (const m of members) {
      insertMember.run(meetingId, m.user_id);
      notify(app, m.user_id, {
        type: 'room_opened',
        title: '채팅방이 열렸습니다',
        body: `${categoryLabel(meeting.category)} 모임(${formatSeoulDateTime(meeting.starts_at)}) 멤버 ${members.length}명 전용 채팅방입니다. 연락처 없이 일정과 역할을 정해 보세요.`,
        link: `/chat/${meetingId}`,
      });
    }
  });
}

/** The room's member ids, or 404 when the room does not exist. */
function memberIds(app: AppContext, roomId: string): Set<string> {
  const room = app.db.prepare('SELECT id FROM chat_rooms WHERE id = ?').get(roomId);
  if (!room) throw notFound('채팅방을 찾을 수 없습니다.');
  const rows = app.db.prepare('SELECT user_id FROM chat_room_members WHERE room_id = ?').all(roomId) as { user_id: string }[];
  return new Set(rows.map((r) => r.user_id));
}

/** 404 for a missing room, 403 for a user who is not one of its confirmed members. */
export function requireMember(app: AppContext, userId: string, roomId: string): void {
  if (!memberIds(app, roomId).has(userId)) throw forbidden('채팅방 멤버만 볼 수 있습니다.');
}

export function roomExists(app: AppContext, roomId: string): boolean {
  return app.db.prepare('SELECT 1 FROM chat_rooms WHERE id = ?').get(roomId) !== undefined;
}

function roomSummary(app: AppContext, roomId: string): ChatRoomSummary {
  const row = app.db
    .prepare(
      `SELECT r.id, m.category, m.status, m.starts_at, m.ends_at, m.escrow_amount, v.name AS venue_name, v.district AS venue_district,
         (SELECT COUNT(*) FROM chat_room_members cm WHERE cm.room_id = r.id) AS member_count
       FROM chat_rooms r JOIN meetings m ON m.id = r.id LEFT JOIN venues v ON v.id = m.venue_id
       WHERE r.id = ?`,
    )
    .get(roomId) as
    | {
        id: string;
        category: CategoryId;
        status: MeetingStatus;
        starts_at: string;
        ends_at: string;
        escrow_amount: number;
        venue_name: string | null;
        venue_district: DistrictId | null;
        member_count: number;
      }
    | undefined;
  if (!row) throw notFound('채팅방을 찾을 수 없습니다.');
  return {
    id: row.id,
    category: row.category,
    meetingStatus: row.status,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    venue: row.venue_name !== null && row.venue_district !== null ? { name: row.venue_name, district: row.venue_district } : null,
    memberCount: row.member_count,
    escrow: { amount: row.escrow_amount, held: row.status === 'confirmed' },
  };
}

/** Members as other members see them: 닉네임, 숙련도, manner and age band only. */
export function listMembers(app: AppContext, userId: string, roomId: string): ChatMemberView[] {
  requireMember(app, userId, roomId);
  const rows = app.db
    .prepare(
      `SELECT u.nickname, u.birth_year, mm.skill, mm.manner
       FROM chat_room_members cm
       JOIN users u ON u.id = cm.user_id
       JOIN meeting_members mm ON mm.meeting_id = cm.room_id AND mm.user_id = cm.user_id
       WHERE cm.room_id = ? ORDER BY mm.request_id`,
    )
    .all(roomId) as { nickname: string; birth_year: number; skill: number; manner: number }[];
  return rows.map((r) => ({ nickname: r.nickname, skill: r.skill, manner: r.manner, ageBand: ageBand(ageOf(app, r.birth_year)) }));
}

function lastReadSeq(app: AppContext, userId: string, roomId: string): number {
  const row = app.db.prepare('SELECT last_read_seq FROM chat_room_members WHERE room_id = ? AND user_id = ?').get(roomId, userId) as
    | { last_read_seq: number }
    | undefined;
  return row?.last_read_seq ?? 0;
}

/** Messages after `afterSeq` that someone else sent (the bot included). */
function unreadCount(app: AppContext, userId: string, roomId: string): number {
  const row = app.db
    .prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE room_id = ? AND seq > ? AND (sender_id IS NULL OR sender_id <> ?)')
    .get(roomId, lastReadSeq(app, userId, roomId), userId) as { n: number };
  return row.n;
}

/** My rooms, most recent activity first, with the last message and my unread count. */
export function listRooms(app: AppContext, userId: string): ChatRoomsResponse {
  const rooms = app.db
    .prepare(
      `SELECT r.id, COALESCE((SELECT MAX(id) FROM chat_messages WHERE room_id = r.id), 0) AS last_message_id
       FROM chat_rooms r JOIN chat_room_members cm ON cm.room_id = r.id
       WHERE cm.user_id = ? ORDER BY last_message_id DESC, r.rowid DESC`,
    )
    .all(userId) as { id: string; last_message_id: number }[];
  const lastMessage = app.db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`);
  const items: ChatRoomListItem[] = rooms.map((r) => {
    const row = r.last_message_id > 0 ? (lastMessage.get(r.last_message_id) as unknown as MessageRow) : null;
    return { ...roomSummary(app, r.id), lastMessage: row && toMessageView(row, userId), unread: unreadCount(app, userId, r.id) };
  });
  return { rooms: items };
}

/** The room screen: header summary, members and the whole history. */
export function getRoom(app: AppContext, userId: string, roomId: string): ChatRoomResponse {
  const members = listMembers(app, userId, roomId);
  return {
    room: roomSummary(app, roomId),
    members,
    messages: messagesAfter(app, userId, roomId, 0),
    lastReadSeq: lastReadSeq(app, userId, roomId),
  };
}

// ---------- Messages ----------

function messagesAfter(app: AppContext, viewerId: string, roomId: string, afterSeq: number): ChatMessageView[] {
  const rows = app.db.prepare(`${MESSAGE_SELECT} WHERE m.room_id = ? AND m.seq > ? ORDER BY m.seq`).all(roomId, afterSeq) as unknown as MessageRow[];
  return rows.map((row) => toMessageView(row, viewerId));
}

/** Parses a `seq` from a query string or body: a non-negative integer. */
export function parseSeq(value: unknown, field: string): number {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw validationError({ [field]: '메시지 순번이 올바르지 않습니다.' });
  return n;
}

/** History after `afterSeq` (0 for all), oldest first — what a reconnecting client missed. */
export function listMessages(app: AppContext, userId: string, roomId: string, afterSeq: number): ChatMessageView[] {
  requireMember(app, userId, roomId);
  return messagesAfter(app, userId, roomId, afterSeq);
}

export interface NewMessage {
  /** The sending member, or null for the AI manager bot. */
  senderId: string | null;
  /** Bot messages: one key per bot message kind, so a retried bot job posts each once. */
  botKey: string | null;
  body: string;
  labels: string[];
}

/**
 * Appends a message with the next `seq` and, once committed, pushes it to the room's subscribed
 * members. Returns null when a bot message with this key was already posted.
 */
export function appendMessage(app: AppContext, roomId: string, message: NewMessage): MessageRow | null {
  return transaction(app.db, () => {
    if (message.botKey !== null) {
      const posted = app.db.prepare('SELECT 1 FROM chat_messages WHERE room_id = ? AND bot_key = ?').get(roomId, message.botKey);
      if (posted) return null;
    }
    const { next } = app.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM chat_messages WHERE room_id = ?').get(roomId) as {
      next: number;
    };
    const { id } = app.db
      .prepare('INSERT INTO chat_messages (room_id, seq, sender_id, bot_key, body, labels, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
      .get(roomId, next, message.senderId, message.botKey, message.body, JSON.stringify(message.labels), app.clock.now().toISOString()) as {
      id: number;
    };
    const row = app.db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(id) as unknown as MessageRow;
    afterCommit(app.db, () => {
      app.realtime.toRoom(roomId, memberIds(app, roomId), (viewerId) => ({ type: 'message', roomId, message: toMessageView(row, viewerId) }));
    });
    return row;
  });
}

/** A member's message: 1 to POLICY.chat.maxMessageLength characters after trimming. */
export function postMessage(app: AppContext, userId: string, roomId: string, input: unknown): ChatMessageView {
  requireMember(app, userId, roomId);
  const raw = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).body : undefined;
  const body = typeof raw === 'string' ? raw.trim() : '';
  const max = POLICY.chat.maxMessageLength;
  if (body === '') throw validationError({ body: '메시지를 입력해 주세요.' });
  if ([...body].length > max) throw validationError({ body: `메시지는 ${max.toLocaleString('ko-KR')}자 이하로 입력해 주세요.` });
  return transaction(app.db, () => {
    const row = appendMessage(app, roomId, { senderId: userId, botKey: null, body, labels: [] });
    if (!row) throw new Error('a member message always gets a new seq');
    if(body.includes('@매니저'))scheduleMention(app,roomId,row.seq);
    // My own message is read by me.
    app.db.prepare('UPDATE chat_room_members SET last_read_seq = MAX(last_read_seq, ?) WHERE room_id = ? AND user_id = ?').run(row.seq, roomId, userId);
    return toMessageView(row, userId);
  });
}

/** Marks the room read up to `seq` (never backwards, never past the last message). */
export function markRoomRead(app: AppContext, userId: string, roomId: string, input: unknown): { lastReadSeq: number } {
  requireMember(app, userId, roomId);
  const seq = parseSeq(typeof input === 'object' && input !== null ? (input as Record<string, unknown>).seq : undefined, 'seq');
  app.db
    .prepare(
      `UPDATE chat_room_members
       SET last_read_seq = MAX(last_read_seq, MIN(?, (SELECT COALESCE(MAX(seq), 0) FROM chat_messages WHERE room_id = ?)))
       WHERE room_id = ? AND user_id = ?`,
    )
    .run(seq, roomId, roomId, userId);
  return { lastReadSeq: lastReadSeq(app, userId, roomId) };
}

// ---------- Live subscription ----------

/**
 * Subscribes a socket to a room's live feed (members only: 404/403 otherwise) and returns every
 * message after `afterSeq`. Both happen in one synchronous step, so no message falls between the
 * backlog and the live feed.
 */
export function subscribeRoom(app: AppContext, conn: RealtimeConnection, roomId: string, afterSeq: number): ChatMessageView[] {
  requireMember(app, conn.userId, roomId);
  app.realtime.subscribe(conn, roomId);
  return messagesAfter(app, conn.userId, roomId, afterSeq);
}
