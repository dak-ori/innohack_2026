// Members-only chat (FR-06, FR-07, NFR-02, NFR-04): room creation in both escrow outcomes, HTTP and
// WebSocket access control, payload keys, live delivery, history, ordering, reconnection, message
// limits, in-app notifications, the AI manager's three prepared messages and the gated generator.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  ApiErrorBody,
  ChatMessageResponse,
  ChatMessagesResponse,
  ChatMessageView,
  ChatRoomResponse,
  ChatRoomsResponse,
  NotificationsResponse,
} from '../src/shared/api.ts';
import { categoryLabel, districtOf } from '../src/shared/domain.ts';
import { seoulDateKey } from '../src/shared/time.ts';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { sampleWeather } from '../src/server/sample-weather.ts';
import { preparedSentences, type BotFacts } from '../src/server/services/bot-sentences.ts';
import { botFacts } from '../src/server/services/chat-bot.ts';
import { createRoom, getRoom, listRooms, postMessage } from '../src/server/services/chat.ts';
import { registerRequest } from '../src/server/services/match-requests.ts';
import { meetingStatus } from '../src/server/services/matching.ts';
import { listNotifications, notify } from '../src/server/services/notifications.ts';
import { requestRefund } from '../src/server/services/wallet.ts';
import { dayKey, fixtureUser, form, requestOf } from '../src/scenarios/match-fixtures.ts';
import { formGroup, RefusedError, TestSocket } from './chat-helpers.ts';
import { startTestServer, type TestClient, type TestServer } from './helpers.ts';

const roomCount = (app: AppContext, roomId: string) =>
  (app.db.prepare('SELECT COUNT(*) AS n FROM chat_rooms WHERE id = ?').get(roomId) as { n: number }).n;

/** Every key anywhere in a JSON value. */
function allKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) allKeys(v, keys);
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      keys.add(k);
      allKeys(v, keys);
    }
  }
  return keys;
}

async function loggedIn(server: TestServer, userId: string): Promise<TestClient> {
  const client = server.client();
  await client.switchUser(userId);
  return client;
}

// ---------- R1: room creation ----------

test('a confirmed meeting gets exactly one room with exactly its members; an escrow_failed meeting gets none', async () => {
  const app = createIsolatedContext();
  const group = await formGroup(app, 'futsal', ['A', 'B', 'C', 'D']);
  assert.equal(meetingStatus(app, group.meetingId), 'confirmed');
  assert.equal(roomCount(app, group.meetingId), 1);
  const members = app.db.prepare('SELECT user_id FROM chat_room_members WHERE room_id = ? ORDER BY user_id').all(group.meetingId) as { user_id: string }[];
  assert.deepEqual(
    members.map((m) => m.user_id),
    group.users.map((u) => u.id).sort(),
  );
  for (const u of group.users) assert.deepEqual(listRooms(app, u.id).rooms.map((r) => r.id), [group.meetingId]);

  // H can afford the escrow when registering, then refunds before the matching run: the group fails.
  const efg = ['E', 'F', 'G'].map((label) => fixtureUser(app, label, { tokens: 20 }));
  const h = fixtureUser(app, 'H', { tokens: 6 });
  const windows = [{ date: dayKey(app, 3), start: '19:00', end: '22:00' }];
  for (const u of [...efg, h]) registerRequest(app, u.id, form(app, u, 'boardgame', { windows, sizeMin: 4, sizeMax: 4 }));
  requestRefund(app, h.id, { amount: 6, idempotencyKey: 'h-refund' });
  await app.jobs.idle();
  const failedId = requestOf(app, h, 'boardgame').escrowFailure?.meetingId;
  assert.ok(failedId);
  assert.equal(meetingStatus(app, failedId), 'escrow_failed');
  assert.equal(roomCount(app, failedId), 0);
  for (const u of [...efg, h]) {
    assert.deepEqual(listRooms(app, u.id).rooms, []);
    assert.deepEqual(listNotifications(app, u.id).notifications, [], 'no match_formed or room_opened for a failed group');
  }
  assert.throws(() => createRoom(app, failedId), /only a confirmed meeting/);

  const totals = app.db
    .prepare("SELECT (SELECT COUNT(*) FROM meetings WHERE status = 'confirmed') AS confirmed, (SELECT COUNT(*) FROM chat_rooms) AS rooms")
    .get() as { confirmed: number; rooms: number };
  assert.equal(totals.rooms, totals.confirmed, 'one room per confirmed meeting');
  app.db.close();
});

