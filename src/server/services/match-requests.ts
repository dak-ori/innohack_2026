// Match requests: the queue's rows and their owner's view of them. Every function acts for one
// user on that user's own requests only.
//
// The pre-pivot condition form and its engine are retired. What they stored stays: a legacy request
// is listed with its legacy meeting, can be withdrawn, and — when it stopped for lack of tokens
// (`needs_charge`) — is put back in the queue by its owner after a 관리자 재지급. New requests are
// registered by the intake, not here.
import type {
  ConsentSnapshot,
  MatchConditions,
  MatchRequestsResponse,
  MatchRequestView,
  MeetingMemberView,
  MeetingView,
} from '../../shared/api.ts';
import type { CategoryId, DistrictId, MeetingStatus, RequestStatus } from '../../shared/domain.ts';
import { ageBand } from '../../shared/match-text.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { forbidden, HttpError, notFound } from '../http/errors.ts';
import { getBalances } from './ledger.ts';
import { findVenue } from './places.ts';
import { reputation } from './reputation.ts';
import { ageOf, getUser } from './users.ts';

/**
 * What the legacy code paths still read from the conditions of a request stored before the pivot
 * (the old condition form's JSON). The venue fields are null for an online request.
 */
export interface LegacyMatchConditions {
  /** The smallest group the owner accepted; a meeting that falls below it is cancelled. */
  sizeMin: number;
  departure: DistrictId | null;
  maxTravelMinutes: number | null;
  /** Per-person extra cost cap in KRW. */
  maxExtraCostKrw: number | null;
}

export const legacyConditions = (json: string): LegacyMatchConditions => JSON.parse(json) as LegacyMatchConditions;

// ---------- Lifecycle ----------

interface StoredRequest {
  id: number;
  user_id: string;
  category: CategoryId;
  status: RequestStatus;
  conditions: string;
  consent: string;
  meeting_id: string | null;
  created_at: string;
}

const REQUEST_COLUMNS = 'id, user_id, category, status, conditions, consent, meeting_id, created_at';

/** Inserts a waiting request; the new id is its place in the registration order. Does not start a run. */
export function insertRequest(
  app: AppContext,
  userId: string,
  conditions: MatchConditions,
  consent: ConsentSnapshot,
): number {
  const now = app.clock.now().toISOString();
  const row = app.db
    .prepare(
      `INSERT INTO match_requests (user_id, category, status, conditions, consent, created_at, updated_at)
       VALUES (?, ?, 'waiting', ?, ?, ?, ?) RETURNING id`,
    )
    .get(userId, conditions.category, JSON.stringify(conditions), JSON.stringify(consent), now, now) as { id: number };
  return row.id;
}

function ownRequest(app: AppContext, userId: string, requestId: number): StoredRequest {
  const row = app.db.prepare(`SELECT ${REQUEST_COLUMNS} FROM match_requests WHERE id = ?`).get(requestId) as
    | StoredRequest
    | undefined;
  if (!row) throw notFound('매칭 요청을 찾을 수 없습니다.');
  if (row.user_id !== userId) throw forbidden('본인의 매칭 요청만 조회하거나 바꿀 수 있습니다.');
  return row;
}

const setStatus = (app: AppContext, requestId: number, status: RequestStatus) =>
  app.db
    .prepare('UPDATE match_requests SET status = ?, updated_at = ? WHERE id = ?')
    .run(status, app.clock.now().toISOString(), requestId);

/** Leaves the queue. Nothing is escrowed for a request that is not in a meeting, so no token moves. */
export function withdrawRequest(app: AppContext, userId: string, requestId: number): MatchRequestView {
  return transaction(app.db, () => {
    const row = ownRequest(app, userId, requestId);
    if (row.status !== 'waiting' && row.status !== 'needs_charge') {
      throw new HttpError(409, 'not_waiting', '대기 중이거나 데모 토큰 부족으로 멈춘 요청만 취소할 수 있습니다.');
    }
    setStatus(app, requestId, 'withdrawn');
    return getRequestView(app, userId, requestId);
  });
}

/**
 * Puts a `needs_charge` request back in the queue once its owner holds the escrow again (after a
 * 관리자 재지급). The request keeps its id, which is its place in the registration order, and
 * nothing is held: the escrow is taken only when a meeting is confirmed.
 */
export function resumeRequest(app: AppContext, userId: string, requestId: number): MatchRequestView {
  return transaction(app.db, () => {
    const row = ownRequest(app, userId, requestId);
    if (row.status !== 'needs_charge') {
      throw new HttpError(409, 'not_needs_charge', '데모 토큰 부족으로 멈춘 요청만 다시 대기열에 넣을 수 있습니다.');
    }
    const escrow = app.policy.tokens.escrow;
    const { available } = getBalances(app, userId);
    if (available < escrow) {
      throw new HttpError(
        422,
        'insufficient_balance',
        `데모 토큰 부족: 사용 가능한 데모 토큰이 ${available}개라 예치에 필요한 ${escrow}개에 못 미칩니다. 운영자에게 관리자 재지급을 요청한 뒤 다시 시도해 주세요.`,
      );
    }
    setStatus(app, requestId, 'waiting');
    return getRequestView(app, userId, requestId);
  });
}

