// HTTP session lifecycle regression: a demo user switch rotates only the switching browser's
// session, logout revokes only the logged-out session, and a revoked cookie replayed later is 401
// and changes nothing. A failed or refused switch keeps the current session. Every case drives the
// real HTTP server, router, session cookie and SQLite services of an isolated in-memory app on a
// free port (startTestServer); nothing is mocked and no source is changed.
//
// The users are the suite's own (legacy-fixtures.ts): the owner is a member of a confirmed meeting
// from before the pivot, so it has a profile, a wallet, unread notifications and a chat room to
// protect. A session starts the way the demo control panel starts one — a user switch from a browser
// without a cookie; only the DEMO_MODE-off case logs in through the login route (TestClient.login).
//
// Cookie handling: TestClient replaces its cookie on every Set-Cookie, so it cannot replay a cookie
// the server has replaced or cleared. This suite keeps each raw `sid=...` pair in test memory and
// sends it with fetch. Cookie values and session ids are secrets of the mock session: they are never
// logged, and no assertion message or diff contains them (session rows are compared by label).
// See docs/parallel-session-lifecycle.md for how each case extends the existing tests.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiErrorBody, ChatMessageResponse, NotificationsResponse, ProfileInput, SessionResponse, UserProfile, WalletResponse } from '../src/shared/api.ts';
import type { AppContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { startTestServer, type TestServer } from './helpers.ts';
import { formLegacyGroup, legacyUser } from './legacy-fixtures.ts';

const TEST_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
const PERSONA = 'u01'; // a demo account of the login screen; only the DEMO_MODE-off case logs in as it
const OTHER_PERSONA = 'u02';
const UNKNOWN_USER = 'u9999'; // neither the seed nor this suite creates it
/** The documented session cookie: HttpOnly, SameSite=Lax, 30 days, not Secure (plain-HTTP LAN demo). */
const SESSION_COOKIE = /^(sid=[^;]+); Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/;
const CLEARED_COOKIE = 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
const PROFILE: ProfileInput = {
  nickname: '세션확인지수',
  birthYear: 1996,
  gender: 'female',
  region: 'busan',
  district: 'busan-suyeong',
  departure: 'busan-suyeong',
  interests: [{ category: 'surfing', skill: 2 }],
  work: { workType: 'day', dayWork: null, shifts: [] },
};
/** A chat message that, once accepted, makes the AI manager reply in the background. */
const MENTION = { body: '@매니저 일정 알려 주세요' };

interface Harness {
  server: TestServer;
  app: AppContext;
  /** Holds the job queue so queued work stays visible; every hold is released before close, even on failure. */
  holdJobs: () => void;
  releaseJobs: () => void;
}

/** A fresh isolated server per case. Holds are released in `finally` before the server, jobs and database close. */
async function withServer(options: { demoMode?: boolean }, fn: (h: Harness) => Promise<void>): Promise<void> {
  const server = await startTestServer(options);
  const releases: (() => void)[] = [];
  const releaseJobs = () => {
    for (const release of releases.splice(0)) release();
  };
  try {
    await fn({ server, app: server.app, holdJobs: () => void releases.push(server.app.jobs.hold()), releaseJobs });
  } finally {
    releaseJobs();
    await server.close();
  }
}

interface People {
  /** Member of the room `roomId`, with two unread notifications. */
  owner: string;
  /** The owner's fellow member. */
  other: string;
  /** Users outside the owner's room. */
  target: string;
  extra: string;
  roomId: string;
}

/** The suite's own users; the legacy meeting's bot job has finished, so nothing is queued afterwards. */
async function people(h: Harness): Promise<People> {
  const group = await formLegacyGroup(h.app, 'futsal', ['A', 'B']);
  const [owner, other] = group.users;
  assert.ok(owner && other, 'fixture members');
  const created = { owner: owner.id, other: other.id, target: legacyUser(h.app, 'T').id, extra: legacyUser(h.app, 'S').id, roomId: group.meetingId };
  assert.equal(h.app.jobs.size, 0, 'fixture: nothing queued');
  return created;
}

interface Reply<T> {
  status: number;
  body: T;
  /** Raw Set-Cookie header. Never put it in an assertion message. */
  setCookie: string | null;
}

/**
 * One real HTTP request with exactly the given raw cookie (or none). Every non-GET request sends
 * valid JSON headers. Each request has a finite timeout so `finally` cleanup always runs.
 */
async function send<T>(h: Harness, method: 'GET' | 'POST' | 'PUT', path: string, options: { cookie?: string; body?: unknown } = {}): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (options.cookie !== undefined) headers.cookie = options.cookie;
  if (method !== 'GET') headers['content-type'] = 'application/json';
  const response = await fetch(`http://127.0.0.1:${h.server.port}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return { status: response.status, body: (await response.json()) as T, setCookie: response.headers.get('set-cookie') };
}

const isApiError = (body: unknown): body is ApiErrorBody => typeof body === 'object' && body !== null && 'error' in body;

function ok<T extends object>(reply: Reply<T | ApiErrorBody>, label: string): T {
  assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
  assert.ok(!isApiError(reply.body), label);
  return reply.body;
}

/** An error reply with the expected status and code that does not set or clear any cookie. */
function refused(reply: Reply<unknown>, status: number, code: string, label: string): ApiErrorBody {
  assert.equal(reply.status, status, `${label}: ${JSON.stringify(reply.body)}`);
  assert.ok(isApiError(reply.body), label);
  assert.equal(reply.body.error.code, code, label);
  assert.ok(reply.setCookie === null, `${label}: no Set-Cookie header`);
  return reply.body;
}

/** The `sid=...` pair of a documented session cookie, checked without revealing its value. */
function issuedCookie(reply: Reply<unknown>, label: string): string {
  const match = SESSION_COOKIE.exec(reply.setCookie ?? '');
  assert.ok(match?.[1] !== undefined, `${label}: Set-Cookie is a session cookie with the documented attributes`);
  return match[1];
}

function assertCleared(reply: Reply<unknown>, label: string): void {
  assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
  assert.deepEqual(reply.body, { ok: true }, label);
  assert.ok(reply.setCookie === CLEARED_COOKIE, `${label}: Set-Cookie clears sid with the same attributes and Max-Age=0`);
}

interface SessionRow {
  /** The test's label for a known session id, or 'unlabeled' for any id the test did not issue. */
  session: string;
  userId: string;
  /** Mock social provider of a session from before the pivot; null for every session started today. */
  provider: string | null;
  createdAt: string;
}

/** Maps session ids to labels so session rows can be compared exactly without printing an id. */
class SessionBook {
  #labels = new Map<string, string>();

  add(label: string, cookie: string): void {
    const id = decodeURIComponent(cookie.slice('sid='.length));
    assert.ok(!this.#labels.has(id), `${label}: a session id never seen before`);
    assert.ok(![...this.#labels.values()].includes(label), `${label}: label unused`);
    this.#labels.set(id, label);
  }

  /** Every row of the sessions table, by label. */
  rows(app: AppContext): SessionRow[] {
    return app.db
      .prepare('SELECT id, user_id, provider, created_at FROM sessions')
      .all()
      .map((row) => {
        const { id, user_id: userId, provider, created_at: createdAt } = row;
        assert.ok(typeof id === 'string' && typeof userId === 'string' && typeof createdAt === 'string');
        assert.ok(provider === null || typeof provider === 'string');
        return { session: this.#labels.get(id) ?? 'unlabeled', userId, provider, createdAt };
      })
      .sort((a, b) => a.session.localeCompare(b.session));
  }
}

/** Sessions as [label, user, provider]; the full rows are compared where a row must stay unchanged. */
const sessionsOf = (rows: SessionRow[]) => rows.map((r) => [r.session, r.userId, r.provider]);

interface State {
  /** snapshotData: every table except sessions (complete product state). */
  data: Record<string, unknown[]>;
  sessions: SessionRow[];
}

const capture = (h: Harness, book: SessionBook): State => ({ data: snapshotData(h.app.db), sessions: book.rows(h.app) });

/** Complete product state and every session row are unchanged, and no job (queued or background) is pending. */
function assertUnchanged(h: Harness, book: SessionBook, before: State, label: string): void {
  assert.deepEqual(snapshotData(h.app.db), before.data, `${label}: complete product state unchanged`);
  assert.deepEqual(book.rows(h.app), before.sessions, `${label}: every session row unchanged`);
  assert.equal(h.app.jobs.size, 0, `${label}: no job queued`);
}

/** Starts a session for `userId` as the demo control panel does: a user switch from a browser that has no session. */
async function signIn(h: Harness, book: SessionBook, label: string, userId: string): Promise<string> {
  const reply = await send<SessionResponse | ApiErrorBody>(h, 'POST', '/api/demo/switch-user', { body: { userId } });
  assert.equal(ok(reply, `${label} sign-in`).user.id, userId, `${label} sign-in user`);
  const cookie = issuedCookie(reply, `${label} sign-in`);
  book.add(label, cookie);
  return cookie;
}

async function assertAuthenticated(h: Harness, cookie: string, userId: string, label: string): Promise<void> {
  const reply = await send<SessionResponse | ApiErrorBody>(h, 'GET', '/api/me', { cookie });
  assert.equal(ok(reply, label).user.id, userId, label);
  assert.ok(reply.setCookie === null, `${label}: no Set-Cookie header`);
}

const profilePath = (userId: string) => `/api/users/${userId}/profile`;
const walletPath = (userId: string) => `/api/users/${userId}/wallet`;
const notificationsPath = (userId: string) => `/api/users/${userId}/notifications`;
const readAllPath = (userId: string) => `${notificationsPath(userId)}/read-all`;
const roomPath = (roomId: string) => `/api/chat/rooms/${roomId}`;
const messagesPath = (roomId: string) => `${roomPath(roomId)}/messages`;

/** Valid reads and writes on the owner's own resources: profile, wallet, notifications and the owner's chat room. */
function resourceCalls(p: People) {
  const calls: { method: 'GET' | 'POST' | 'PUT'; path: string; body?: unknown }[] = [
    { method: 'GET', path: profilePath(p.owner) },
    { method: 'PUT', path: profilePath(p.owner), body: PROFILE },
    { method: 'GET', path: walletPath(p.owner) },
    { method: 'GET', path: notificationsPath(p.owner) },
    { method: 'POST', path: readAllPath(p.owner) },
    { method: 'GET', path: roomPath(p.roomId) },
    { method: 'POST', path: messagesPath(p.roomId), body: MENTION },
  ];
  return calls;
}

/** Every call is refused with the given status and code; nothing changes and nothing is queued. */
async function assertAllRefused(
  h: Harness,
  book: SessionBook,
  before: State,
  cookie: string | undefined,
  calls: ReturnType<typeof resourceCalls>,
  expected: { status: number; code: string },
  label: string,
): Promise<void> {
  for (const { method, path, body } of calls) {
    const reply = await send(h, method, path, { cookie, body });
    refused(reply, expected.status, expected.code, `${label}: ${method} ${path}`);
  }
  assertUnchanged(h, book, before, label);
}

/** The same profile and notification writes succeed for a valid owner session: the denials were authentication, not validation. */
async function assertOwnerWrites(h: Harness, p: People, cookie: string, label: string): Promise<void> {
  assert.equal(ok(await send<{ user: UserProfile } | ApiErrorBody>(h, 'PUT', profilePath(p.owner), { cookie, body: PROFILE }), `${label} profile`).user.nickname, PROFILE.nickname);
  assert.equal(ok(await send<NotificationsResponse | ApiErrorBody>(h, 'GET', notificationsPath(p.owner), { cookie }), `${label} notifications`).unread, 2, `${label}: the refused read-all left both unread`);
  assert.equal(ok(await send<NotificationsResponse | ApiErrorBody>(h, 'POST', readAllPath(p.owner), { cookie }), `${label} read-all`).unread, 0);
}

test('a demo user switch rotates only the switching browser session and revokes its old cookie', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer({}, async (h) => {
    const p = await people(h);
    const book = new SessionBook();
    const browserA = await signIn(h, book, 'A1', p.owner);
    const browserB = await signIn(h, book, 'B', p.owner);
    const atLogin = book.rows(h.app);
    assert.deepEqual(sessionsOf(atLogin), [['A1', p.owner, null], ['B', p.owner, null]]);
    const rowB = atLogin.find((r) => r.session === 'B');
    assert.ok(rowB, 'browser B row exists');

    // Browser A switches from the owner to a user that is no demo persona and no member of the owner's room.
    const switchReply = await send<SessionResponse | ApiErrorBody>(h, 'POST', '/api/demo/switch-user', { cookie: browserA, body: { userId: p.target } });
    const switched = ok(switchReply, 'switch');
    assert.equal(switched.user.id, p.target);
    assert.equal(switched.user.featured, false);
    const rotated = issuedCookie(switchReply, 'switch');
    assert.ok(rotated !== browserA, 'switch issues a different cookie');
    book.add('A2', rotated);
    const afterSwitch = book.rows(h.app);
    assert.deepEqual(sessionsOf(afterSwitch), [['A2', p.target, null], ['B', p.owner, null]], 'old A1 row removed, one new row for A');
    assert.deepEqual(afterSwitch.find((r) => r.session === 'B'), rowB, 'browser B row unchanged');

    // Replaying the replaced cookie: 401 everywhere, nothing changes, nothing is queued.
    h.holdJobs();
    const before = capture(h, book);
    refused(await send(h, 'GET', '/api/me', { cookie: browserA }), 401, 'unauthenticated', 'replayed A1 /api/me');
    await assertAllRefused(h, book, before, browserA, resourceCalls(p), { status: 401, code: 'unauthenticated' }, 'replayed A1');

    // The new cookie authenticates as the target and reads its own resources, but the owner's are 403.
    await assertAuthenticated(h, rotated, p.target, 'A2 /api/me');
    assert.equal(ok(await send<{ user: UserProfile } | ApiErrorBody>(h, 'GET', profilePath(p.target), { cookie: rotated }), 'A2 own profile').user.id, p.target);
    assert.equal(typeof ok(await send<WalletResponse | ApiErrorBody>(h, 'GET', walletPath(p.target), { cookie: rotated }), 'A2 own wallet').wallet.available, 'number');
    await assertAllRefused(h, book, before, rotated, resourceCalls(p), { status: 403, code: 'forbidden' }, 'A2 on the owner resources');

    // Browser B is still the owner and usable; its row was never touched.
    await assertAuthenticated(h, browserB, p.owner, 'B /api/me');
    assertUnchanged(h, book, before, 'after all denials');

    // Control: the same payloads succeed for the valid owner session, and the accepted mention makes
    // the AI manager reply in the background — so the denials above were authentication, not
    // validation, and the job probe would have seen a refused mention's work.
    await assertOwnerWrites(h, p, browserB, 'B');
    assert.equal(ok(await send<ChatMessageResponse | ApiErrorBody>(h, 'POST', messagesPath(p.roomId), { cookie: browserB, body: MENTION }), 'B message').message.body, MENTION.body);
    h.releaseJobs();
    await h.app.jobs.idle();
    const replies = h.app.db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE room_id = ? AND bot_key LIKE 'mention:%'").get(p.roomId)?.n;
    assert.equal(replies, 1, 'the accepted mention got its reply');
    assert.deepEqual(book.rows(h.app).find((r) => r.session === 'B'), rowB, 'browser B row still unchanged');

    // Repeated switches from the same client: always exactly one current row for A, never growing.
    const revoked = [browserA];
    let current = rotated;
    for (const [i, userId] of [p.other, p.extra, p.target].entries()) {
      const label = `A${i + 3}`;
      const reply = await send<SessionResponse | ApiErrorBody>(h, 'POST', '/api/demo/switch-user', { cookie: current, body: { userId } });
      assert.equal(ok(reply, `${label} switch`).user.id, userId);
      const next = issuedCookie(reply, `${label} switch`);
      book.add(label, next);
      revoked.push(current);
      current = next;
      const rows = book.rows(h.app);
      assert.deepEqual(sessionsOf(rows), [[label, userId, null], ['B', p.owner, null]], `${label}: one current row for A, session count stays 2`);
      assert.deepEqual(rows.find((r) => r.session === 'B'), rowB, `${label}: browser B row unchanged`);
    }
    for (const [i, cookie] of revoked.entries()) {
      refused(await send(h, 'GET', '/api/me', { cookie }), 401, 'unauthenticated', `replaced cookie #${i + 1} /api/me`);
    }
    await assertAuthenticated(h, current, p.target, 'current A /api/me');
    await assertAuthenticated(h, browserB, p.owner, 'B /api/me at the end');
  }),
);