// ---------- R2: access control and payload keys ----------

test('only members read a room, its messages and members over HTTP: 401 without a session, 403 for others, 404 for no room', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const group = await formGroup(server.app, 'futsal', ['A', 'B', 'C', 'D']);
  const outsider = fixtureUser(server.app, 'X', { tokens: 20 });
  const room = `/api/chat/rooms/${group.meetingId}`;
  const paths = [room, `${room}/members`, `${room}/messages`, `${room}/messages?afterSeq=0`];

  const anonymous = server.client();
  for (const path of paths) assert.equal((await anonymous.get(path)).status, 401, path);
  assert.equal((await anonymous.get('/api/chat/rooms')).status, 401);
  assert.equal((await anonymous.post(`${room}/messages`, { body: '안녕' })).status, 401);

  const x = await loggedIn(server, outsider.id);
  for (const path of paths) {
    const response = await x.get<ApiErrorBody>(path);
    assert.equal(response.status, 403, path);
    assert.equal(response.body.error.code, 'forbidden');
  }
  assert.equal((await x.post(`${room}/messages`, { body: '끼어들기' })).status, 403);
  assert.equal((await x.post(`${room}/read`, { seq: 1 })).status, 403);
  assert.deepEqual((await x.get<ChatRoomsResponse>('/api/chat/rooms')).body.rooms, []);
  assert.equal((await x.get('/api/chat/rooms/m999')).status, 404);

  const a = await loggedIn(server, group.users[0]?.id ?? '');
  const response = await a.get<ChatRoomResponse>(room);
  assert.equal(response.status, 200);
  assert.equal(response.body.members.length, 4);
  for (const m of response.body.members) assert.deepEqual(Object.keys(m).sort(), ['ageBand', 'manner', 'nickname', 'skill']);
  assert.deepEqual(Object.keys(response.body.room).sort(), ['category', 'endsAt', 'escrow', 'id', 'meetingStatus', 'memberCount', 'startsAt', 'venue']);
  const members = await a.get<{ members: unknown[] }>(`${room}/members`);
  for (const m of members.body.members) assert.deepEqual(Object.keys(m as object).sort(), ['ageBand', 'manner', 'nickname', 'skill']);
  for (const payload of [response.body, members.body, (await a.get('/api/chat/rooms')).body]) {
    const keys = allKeys(payload);
    for (const forbidden of ['birthYear', 'birth_year', 'userId', 'phone', 'email', 'contact', 'kakaoId']) assert.equal(keys.has(forbidden), false, forbidden);
  }
});

test('the WebSocket refuses a handshake without a session (401) or from another origin (403) and denies a non-member subscription', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const group = await formGroup(server.app, 'futsal', ['A', 'B', 'C', 'D']);
  const outsider = fixtureUser(server.app, 'X', { tokens: 20 });

  await assert.rejects(TestSocket.open(server, null), (error: unknown) => error instanceof RefusedError && error.status === 401);
  const x = await loggedIn(server, outsider.id);
  await assert.rejects(
    TestSocket.open(server, x, { origin: 'http://evil.example' }),
    (error: unknown) => error instanceof RefusedError && error.status === 403,
  );

  const xSocket = await TestSocket.open(server, x);
  t.after(() => xSocket.close());
  const denied = await xSocket.subscribe(group.meetingId);
  assert.equal(denied.type, 'subscribe_denied');
  assert.equal(denied.type === 'subscribe_denied' && denied.code, 'forbidden');
  const missing = await xSocket.subscribe('m999');
  assert.equal(missing.type === 'subscribe_denied' && missing.code, 'not_found');

  const a = await loggedIn(server, group.users[0]?.id ?? '');
  const aSocket = await TestSocket.open(server, a, { origin: `http://127.0.0.1:${server.port}` });
  t.after(() => aSocket.close());
  assert.equal((await aSocket.subscribe(group.meetingId)).type, 'subscribed');
  await a.post(`/api/chat/rooms/${group.meetingId}/messages`, { body: '멤버만 보는 메시지' });
  await aSocket.next('message', (f) => f.message.body === '멤버만 보는 메시지');
  assert.equal(
    xSocket.frames.some((f) => f.type === 'message'),
    false,
    'the outsider received nothing',
  );

  // Logging out ends the session and closes its sockets.
  const closed = new Promise<number>((resolve) => aSocket.ws.once('close', (code) => resolve(code)));
  await a.post('/api/auth/logout');
  assert.equal(await closed, 4401);
});

