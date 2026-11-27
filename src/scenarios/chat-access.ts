import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import type { ServerFrame } from '../shared/api.ts';
import { SESSION_COOKIE } from '../server/http/cookies.ts';
import { createAppServer } from '../server/http/server.ts';
import { WEBSOCKET_PATH } from '../server/http/websocket.ts';
import { POLICY } from '../server/policy.ts';
import { createSession } from '../server/services/auth.ts';
import { getRoom, listRooms, roomExists } from '../server/services/chat.ts';
import { registerRequest } from '../server/services/match-requests.ts';
import { meetingStatus } from '../server/services/matching.ts';
import { listNotifications } from '../server/services/notifications.ts';
import { requestRefund } from '../server/services/wallet.ts';
import type { AppContext } from '../server/context.ts';
import { check, type Scenario } from './harness.ts';
import { dayKey, factLedger, fixtureUser, form, requestOf } from './match-fixtures.ts';

const FRAME_TIMEOUT_MS = 3000;

/** A session cookie for `userId`, as the browser would hold after logging in. */
const cookieFor = (app: AppContext, userId: string) => `${SESSION_COOKIE}=${encodeURIComponent(createSession(app, userId, null).id)}`;

/** A WebSocket client that keeps every server frame so the scenario can wait for one. */
async function openSocket(port: number, cookie: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${WEBSOCKET_PATH}`, { headers: { cookie } });
  const frames: ServerFrame[] = [];
  ws.on('message', (data) => frames.push(JSON.parse(data.toString()) as ServerFrame));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const next = async (match: (frame: ServerFrame) => boolean): Promise<ServerFrame | null> => {
    const deadline = Date.now() + FRAME_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const frame = frames.find(match);
      if (frame) return frame;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return null;
  };
  const subscribe = (roomId: string) => {
    ws.send(JSON.stringify({ type: 'subscribe', roomId, afterSeq: 0 }));
    return next((f) => (f.type === 'subscribed' || f.type === 'subscribe_denied') && f.roomId === roomId);
  };
  return { ws, frames, next, subscribe };
}

export const chatAccess: Scenario = {
  id: 'chat-access',
  title: '채팅 접근: 확정된 풋살 4명만 채팅방에 들어가고 외부인은 HTTP·WebSocket 모두 거부, 예치 실패 그룹은 방 없음',
  async run(run) {
    const { app, fact } = run;
    const windows = [{ date: dayKey(app, 3), start: '19:00', end: '22:00' }];
    const size = { windows, sizeMin: 4, sizeMax: 4 };
    const futsal = ['A', 'B', 'C', 'D'].map((label) => fixtureUser(app, label, { tokens: 20 }));
    const outsider = fixtureUser(app, 'X', { tokens: 20 });
    // A second group that fails its escrow: H can afford it at registration, then refunds before the run.
    const boardgame = ['E', 'F', 'G'].map((label) => fixtureUser(app, label, { tokens: 20 }));
    const h = fixtureUser(app, 'H', { tokens: POLICY.escrowTokens });
    for (const u of futsal) registerRequest(app, u.id, form(app, u, 'futsal', size));
    for (const u of [...boardgame, h]) registerRequest(app, u.id, form(app, u, 'boardgame', size));
    requestRefund(app, h.id, { amount: POLICY.escrowTokens, idempotencyKey: 'scenario-h-refund' });
    await app.jobs.idle();

    const [a, b] = futsal;
    check(a !== undefined && b !== undefined, 'fixture users missing');
    const meetingId = requestOf(app, a, 'futsal').meeting?.id;
    check(meetingId !== undefined, 'A, B, C and D were not matched');
    const room = listRooms(app, a.id).rooms[0];
    const roomCreated = room !== undefined && room.id === meetingId && meetingStatus(app, meetingId) === 'confirmed';
    const { members, messages } = getRoom(app, a.id, meetingId);

    // HTTP and WebSocket checks against the real server on localhost.
    const server = createAppServer(app);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    let outsiderHttp: number;
    let outsiderWs: string;
    let delivered: boolean;
    try {
      const xCookie = cookieFor(app, outsider.id);
      outsiderHttp = (await fetch(`http://127.0.0.1:${port}/api/chat/rooms/${meetingId}`, { headers: { cookie: xCookie } })).status;
      const xSocket = await openSocket(port, xCookie);
      const xReply = await xSocket.subscribe(meetingId);
      outsiderWs = xReply?.type === 'subscribe_denied' ? 'denied' : xReply?.type === 'subscribed' ? 'allowed' : 'no_reply';

      const aCookie = cookieFor(app, a.id);
      const bSocket = await openSocket(port, cookieFor(app, b.id));
      check((await bSocket.subscribe(meetingId))?.type === 'subscribed', 'B could not subscribe to the room');
      const body = '토요일 19시에 풋살장 앞에서 만나요!';
      const posted = await fetch(`http://127.0.0.1:${port}/api/chat/rooms/${meetingId}/messages`, {
        method: 'POST',
        headers: { cookie: aCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      const received = await bSocket.next((f) => f.type === 'message' && f.message.body === body);
      delivered = posted.status === 200 && received !== null;
      check(!xSocket.frames.some((f) => f.type === 'message'), 'the outsider received a room message');
    } finally {
      app.realtime.closeAll();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const botMessages = messages.filter((m) => m.kind === 'bot');
    const notificationsA = listNotifications(app, a.id)
      .notifications.map((n) => n.type)
      .reverse();
    const failedMeeting = requestOf(app, h, 'boardgame').escrowFailure?.meetingId;
    check(failedMeeting !== undefined, 'the boardgame group was never attempted');
    const failedStatus = meetingStatus(app, failedMeeting);

    fact('room_created', roomCreated);
    fact('room_members', members.length);
    fact('outsider_http', outsiderHttp);
    fact('outsider_ws', outsiderWs);
    fact('bot_messages', botMessages.length);
    fact('notifications_a', notificationsA.join(','));
    fact('message_delivered', delivered);
    fact('failed_group_room', roomExists(app, failedMeeting) ? failedMeeting : 'none');

    check(roomCreated, 'no chat room for the confirmed futsal meeting');
    check(members.length === 4, `expected 4 room members, got ${members.length}`);
    check(outsiderHttp === 403, `outsider got HTTP ${outsiderHttp}`);
    check(outsiderWs === 'denied', `outsider WebSocket subscription was ${outsiderWs}`);
    check(botMessages.length === 3 && botMessages.every((m) => m.labels.includes('준비된 문장')), 'expected three labeled bot messages');
    check(notificationsA.join(',') === 'match_formed,room_opened', `A's notifications: ${notificationsA.join(',')}`);
    check(delivered, 'A’s message did not reach B live');
    check(failedStatus === 'escrow_failed', `expected escrow_failed, got ${failedStatus}`);
    check(!roomExists(app, failedMeeting), 'the escrow_failed meeting got a room');
    factLedger(run);
  },
};