test('logout of one same-user session revokes only that cookie; repeated logout is idempotent', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer({}, async (h) => {
    const p = await people(h);
    const book = new SessionBook();
    const first = await signIn(h, book, 'C1', p.owner);
    const second = await signIn(h, book, 'C2', p.owner);
    const bystander = await signIn(h, book, 'D', p.other);
    const atLogin = book.rows(h.app);
    assert.deepEqual(sessionsOf(atLogin), [['C1', p.owner, null], ['C2', p.owner, null], ['D', p.other, null]]);

    h.holdJobs();
    const productBefore = snapshotData(h.app.db);
    assertCleared(await send(h, 'POST', '/api/auth/logout', { cookie: first }), 'C1 logout');
    assert.deepEqual(book.rows(h.app), atLogin.filter((r) => r.session !== 'C1'), 'only the C1 row is removed; C2 and D rows unchanged');
    const before = capture(h, book);
    assert.deepEqual(before.data, productBefore, 'logout changes no product state');

    // The saved C1 cookie is revoked: /api/me and the protected reads and writes are 401 and change nothing.
    refused(await send(h, 'GET', '/api/me', { cookie: first }), 401, 'unauthenticated', 'replayed C1 /api/me');
    await assertAllRefused(h, book, before, first, resourceCalls(p), { status: 401, code: 'unauthenticated' }, 'replayed C1');

    // The other session of the same user and the bystander still authenticate.
    await assertAuthenticated(h, second, p.owner, 'C2 /api/me');
    await assertAuthenticated(h, bystander, p.other, 'D /api/me');

    // Repeated logout with the stale cookie, then with no cookie: the same public answer, nothing deleted.
    assertCleared(await send(h, 'POST', '/api/auth/logout', { cookie: first }), 'stale C1 logout');
    assertUnchanged(h, book, before, 'after stale logout');
    assertCleared(await send(h, 'POST', '/api/auth/logout'), 'cookie-less logout');
    assertUnchanged(h, book, before, 'after cookie-less logout');
    await assertAuthenticated(h, second, p.owner, 'C2 /api/me after repeated logouts');

    // Control: the same writes succeed for the surviving same-user session.
    await assertOwnerWrites(h, p, second, 'C2');
    assert.deepEqual(book.rows(h.app), before.sessions, 'C2 and D rows unchanged at the end');
  }),
);