// ---------- R3: real-time messaging ----------

test('a message reaches the other connected members live, is stored, and keeps the server order', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const group = await formGroup(server.app, 'futsal', ['A', 'B', 'C', 'D']);
  const roomId = group.meetingId;
  const room = `/api/chat/rooms/${roomId}`;
  const [a, b] = await Promise.all(group.users.slice(0, 2).map((u) => loggedIn(server, u.id)));
  if (!a || !b) throw new Error('two members expected');
  const botMessages = (await a.get<ChatRoomResponse>(room)).body.messages.length;
  const [aSocket, bSocket] = await Promise.all([TestSocket.open(server, a), TestSocket.open(server, b)]);
  t.after(() => Promise.all([aSocket.close(), bSocket.close()]));
  await Promise.all([aSocket.subscribe(roomId, botMessages), bSocket.subscribe(roomId, botMessages)]);

  const sent = await a.post<ChatMessageResponse>(`${room}/messages`, { body: '  토요일에 봬요!  ' });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.message.body, '토요일에 봬요!');
  const delivered = await bSocket.next('message');
  assert.equal(delivered.roomId, roomId);
  assert.equal(delivered.message.body, '토요일에 봬요!');
  assert.equal(delivered.message.kind, 'member');
  assert.equal(delivered.message.sender, '매칭A');
  assert.equal(delivered.message.mine, false);
  assert.equal((await aSocket.next('message')).message.mine, true);

  // Ten messages from two members at once: one server-assigned sequence, delivered in that order.
  const posts = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? a : b).post<ChatMessageResponse>(`${room}/messages`, { body: `순서 ${i}` })));
  assert.ok(posts.every((p) => p.status === 200));
  const live: ChatMessageView[] = [];
  for (let i = 0; i < 10; i += 1) live.push((await bSocket.next('message')).message);
  const seqs = live.map((m) => m.seq);
  assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y), 'delivered in seq order');
  assert.deepEqual(seqs, Array.from({ length: 10 }, (_, i) => botMessages + 2 + i), 'contiguous');

  // Reopening the room shows the stored history in the same order.
  const history = (await b.get<ChatRoomResponse>(room)).body.messages;
  assert.deepEqual(
    history.map((m) => m.seq),
    Array.from({ length: botMessages + 11 }, (_, i) => i + 1),
  );
  assert.deepEqual(history.slice(botMessages + 1).map((m) => m.body), live.map((m) => m.body));
});

test('a client that reconnects receives the messages it missed', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const group = await formGroup(server.app, 'running', ['A', 'B', 'C', 'D']);
  const roomId = group.meetingId;
  const [a, b] = await Promise.all(group.users.slice(0, 2).map((u) => loggedIn(server, u.id)));
  if (!a || !b) throw new Error('two members expected');
  const first = await TestSocket.open(server, b);
  const subscribed = await first.subscribe(roomId, 0);
  assert.equal(subscribed.type, 'subscribed');
  const seen = subscribed.type === 'subscribed' ? (subscribed.messages.at(-1)?.seq ?? 0) : 0;
  await first.close();

  await a.post(`/api/chat/rooms/${roomId}/messages`, { body: '놓친 메시지 1' });
  await a.post(`/api/chat/rooms/${roomId}/messages`, { body: '놓친 메시지 2' });

  const again = await TestSocket.open(server, b);
  t.after(() => again.close());
  const resumed = await again.subscribe(roomId, seen);
  assert.equal(resumed.type, 'subscribed');
  assert.deepEqual(resumed.type === 'subscribed' && resumed.messages.map((m) => m.body), ['놓친 메시지 1', '놓친 메시지 2']);
  const missed = await b.get<ChatMessagesResponse>(`/api/chat/rooms/${roomId}/messages?afterSeq=${seen}`);
  assert.deepEqual(missed.body.messages.map((m) => m.body), ['놓친 메시지 1', '놓친 메시지 2']);
});

