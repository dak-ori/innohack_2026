// HTTP session lifecycle regression: a demo user switch rotates only the switching browser's
// session, logout revokes only the logged-out session, and a revoked cookie replayed later is 401
// and changes nothing. A failed or refused switch keeps the current session. Every case drives the
// real HTTP server, router, session cookie and SQLite services of an isolated in-memory app on a
// free port (startTestServer); nothing is mocked and no source is changed.
//
// Cookie handling: TestClient replaces its cookie on every Set-Cookie, so it cannot replay a cookie
// the server has replaced or cleared. This suite keeps each raw `sid=...` pair in test memory and
// sends it with fetch. Cookie values and session ids are secrets of the mock session: they are never
// logged, and no assertion message or diff contains them (session rows are compared by label).
// See docs/parallel-session-lifecycle.md for how each case extends the existing tests.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiErrorBody, MatchOptions, MatchRequestResponse, SessionResponse, TopUpResponse, UserProfile, WalletResponse } from '../src/shared/api.ts';
import type { AppContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { startTestServer, type TestServer } from './helpers.ts';

const TEST_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
const OWNER = 'u01'; // featured persona 바다타는지수
const OTHER = 'u02'; // featured persona 야간풋살민호
const TARGET = 'u42'; // a generated (non-featured) seeded user: only the demo switch can log in as it
const UNKNOWN_USER = 'u99'; // the seed has u01–u64
/** The documented session cookie: HttpOnly, SameSite=Lax, 30 days, not Secure (plain-HTTP LAN demo). */
const SESSION_COOKIE = /^(sid=[^;]+); Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/;
const CLEARED_COOKIE = 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
const PROFILE = { nickname: '세션확인지수', birthYear: 1996, gender: 'female', region: 'busan', district: 'busan-suyeong' };
const TOPUP = { tokens: 10, method: 'card', idempotencyKey: 'session-lifecycle-topup-1' };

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

/** Complete product state and every session row are unchanged and, with the queue held, no job was queued. */
function assertUnchanged(h: Harness, book: SessionBook, before: State, label: string): void {
  assert.deepEqual(snapshotData(h.app.db), before.data, `${label}: complete product state unchanged`);
  assert.deepEqual(book.rows(h.app), before.sessions, `${label}: every session row unchanged`);
  assert.equal(h.app.jobs.size, 0, `${label}: no job queued`);
  assert.equal(h.app.jobs.isPending('matching'), false, `${label}: no matching run pending`);
}

async function login(h: Harness, book: SessionBook, label: string, userId: string, provider: string): Promise<string> {
  const reply = await send<SessionResponse | ApiErrorBody>(h, 'POST', '/api/auth/mock-login', { body: { provider, userId } });
  const session = ok(reply, `${label} login`);
  assert.equal(session.user.id, userId, `${label} login user`);
  assert.equal(session.provider, provider, `${label} login provider`);
  const cookie = issuedCookie(reply, `${label} login`);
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
const topupPath = (userId: string) => `/api/users/${userId}/wallet/topups`;
const requestsPath = (userId: string) => `/api/users/${userId}/match-requests`;

/** Valid reads and writes on a user's own resources: profile, wallet, a top-up and (optionally) a match request. */
function resourceCalls(userId: string, registration?: object) {
  const calls: { method: 'GET' | 'POST' | 'PUT'; path: string; body?: unknown }[] = [
    { method: 'GET', path: profilePath(userId) },
    { method: 'PUT', path: profilePath(userId), body: PROFILE },
    { method: 'GET', path: walletPath(userId) },
    { method: 'POST', path: topupPath(userId), body: TOPUP },
  ];
  if (registration) calls.push({ method: 'POST', path: requestsPath(userId), body: registration });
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

test('a demo user switch rotates only the switching browser session and revokes its old cookie', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer({}, async (h) => {
    const book = new SessionBook();
    const browserA = await login(h, book, 'A1', OWNER, 'kakao');
    const browserB = await login(h, book, 'B', OWNER, 'naver');
    const registration = { ...ok(await send<MatchOptions | ApiErrorBody>(h, 'GET', '/api/match/options', { cookie: browserB }), 'options').defaults.futsal, consent: true };
    const atLogin = book.rows(h.app);
    assert.deepEqual(sessionsOf(atLogin), [['A1', OWNER, 'kakao'], ['B', OWNER, 'naver']]);
    const rowB = atLogin.find((r) => r.session === 'B');
    assert.ok(rowB, 'browser B row exists');

    // Browser A switches from u01 to a generated seeded user.
    const switchReply = await send<SessionResponse | ApiErrorBody>(h, 'POST', '/api/demo/switch-user', { cookie: browserA, body: { userId: TARGET } });
    const switched = ok(switchReply, 'switch');
    assert.equal(switched.user.id, TARGET);
    assert.equal(switched.user.featured, false);
    assert.equal(switched.provider, null);
    const rotated = issuedCookie(switchReply, 'switch');
    assert.ok(rotated !== browserA, 'switch issues a different cookie');
    book.add('A2', rotated);
    const afterSwitch = book.rows(h.app);
    assert.deepEqual(sessionsOf(afterSwitch), [['A2', TARGET, null], ['B', OWNER, 'naver']], 'old A1 row removed, one new row for A');
    assert.deepEqual(afterSwitch.find((r) => r.session === 'B'), rowB, 'browser B row unchanged');

    // Replaying the replaced cookie: 401 everywhere, nothing changes, nothing is queued.
    h.holdJobs();
    const before = capture(h, book);
    refused(await send(h, 'GET', '/api/me', { cookie: browserA }), 401, 'unauthenticated', 'replayed A1 /api/me');
    await assertAllRefused(h, book, before, browserA, resourceCalls(OWNER, registration), { status: 401, code: 'unauthenticated' }, 'replayed A1');

    // The new cookie authenticates as the target and reads its own resources, but u01's are 403.
    await assertAuthenticated(h, rotated, TARGET, 'A2 /api/me');
    assert.equal(ok(await send<{ user: UserProfile } | ApiErrorBody>(h, 'GET', profilePath(TARGET), { cookie: rotated }), 'A2 own profile').user.id, TARGET);
    assert.equal(typeof ok(await send<WalletResponse | ApiErrorBody>(h, 'GET', walletPath(TARGET), { cookie: rotated }), 'A2 own wallet').wallet.available, 'number');
    await assertAllRefused(h, book, before, rotated, resourceCalls(OWNER, registration), { status: 403, code: 'forbidden' }, 'A2 on u01 resources');

    // Browser B is still u01 and usable; its row was never touched.
    await assertAuthenticated(h, browserB, OWNER, 'B /api/me');
    assertUnchanged(h, book, before, 'after all denials');

    // Control: the same payloads succeed for the valid u01 session, and the held queue shows the
    // registration's matching run — so the denials above were authentication, not validation, and
    // the queue probe would have seen queued work.
    assert.equal(ok(await send<{ user: UserProfile } | ApiErrorBody>(h, 'PUT', profilePath(OWNER), { cookie: browserB, body: PROFILE }), 'B profile').user.nickname, PROFILE.nickname);
    assert.equal(ok(await send<TopUpResponse | ApiErrorBody>(h, 'POST', topupPath(OWNER), { cookie: browserB, body: TOPUP }), 'B top-up').result.entries.length, 1);
    ok(await send<MatchRequestResponse | ApiErrorBody>(h, 'POST', requestsPath(OWNER), { cookie: browserB, body: registration }), 'B registration');
    assert.equal(h.app.jobs.isPending('matching'), true, 'a valid registration queues the matching run');
    h.releaseJobs();
    await h.app.jobs.idle();
    assert.deepEqual(book.rows(h.app).find((r) => r.session === 'B'), rowB, 'browser B row still unchanged');

    // Repeated switches from the same client: always exactly one current row for A, never growing.
    const revoked = [browserA];
    let current = rotated;
    for (const [i, userId] of [OTHER, 'u43', TARGET].entries()) {
      const label = `A${i + 3}`;
      const reply = await send<SessionResponse | ApiErrorBody>(h, 'POST', '/api/demo/switch-user', { cookie: current, body: { userId } });
      assert.equal(ok(reply, `${label} switch`).user.id, userId);
      const next = issuedCookie(reply, `${label} switch`);
      book.add(label, next);
      revoked.push(current);
      current = next;
      const rows = book.rows(h.app);
      assert.deepEqual(sessionsOf(rows), [[label, userId, null], ['B', OWNER, 'naver']], `${label}: one current row for A, session count stays 2`);
      assert.deepEqual(rows.find((r) => r.session === 'B'), rowB, `${label}: browser B row unchanged`);
    }
    for (const [i, cookie] of revoked.entries()) {
      refused(await send(h, 'GET', '/api/me', { cookie }), 401, 'unauthenticated', `replaced cookie #${i + 1} /api/me`);
    }
    await assertAuthenticated(h, current, TARGET, 'current A /api/me');
    await assertAuthenticated(h, browserB, OWNER, 'B /api/me at the end');
  }),
);

test('logout of one same-user session revokes only that cookie; repeated logout is idempotent', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer({}, async (h) => {
    const book = new SessionBook();
    const first = await login(h, book, 'C1', OWNER, 'kakao');
    const second = await login(h, book, 'C2', OWNER, 'google');
    const bystander = await login(h, book, 'D', OTHER, 'naver');
    const atLogin = book.rows(h.app);
    assert.deepEqual(sessionsOf(atLogin), [['C1', OWNER, 'kakao'], ['C2', OWNER, 'google'], ['D', OTHER, 'naver']]);

    h.holdJobs();
    const productBefore = snapshotData(h.app.db);
    assertCleared(await send(h, 'POST', '/api/auth/logout', { cookie: first }), 'C1 logout');
    assert.deepEqual(book.rows(h.app), atLogin.filter((r) => r.session !== 'C1'), 'only the C1 row is removed; C2 and D rows unchanged');
    const before = capture(h, book);
    assert.deepEqual(before.data, productBefore, 'logout changes no product state');

    // The saved C1 cookie is revoked: /api/me and protected profile/wallet writes are 401 and change nothing.
    refused(await send(h, 'GET', '/api/me', { cookie: first }), 401, 'unauthenticated', 'replayed C1 /api/me');
    await assertAllRefused(h, book, before, first, resourceCalls(OWNER), { status: 401, code: 'unauthenticated' }, 'replayed C1');

    // The other session of the same user and the bystander still authenticate.
    await assertAuthenticated(h, second, OWNER, 'C2 /api/me');
    await assertAuthenticated(h, bystander, OTHER, 'D /api/me');

    // Repeated logout with the stale cookie, then with no cookie: the same public answer, nothing deleted.
    assertCleared(await send(h, 'POST', '/api/auth/logout', { cookie: first }), 'stale C1 logout');
    assertUnchanged(h, book, before, 'after stale logout');
    assertCleared(await send(h, 'POST', '/api/auth/logout'), 'cookie-less logout');
    assertUnchanged(h, book, before, 'after cookie-less logout');
    await assertAuthenticated(h, second, OWNER, 'C2 /api/me after repeated logouts');

    // Control: the same writes succeed for the surviving same-user session.
    assert.equal(ok(await send<{ user: UserProfile } | ApiErrorBody>(h, 'PUT', profilePath(OWNER), { cookie: second, body: PROFILE }), 'C2 profile').user.nickname, PROFILE.nickname);
    assert.equal(ok(await send<TopUpResponse | ApiErrorBody>(h, 'POST', topupPath(OWNER), { cookie: second, body: TOPUP }), 'C2 top-up').result.entries.length, 1);
    assert.deepEqual(book.rows(h.app), before.sessions, 'C2 and D rows unchanged at the end');
  }),
);

test('a failed switch keeps the current session and changes nothing', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer({}, async (h) => {
    const book = new SessionBook();
    const current = await login(h, book, 'E', OWNER, 'kakao');
    await login(h, book, 'F', OTHER, 'naver');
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
    await assertAuthenticated(h, current, OWNER, 'E /api/me after unknown-target switch');

    for (const userId of [42, null, [OTHER]]) {
      const label = `switch with userId ${JSON.stringify(userId)}`;
      const malformed = refused(await send(h, 'POST', '/api/demo/switch-user', { cookie: current, body: { userId } }), 400, 'validation', label);
      assert.ok(malformed.error.fields?.userId, `${label}: userId field error`);
      assertUnchanged(h, book, before, label);
      await assertAuthenticated(h, current, OWNER, `E /api/me after ${label}`);
    }
    assert.equal(ok(await send<{ user: UserProfile } | ApiErrorBody>(h, 'GET', profilePath(OWNER), { cookie: current }), 'E own profile').user.id, OWNER);
    assertUnchanged(h, book, before, 'at the end');
  }),
);

test('with DEMO_MODE off the switch is refused while mock login and logout work as documented', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer({ demoMode: false }, async (h) => {
    const book = new SessionBook();
    assert.equal(ok(await send<{ demoMode: boolean } | ApiErrorBody>(h, 'GET', '/api/health'), 'health').demoMode, false);
    const current = await login(h, book, 'G', OWNER, 'kakao');
    await assertAuthenticated(h, current, OWNER, 'G /api/me');

    h.holdJobs();
    const before = capture(h, book);
    assert.deepEqual(sessionsOf(before.sessions), [['G', OWNER, 'kakao']]);
    for (const cookie of [current, undefined]) {
      const label = cookie ? 'switch with a session' : 'switch without a session';
      refused(await send(h, 'POST', '/api/demo/switch-user', { cookie, body: { userId: OTHER } }), 403, 'demo_mode_off', label);
      assertUnchanged(h, book, before, label);
    }
    await assertAuthenticated(h, current, OWNER, 'G /api/me after refused switches');

    assertCleared(await send(h, 'POST', '/api/auth/logout', { cookie: current }), 'G logout');
    assert.deepEqual(book.rows(h.app), [], 'logout removed the session');
    assert.deepEqual(snapshotData(h.app.db), before.data, 'product state unchanged');
    refused(await send(h, 'GET', '/api/me', { cookie: current }), 401, 'unauthenticated', 'logged-out G /api/me');
  }),
);