test('a failed switch keeps the current session and changes nothing', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer({}, async (h) => {
    const p = await people(h);
    const book = new SessionBook();
    const current = await signIn(h, book, 'E', p.owner);
    await signIn(h, book, 'F', p.other);
    assert.equal(h.app.db.prepare('SELECT id FROM users WHERE id = ?').get(UNKNOWN_USER), undefined, 'fixture: the target does not exist');

    h.holdJobs();
    const before = capture(h, book);
    const unknown = refused(
      await send(h, 'POST', '/api/demo/switch-user', { cookie: current, body: { userId: UNKNOWN_USER } }),
      404,
      'not_found',
      'switch to an unknown user',
    );
    assert.match(unknown.error.message, /[가-힣]/);
    assertUnchanged(h, book, before, 'after unknown-target switch');
    await assertAuthenticated(h, current, p.owner, 'E /api/me after unknown-target switch');

    for (const userId of [42, null, [p.other]]) {
      const label = `switch with userId ${JSON.stringify(userId)}`;
      const malformed = refused(await send(h, 'POST', '/api/demo/switch-user', { cookie: current, body: { userId } }), 400, 'validation', label);
      assert.ok(malformed.error.fields?.userId, `${label}: userId field error`);
      assertUnchanged(h, book, before, label);
      await assertAuthenticated(h, current, p.owner, `E /api/me after ${label}`);
    }
    assert.equal(ok(await send<{ user: UserProfile } | ApiErrorBody>(h, 'GET', profilePath(p.owner), { cookie: current }), 'E own profile').user.id, p.owner);
    assertUnchanged(h, book, before, 'at the end');
  }),
);