test('empty messages and messages over 1,000 characters are rejected with a Korean error', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const group = await formGroup(server.app, 'boardgame', ['A', 'B']);
  const a = await loggedIn(server, group.users[0]?.id ?? '');
  const path = `/api/chat/rooms/${group.meetingId}/messages`;
  for (const body of [{ body: '' }, { body: '   \n ' }, {}, { body: 42 }]) {
    const response = await a.post<ApiErrorBody>(path, body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.body.error.fields?.body, '메시지를 입력해 주세요.');
  }
  const tooLong = await a.post<ApiErrorBody>(path, { body: '가'.repeat(1001) });
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.body.error.fields?.body, '메시지는 1,000자 이하로 입력해 주세요.');
  assert.equal((await a.post(path, { body: '가'.repeat(1000) })).status, 200);
  assert.equal((await a.post(path, { body: '😀'.repeat(1000) })).status, 200, 'characters, not UTF-16 units');
});

test('the room list shows the last message and my unread count; reading clears it', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const group = await formGroup(server.app, 'futsal', ['A', 'B', 'C', 'D']);
  const [a, b] = await Promise.all(group.users.slice(0, 2).map((u) => loggedIn(server, u.id)));
  if (!a || !b) throw new Error('two members expected');
  await a.post(`/api/chat/rooms/${group.meetingId}/messages`, { body: '마지막 메시지' });
  const forB = (await b.get<ChatRoomsResponse>('/api/chat/rooms')).body.rooms[0];
  assert.equal(forB?.lastMessage?.body, '마지막 메시지');
  assert.equal(forB?.unread, 4, 'three bot messages and A’s message');
  assert.equal((await a.get<ChatRoomsResponse>('/api/chat/rooms')).body.rooms[0]?.unread, 0, 'posting from the room reads it up to my message');
  const read = await b.post<{ lastReadSeq: number }>(`/api/chat/rooms/${group.meetingId}/read`, { seq: 999 });
  assert.equal(read.body.lastReadSeq, 4, 'never past the last message');
  assert.equal((await b.get<ChatRoomsResponse>('/api/chat/rooms')).body.rooms[0]?.unread, 0);
  assert.equal((await b.post(`/api/chat/rooms/${group.meetingId}/read`, { seq: -1 })).status, 400);
});

// ---------- R5: in-app notifications ----------

test('match_formed and room_opened notify every member, live to connected users, with unread count and read marking', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const app = server.app;
  const users = ['A', 'B', 'C', 'D'].map((label) => fixtureUser(app, label, { tokens: 20 }));
  const [ua, ub] = users;
  if (!ua || !ub) throw new Error('fixture users expected');
  const a = await loggedIn(server, ua.id);
  const aSocket = await TestSocket.open(server, a);
  t.after(() => aSocket.close());

  const windows = [{ date: dayKey(app, 3), start: '19:00', end: '22:00' }];
  for (const u of users) registerRequest(app, u.id, form(app, u, 'futsal', { windows, sizeMin: 4, sizeMax: 4 }));
  // Both are committed together, so each push carries the current unread count: 2.
  const formed = await aSocket.next('notification', (f) => f.notification.type === 'match_formed');
  assert.equal(formed.unread, 2);
  assert.equal(formed.notification.link, '/match');
  const opened = await aSocket.next('notification', (f) => f.notification.type === 'room_opened');
  assert.equal(opened.unread, 2);
  await app.jobs.idle();
  const roomId = requestOf(app, ua, 'futsal').meeting?.id;
  assert.equal(opened.notification.link, `/chat/${roomId}`);

  for (const u of users) {
    const { notifications, unread } = listNotifications(app, u.id);
    assert.deepEqual(notifications.map((n) => n.type), ['room_opened', 'match_formed'], u.label);
    assert.equal(unread, 2);
  }

  const list = await a.get<NotificationsResponse>(`/api/users/${ua.id}/notifications`);
  assert.equal(list.status, 200);
  assert.equal(list.body.unread, 2);
  const target = list.body.notifications[1];
  assert.ok(target);
  const afterOne = await a.post<NotificationsResponse>(`/api/users/${ua.id}/notifications/${target.id}/read`);
  assert.equal(afterOne.body.unread, 1);
  assert.equal(afterOne.body.notifications.find((n) => n.id === target.id)?.read, true);
  const afterAll = await a.post<NotificationsResponse>(`/api/users/${ua.id}/notifications/read-all`);
  assert.equal(afterAll.body.unread, 0);

  // Only my own notifications: another user's list or notification is 403; no session is 401.
  const bList = listNotifications(app, ub.id);
  const bNotification = bList.notifications[0];
  assert.ok(bNotification);
  assert.equal((await a.get(`/api/users/${ub.id}/notifications`)).status, 403);
  assert.equal((await a.post(`/api/users/${ub.id}/notifications/read-all`)).status, 403);
  assert.equal((await a.post(`/api/users/${ub.id}/notifications/${bNotification.id}/read`)).status, 403);
  assert.equal((await a.post(`/api/users/${ua.id}/notifications/${bNotification.id}/read`)).status, 403);
  assert.equal(listNotifications(app, ub.id).unread, 2, 'B’s notifications are untouched');
  assert.equal((await server.client().get(`/api/users/${ua.id}/notifications`)).status, 401);
  assert.equal(
    aSocket.frames.some((f) => f.type === 'notification'),
    false,
    'no other user’s notification reached A',
  );
});