// ---------- Views ----------

interface MeetingRow {
  id: string;
  status: MeetingStatus;
  category: CategoryId;
  starts_at: string;
  ends_at: string;
  venue_id: string | null;
  escrow_amount: number;
  reasons: string;
}

/** The group view for one of its members: nickname, 숙련도, manner and age band only — no birth year or contact. */
function meetingView(app: AppContext, meetingId: string, viewerId: string): MeetingView {
  const meeting = app.db
    .prepare(
      'SELECT id, status, category, starts_at, ends_at, venue_id, escrow_amount, reasons FROM meetings WHERE id = ?',
    )
    .get(meetingId) as MeetingRow | undefined;
  if (!meeting) throw notFound('모임을 찾을 수 없습니다.');
  const rows = app.db
    .prepare(
      `SELECT mm.user_id, u.nickname, u.birth_year, COALESCE(mm.effective_skill,mm.skill) AS skill, mm.manner, mm.travel_minutes, mm.team
       FROM meeting_members mm JOIN users u ON u.id = mm.user_id
       WHERE mm.meeting_id = ? ORDER BY mm.team, mm.request_id`,
    )
    .all(meetingId) as {
    user_id: string;
    nickname: string;
    birth_year: number;
    skill: number;
    manner: number;
    travel_minutes: number | null;
    team: 1 | 2 | null;
  }[];
  if (!rows.some((r) => r.user_id === viewerId)) throw forbidden('모임 멤버만 볼 수 있습니다.');
  const members: MeetingMemberView[] = rows.map((r) => {
    const publicRating = reputation(app, r.user_id);
    return {
      nickname: r.nickname,
      skill: r.skill,
      manner: publicRating.manner,
      punctuality: publicRating.punctuality,
      attended: publicRating.attended,
      noShow: publicRating.noShow,
      ageBand: ageBand(ageOf(app, r.birth_year)),
      travelMinutes: r.travel_minutes,
      team: r.team,
      isMe: r.user_id === viewerId,
    };
  });
  return {
    id: meeting.id,
    status: meeting.status,
    category: meeting.category,
    startsAt: meeting.starts_at,
    endsAt: meeting.ends_at,
    venue: meeting.venue_id ? findVenue(app, meeting.venue_id) : null,
    members,
    reasons: JSON.parse(meeting.reasons) as MeetingView['reasons'],
    escrow: {
      amount: meeting.escrow_amount,
      held:
        meeting.status === 'confirmed' &&
        !(
          app.db
            .prepare('SELECT returned FROM attendance WHERE meeting_id=? AND user_id=?')
            .get(meetingId, viewerId) as { returned: number } | undefined
        )?.returned,
    },
    aiSummary:
      (app.db.prepare('SELECT body,source,label,reason FROM meeting_summaries WHERE meeting_id=?').get(meetingId) as
        | NonNullable<MeetingView['aiSummary']>
        | undefined) ?? null,
  };
}

function escrowFailure(app: AppContext, row: StoredRequest): MatchRequestView['escrowFailure'] {
  if (row.status !== 'waiting' && row.status !== 'needs_charge') return null;
  const failed = app.db
    .prepare(
      `SELECT m.id, m.failure FROM meeting_members mm JOIN meetings m ON m.id = mm.meeting_id
       WHERE mm.request_id = ? AND m.status = 'escrow_failed' ORDER BY m.rowid DESC LIMIT 1`,
    )
    .get(row.id) as { id: string; failure: string } | undefined;
  if (!failed) return null;
  const mine = (JSON.parse(failed.failure) as { userId: string; missing: number }[]).find(
    (f) => f.userId === row.user_id,
  );
  return { meetingId: failed.id, mine: mine !== undefined, missing: mine?.missing ?? null };
}

function toView(app: AppContext, row: StoredRequest): MatchRequestView {
  return {
    id: row.id,
    status: row.status,
    category: row.category,
    conditions: JSON.parse(row.conditions) as MatchConditions,
    consent: JSON.parse(row.consent) as ConsentSnapshot,
    createdAt: row.created_at,
    // The waiting reason and its suggestions were the retired engine's diagnosis; nothing computes them.
    waiting: null,
    meeting: row.status === 'matched' && row.meeting_id ? meetingView(app, row.meeting_id, row.user_id) : null,
    escrowFailure: escrowFailure(app, row),
  };
}

export function getRequestView(app: AppContext, userId: string, requestId: number): MatchRequestView {
  return toView(app, ownRequest(app, userId, requestId));
}

/** The user's own requests, newest first. */
export function listRequests(app: AppContext, userId: string): MatchRequestsResponse {
  getUser(app, userId);
  const rows = app.db
    .prepare(`SELECT ${REQUEST_COLUMNS} FROM match_requests WHERE user_id = ? ORDER BY id DESC`)
    .all(userId) as unknown as StoredRequest[];
  // No matching run exists between the retired engine and the conditional engine, so none is pending.
  return { requests: rows.map((row) => toView(app, row)), matchingPending: false };
}