test('with DEMO_MODE off the switch is refused while login and logout work as documented', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer({ demoMode: false }, async (h) => {
    const book = new SessionBook();
    assert.equal(ok(await send<{ demoMode: boolean } | ApiErrorBody>(h, 'GET', '/api/health'), 'health').demoMode, false);
    // The login route of the day, through the shared test client; its cookie is then replayed raw.
    const browser = h.server.client();
    await browser.login(PERSONA);
    const current = browser.cookieHeader;
    assert.ok(current !== undefined && /^sid=[^;]+$/.test(current), 'G login: a session cookie was issued');
    book.add('G', current);
    await assertAuthenticated(h, current, PERSONA, 'G /api/me');

    h.holdJobs();
    const before = capture(h, book);
    assert.deepEqual(before.sessions.map((r) => [r.session, r.userId]), [['G', PERSONA]]);
    for (const cookie of [current, undefined]) {
      const label = cookie ? 'switch with a session' : 'switch without a session';
      refused(await send(h, 'POST', '/api/demo/switch-user', { cookie, body: { userId: OTHER_PERSONA } }), 403, 'demo_mode_off', label);
      assertUnchanged(h, book, before, label);
    }
    await assertAuthenticated(h, current, PERSONA, 'G /api/me after refused switches');

    assertCleared(await send(h, 'POST', '/api/auth/logout', { cookie: current }), 'G logout');
    assert.deepEqual(book.rows(h.app), [], 'logout removed the session');
    assert.deepEqual(snapshotData(h.app.db), before.data, 'product state unchanged');
    refused(await send(h, 'GET', '/api/me', { cookie: current }), 401, 'unauthenticated', 'logged-out G /api/me');
  }),
);