test('the notification service accepts a new event type without a schema change', () => {
  const app = createIsolatedContext();
  notify(app, 'u01', { type: 'refund_settled', title: '환불 완료', body: '테스트', link: null });
  assert.deepEqual(listNotifications(app, 'u01').notifications.map((n) => n.type), ['refund_settled']);
  app.db.close();
});

// ---------- R6: the AI manager's three prepared messages ----------

async function botMessagesOf(app: AppContext, category: 'futsal' | 'online-study' | 'surfing') {
  const group = await formGroup(app, category, ['A', 'B', 'C', 'D']);
  const firstUser = group.users[0];
  if (!firstUser) throw new Error('members expected');
  const { room, messages } = getRoom(app, firstUser.id, group.meetingId);
  const bots = messages.filter((m) => m.kind === 'bot');
  assert.equal(bots.length, 3);
  assert.deepEqual(bots.map((m) => m.seq), [1, 2, 3]);
  for (const m of bots) {
    assert.equal(m.sender, null);
    assert.ok(m.labels.includes('준비된 문장'), m.body);
  }
  const [icebreaker, second, weather] = bots as [ChatMessageView, ChatMessageView, ChatMessageView];
  assert.ok(icebreaker.body.includes(categoryLabel(category)));
  assert.match(icebreaker.body, /숙련도/);
  assert.match(icebreaker.body, /인사/);
  assert.ok(weather.labels.includes('샘플 기상정보'));
  assert.match(weather.body, /기온 -?\d+°C, 강수확률 \d+%, 바람 [\d.]+m\/s/);
  return { app, group, room, icebreaker, second, weather, firstUser };
}

test('offline meeting: icebreaker from the members’ facts, venue with alternatives and travel times, weather at the venue', async () => {
  const app = createIsolatedContext();
  const { group, room, icebreaker, second, weather } = await botMessagesOf(app, 'futsal');
  assert.ok(icebreaker.body.includes('해운대구'), 'members’ district');
  assert.ok(room.venue);
  assert.ok(second.body.includes(room.venue.name));
  assert.deepEqual(second.labels, ['준비된 문장', '샘플 시설', '샘플 이동시간']);
  for (const u of group.users) {
    const minutes = requestOf(app, u, 'futsal').meeting?.members.find((m) => m.isMe)?.travelMinutes;
    assert.ok(second.body.includes(`매칭${u.label} ${minutes}분`), `${u.label}'s travel time`);
  }
  assert.match(second.body, /함께 검토한 다른 후보: .+분/);
  const w = sampleWeather(room.venue.district, seoulDateKey(room.startsAt));
  assert.ok(weather.body.includes(`${districtOf(room.venue.district).label} 날씨`));
  assert.ok(weather.body.includes(`기온 ${w.temperatureC}°C, 강수확률 ${w.precipitationChancePct}%, 바람 ${w.windMs}m/s`));
  assert.doesNotMatch(weather.body, /파고/, 'no sea state for a non-marine category');
  app.db.close();
});

test('online meeting: the session time and how to join, and weather where most members live', async () => {
  const app = createIsolatedContext();
  const { room, second, weather } = await botMessagesOf(app, 'online-study');
  assert.equal(room.venue, null);
  assert.match(second.body, /온라인으로 진행/);
  assert.match(second.body, /모임 세션방\(모의 세션\)에 입장/);
  assert.deepEqual(second.labels, ['준비된 문장', '모의 세션']);
  assert.match(weather.body, /멤버가 가장 많은 해운대구 기준 날씨/);
  app.db.close();
});

test('marine meeting (surfing): the weather briefing adds the wave height', async () => {
  const app = createIsolatedContext();
  const { room, weather } = await botMessagesOf(app, 'surfing');
  assert.ok(room.venue);
  const w = sampleWeather(room.venue.district, seoulDateKey(room.startsAt));
  assert.notEqual(w.waveHeightM, null);
  assert.ok(weather.body.includes(`파고 ${w.waveHeightM}m`));
  app.db.close();
});

test('the bot text comes from one boundary that receives only computed facts', async () => {
  const app = createIsolatedContext();
  const received: BotFacts[] = [];
  app.botWriter = (facts) => {
    received.push(facts);
    return preparedSentences(facts);
  };
  const group = await formGroup(app, 'surfing', ['A', 'B', 'C', 'D']);
  assert.equal(received.length, 1);
  const facts = received[0] as BotFacts;
  assert.deepEqual(Object.keys(facts).sort(), ['alternatives', 'category', 'endsAt', 'marine', 'members', 'online', 'startsAt', 'venue', 'weather']);
  const text = JSON.stringify(facts);
  for (const u of group.users) assert.equal(text.includes(`"${u.id}"`), false, 'no user id');
  assert.equal(text.includes('birth'), false);
  assert.deepEqual(botFacts(app, group.meetingId), facts, 'the facts are recomputable from stored data');
  assert.deepEqual(await preparedSentences(facts), await preparedSentences(facts), 'deterministic');
  app.db.close();
});

// ---------- R7: the bot never delays confirmation ----------

test('a gated generator: the room exists and accepts member messages before any bot message; then three arrive in order', async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const app = server.app;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let started = 0;
  app.botWriter = async (facts) => {
    started += 1;
    await gate;
    return preparedSentences(facts);
  };
  t.after(() => release());

  const group = await formGroup(app, 'futsal', ['A', 'B', 'C', 'D'], { settle: false });
  const roomId = group.meetingId;
  assert.equal(meetingStatus(app, roomId), 'confirmed');
  assert.equal(roomCount(app, roomId), 1, 'the room exists while the generator is blocked');
  for (let turn = 0; started === 0; turn += 1) {
    assert.ok(turn < 1000, 'the bot job never started');
    await new Promise((resolve) => setImmediate(resolve));
  }

  const [a, b] = await Promise.all(group.users.slice(0, 2).map((u) => loggedIn(server, u.id)));
  if (!a || !b) throw new Error('two members expected');
  const bSocket = await TestSocket.open(server, b);
  t.after(() => bSocket.close());
  const subscribed = await bSocket.subscribe(roomId);
  assert.deepEqual(subscribed.type === 'subscribed' && subscribed.messages, []);
  const sent = await a.post<ChatMessageResponse>(`/api/chat/rooms/${roomId}/messages`, { body: '봇보다 먼저 인사해요' });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.message.seq, 1);
  assert.equal((await bSocket.next('message')).message.body, '봇보다 먼저 인사해요');
  const before = (await b.get<ChatRoomResponse>(`/api/chat/rooms/${roomId}`)).body.messages;
  assert.deepEqual(before.map((m) => m.kind), ['member'], 'no bot message yet');

  const expected = await preparedSentences(botFacts(app, roomId));
  release();
  const bots = [await bSocket.next('message'), await bSocket.next('message'), await bSocket.next('message')].map((f) => f.message);
  assert.deepEqual(
    bots.map((m) => [m.kind, m.seq, m.body]),
    [
      ['bot', 2, expected.icebreaker.body],
      ['bot', 3, expected.venue.body],
      ['bot', 4, expected.weather.body],
    ],
  );
  await app.jobs.idle();
  assert.equal(started, 1);
});
