// HTTP regression coverage for interleavings the matching and wallet suites do not exercise:
// duplicate registration bursts, withdrawal before a queued matching run, top-up replay bursts
// followed by matching, and the full mutation authorization matrix. Every case drives the real
// HTTP server, sessions, job queue and SQLite services of an isolated in-memory app on a free port.
// See docs/parallel-matching-regression.md for how each case extends the existing tests.
import assert from 'node:assert/strict';
import type { SQLInputValue } from 'node:sqlite';
import { test } from 'node:test';
import type {
  ApiErrorBody,
  MatchConditionsInput,
  MatchOptions,
  MatchRequestResponse,
  MatchRequestsResponse,
  MatchRequestView,
  TopUpResponse,
} from '../src/shared/api.ts';
import type { CategoryId } from '../src/shared/domain.ts';
import { addDays } from '../src/shared/time.ts';
import type { AppContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { POLICY } from '../src/server/policy.ts';
import { SEED_POOL_TOKENS } from '../src/server/seed.ts';
import { getBalances, listUserEntries, netByType, verifyLedger } from '../src/server/services/ledger.ts';
import { scheduleMatching } from '../src/server/services/matching.ts';
import { startTestServer, type TestClient, type TestResponse, type TestServer } from './helpers.ts';

const TEST_TIMEOUT_MS = 30_000;
const ESCROW = POLICY.escrowTokens;
const PACKAGE = 10; // a mock top-up package (POLICY.topupPackages)
const BURST = 8;
const OWNER = 'u01'; // featured persona in 해운대: the defaults complete a seeded group in every category
const ATTACKER = 'u02';

interface Harness {
  server: TestServer;
  app: AppContext;
  /** Holds the job queue; every hold is released before the server closes, even on failure. */
  holdJobs: () => () => void;
}

/** A fresh isolated server per case. Holds are released in `finally` before the server and database close. */
async function withServer(fn: (h: Harness) => Promise<void>): Promise<void> {
  const server = await startTestServer();
  const releases: (() => void)[] = [];
  const holdJobs = () => {
    const release = server.app.jobs.hold();
    releases.push(release);
    return release;
  };
  try {
    await fn({ server, app: server.app, holdJobs });
  } finally {
    for (const release of releases) release();
    await server.close();
  }
}

const isApiError = (body: unknown): body is ApiErrorBody => typeof body === 'object' && body !== null && 'error' in body;

function ok<T extends object>(res: TestResponse<T | ApiErrorBody>, label: string): T {
  assert.equal(res.status, 200, `${label}: ${JSON.stringify(res.body)}`);
  assert.ok(!isApiError(res.body), label);
  return res.body;
}

function refused(res: TestResponse<unknown>, status: number, code: string, label: string): ApiErrorBody {
  assert.equal(res.status, status, `${label}: ${JSON.stringify(res.body)}`);
  assert.ok(isApiError(res.body), label);
  assert.equal(res.body.error.code, code, label);
  return res.body;
}

function count(app: AppContext, sql: string, ...params: SQLInputValue[]): number {
  const n = app.db.prepare(sql).get(...params)?.n;
  assert.ok(typeof n === 'number', sql);
  return n;
}

const requestsPath = (userId: string) => `/api/users/${userId}/match-requests`;

const register = (client: TestClient, userId: string, input: MatchConditionsInput) =>
  client.post<MatchRequestResponse | ApiErrorBody>(requestsPath(userId), { ...input, consent: true });

const topUp = (client: TestClient, userId: string, body: { tokens: number; method: string; idempotencyKey: string }) =>
  client.post<TopUpResponse | ApiErrorBody>(`/api/users/${userId}/wallet/topups`, body);

async function login(server: TestServer, userId: string): Promise<TestClient> {
  const client = server.client();
  await client.login(userId);
  return client;
}

async function defaultsOf(client: TestClient): Promise<MatchOptions> {
  return ok(await client.get<MatchOptions | ApiErrorBody>('/api/match/options'), 'match options');
}

async function requestById(client: TestClient, userId: string, id: number): Promise<MatchRequestView> {
  const list = ok(await client.get<MatchRequestsResponse | ApiErrorBody>(requestsPath(userId)), 'list requests');
  const found = list.requests.find((r) => r.id === id);
  assert.ok(found, `request ${id} is listed`);
  return found;
}

/** The ledger tables only: equal before and after means no token moved and no operation was recorded. */
function ledgerTables(app: AppContext): unknown {
  const { ledger_accounts, ledger_entries, idempotency_keys } = snapshotData(app.db);
  return { ledger_accounts, ledger_entries, idempotency_keys };
}

const holdsOf = (app: AppContext, userId: string) => listUserEntries(app, userId).filter((e) => e.type === 'hold');
const membershipsOf = (app: AppContext, userId: string) =>
  count(app, 'SELECT COUNT(*) AS n FROM meeting_members WHERE user_id = ?', userId);

/** A matched request: confirmed meeting, one membership, one escrow hold tied to that meeting, ledger consistent. */
function assertMatchedOnce(app: AppContext, request: MatchRequestView, available: number, label: string): void {
  assert.equal(request.status, 'matched', label);
  const meeting = request.meeting;
  assert.ok(meeting, `${label}: meeting view`);
  assert.equal(meeting.status, 'confirmed', label);
  assert.equal(meeting.members.filter((m) => m.isMe).length, 1, `${label}: listed once in the meeting`);
  assert.equal(membershipsOf(app, OWNER), 1, `${label}: one membership`);
  assert.equal(count(app, 'SELECT COUNT(*) AS n FROM meeting_members WHERE request_id = ?', request.id), 1, label);
  const holds = holdsOf(app, OWNER);
  assert.equal(holds.length, 1, `${label}: exactly one escrow hold`);
  assert.equal(holds[0]?.amount, ESCROW, label);
  assert.equal(holds[0]?.meetingId, meeting.id, label);
  assert.deepEqual(getBalances(app, OWNER), { available, escrow: ESCROW }, label);
  assert.equal(verifyLedger(app).ok, true, `${label}: ${verifyLedger(app).discrepancy}`);
}

/** Two full matching runs through the real queue change no row: no second membership, no second debit. */
async function assertRetriggerIsNoop(app: AppContext, label: string): Promise<void> {
  const settled = snapshotData(app.db);
  for (let run = 0; run < 2; run += 1) {
    scheduleMatching(app);
    assert.equal(app.jobs.isPending('matching'), true, `${label}: run ${run + 1} queued`);
    await app.jobs.idle();
  }
  assert.deepEqual(snapshotData(app.db), settled, `${label}: a repeated matching run changes nothing`);
}

// ---------- R2: concurrent duplicate registrations ----------

for (const category of ['futsal', 'online-study'] as const satisfies readonly CategoryId[]) {
  test(`${BURST} concurrent identical ${category} registrations: one request, no early debit, one membership and hold`, { timeout: TEST_TIMEOUT_MS }, () =>
    withServer(async ({ server, app, holdJobs }) => {
      const owner = await login(server, OWNER);
      ok(await topUp(owner, OWNER, { tokens: PACKAGE, method: 'card', idempotencyKey: `r2-${category}` }), 'top-up');
      const input = (await defaultsOf(owner)).defaults[category];
      const ledgerBefore = ledgerTables(app);

      const release = holdJobs();
      const burst = await Promise.all(Array.from({ length: BURST }, () => register(owner, OWNER, input)));
      const created = burst.filter((r) => r.status === 200);
      assert.equal(created.length, 1, 'exactly one registration succeeds');
      for (const res of burst.filter((r) => r.status !== 200)) refused(res, 409, 'duplicate_request', 'duplicate');
      const first = created[0];
      assert.ok(first);
      const request = ok(first, 'winning registration').request;
      assert.equal(request.status, 'waiting');

      const rows = (status: string) =>
        count(app, `SELECT COUNT(*) AS n FROM match_requests WHERE user_id = ? AND category = ? AND status IN (${status})`, OWNER, category);
      assert.equal(rows("'waiting', 'needs_charge'"), 1, 'one active request');
      assert.equal(count(app, 'SELECT COUNT(*) AS n FROM match_requests WHERE user_id = ?', OWNER), 1, 'no rejected row was stored');
      assert.equal(app.jobs.isPending('matching'), true, 'matching has not run yet');
      assert.deepEqual(ledgerTables(app), ledgerBefore, 'no funds move before matching');
      assert.equal(membershipsOf(app, OWNER), 0);

      release();
      await app.jobs.idle();
      const matched = await requestById(owner, OWNER, request.id);
      assertMatchedOnce(app, matched, PACKAGE - ESCROW, category);
      assert.equal(matched.meeting?.members.length, 4, 'the owner and the three seeded members');
      const others = app.db
        .prepare('SELECT user_id FROM meeting_members WHERE meeting_id = ? AND user_id <> ?')
        .all(matched.meeting?.id ?? '', OWNER)
        .map((row) => row.user_id);
      assert.equal(others.length, 3);
      for (const userId of others) {
        assert.ok(typeof userId === 'string');
        assert.deepEqual(getBalances(app, userId), { available: SEED_POOL_TOKENS - ESCROW, escrow: ESCROW }, userId);
        assert.equal(holdsOf(app, userId).length, 1, `${userId} is held once`);
      }
      await assertRetriggerIsNoop(app, category);
    }),
  );
}

// ---------- R3: withdrawal before the queued matching run ----------

test('a request withdrawn before its queued matching run never joins a meeting; the replacement matches once', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer(async ({ server, app, holdJobs }) => {
    const owner = await login(server, OWNER);
    ok(await topUp(owner, OWNER, { tokens: PACKAGE, method: 'card', idempotencyKey: 'r3' }), 'top-up');
    const input = (await defaultsOf(owner)).defaults.futsal;
    const seededFutsal = () => count(app, "SELECT COUNT(*) AS n FROM match_requests WHERE category = 'futsal' AND status = 'waiting' AND user_id <> ?", OWNER);
    assert.equal(seededFutsal(), 3, 'three seeded members wait for futsal');
    const ledgerBefore = ledgerTables(app);

    const release = holdJobs();
    const original = ok(await register(owner, OWNER, input), 'register').request;
    assert.equal(app.jobs.isPending('matching'), true, 'the matching run is queued');
    assert.equal(original.waiting?.reason, null, 'a group is possible when the run starts');
    const withdrawn = ok(
      await owner.post<MatchRequestResponse | ApiErrorBody>(`${requestsPath(OWNER)}/${original.id}/withdraw`),
      'withdraw',
    ).request;
    assert.equal(withdrawn.status, 'withdrawn');
    assert.equal(app.jobs.isPending('matching'), true, 'withdrawal happened before the run');

    release();
    await app.jobs.idle();
    const after = await requestById(owner, OWNER, original.id);
    assert.equal(after.status, 'withdrawn');
    assert.equal(after.meeting, null);
    assert.equal(count(app, 'SELECT COUNT(*) AS n FROM meeting_members WHERE request_id = ?', original.id), 0, 'never a member');
    assert.equal(count(app, "SELECT COUNT(*) AS n FROM meetings WHERE category = 'futsal'"), 0, 'no futsal meeting formed without it');
    assert.equal(seededFutsal(), 3, 'the seeded members keep waiting');
    assert.deepEqual(ledgerTables(app), ledgerBefore, 'no escrow was taken');
    assert.deepEqual(getBalances(app, OWNER), { available: PACKAGE, escrow: 0 });
    assert.equal(verifyLedger(app).ok, true);

    const replacement = ok(await register(owner, OWNER, input), 're-register').request;
    assert.notEqual(replacement.id, original.id, 'the replacement is a new request');
    await app.jobs.idle();
    assertMatchedOnce(app, await requestById(owner, OWNER, replacement.id), PACKAGE - ESCROW, 'replacement');
    assert.equal((await requestById(owner, OWNER, original.id)).status, 'withdrawn', 'the original keeps its identity');
    assert.equal(count(app, 'SELECT COUNT(*) AS n FROM meeting_members WHERE request_id = ?', original.id), 0);
    await assertRetriggerIsNoop(app, 'replacement');
  }),
);

// ---------- R4: top-up replay burst followed by matching ----------

test(`${BURST} concurrent top-ups with one key credit once; a conflicting replay changes nothing; matching debits once`, { timeout: TEST_TIMEOUT_MS }, () =>
  withServer(async ({ server, app }) => {
    const owner = await login(server, OWNER);
    const body = { tokens: PACKAGE, method: 'card', idempotencyKey: 'r4-burst' };
    const responses = await Promise.all(Array.from({ length: BURST }, () => topUp(owner, OWNER, body)));
    const bodies = responses.map((res, i) => ok(res, `top-up ${i}`));
    const original = bodies[0]?.result;
    assert.ok(original);
    assert.equal(original.entries.length, 1);
    for (const replay of bodies) {
      assert.deepEqual(replay.result, original, 'every response replays the stored result');
      assert.deepEqual([replay.wallet.available, replay.wallet.escrow], [PACKAGE, 0]);
    }
    const topups = () => listUserEntries(app, OWNER).filter((e) => e.type === 'topup');
    assert.equal(topups().length, 1, 'exactly one credit');
    assert.equal(count(app, 'SELECT COUNT(*) AS n FROM idempotency_keys WHERE key = ?', `wallet:${OWNER}:topup:${body.idempotencyKey}`), 1, 'one operation');
    assert.deepEqual(getBalances(app, OWNER), { available: PACKAGE, escrow: 0 });

    const beforeConflict = snapshotData(app.db);
    refused(await topUp(owner, OWNER, { ...body, tokens: 30 }), 409, 'idempotency_conflict', 'conflicting amount');
    assert.deepEqual(snapshotData(app.db), beforeConflict, 'the conflict changes no balance or entry');

    const request = ok(await register(owner, OWNER, (await defaultsOf(owner)).defaults.futsal), 'register').request;
    await app.jobs.idle();
    assertMatchedOnce(app, await requestById(owner, OWNER, request.id), PACKAGE - ESCROW, 'matching after the burst');
    const net = netByType(app, OWNER);
    assert.deepEqual([net.topup, net.hold], [PACKAGE, ESCROW], 'one credit and one debit for the owner');
    const { available, escrow } = getBalances(app, OWNER);
    assert.equal(available + escrow, net.topup - net.refund, 'the owner’s tokens are conserved');

    const replayAfter = ok(await topUp(owner, OWNER, body), 'replay after matching');
    assert.deepEqual(replayAfter.result, original, 'still the original result');
    assert.deepEqual([replayAfter.wallet.available, replayAfter.wallet.escrow], [PACKAGE - ESCROW, ESCROW], 'no second credit');
    const beforeLateConflict = snapshotData(app.db);
    refused(await topUp(owner, OWNER, { ...body, tokens: 50 }), 409, 'idempotency_conflict', 'late conflicting amount');
    assert.deepEqual(snapshotData(app.db), beforeLateConflict);
    assert.equal(topups().length, 1);
    assert.equal(verifyLedger(app).ok, true);
  }),
);

// ---------- R5: matching mutation authorization matrix ----------

interface Denial {
  label: string;
  client: TestClient;
  path: string;
  body?: unknown;
  status: number;
  code: string;
}

test('register, withdraw, resume and apply-suggestion: 401, 403 and malformed ids change no state and queue no job', { timeout: TEST_TIMEOUT_MS }, () =>
  withServer(async ({ server, app, holdJobs }) => {
    const owner = await login(server, OWNER);
    const attacker = await login(server, ATTACKER);
    const anonymous = server.client();
    ok(await topUp(owner, OWNER, { tokens: PACKAGE, method: 'card', idempotencyKey: 'r5-1' }), 'top-up');
    const options = await defaultsOf(owner);
    const defaults = options.defaults;

    // Fixtures, registered while matching is held so each passes the balance check before any escrow:
    // a waiting 보드게임 request two days ahead (not_enough_people, with suggestions), and futsal +
    // running requests whose groups both form — the second escrow fails, leaving one needs_charge.
    const fixtures = holdJobs();
    const lonely = ok(
      await register(owner, OWNER, { ...defaults.boardgame, windows: [{ date: addDays(options.today, 2), start: '19:00', end: '22:00' }] }),
      'waiting fixture',
    ).request;
    ok(await register(owner, OWNER, defaults.futsal), 'futsal fixture');
    ok(await register(owner, OWNER, defaults.running), 'running fixture');
    fixtures();
    await app.jobs.idle();

    const list = ok(await owner.get<MatchRequestsResponse | ApiErrorBody>(requestsPath(OWNER)), 'list').requests;
    const charge = list.filter((r) => r.status === 'needs_charge');
    assert.equal(charge.length, 1, 'one needs_charge fixture');
    const needsCharge = charge[0];
    assert.ok(needsCharge);
    const waiting = list.find((r) => r.id === lonely.id);
    assert.ok(waiting);
    assert.equal(waiting.status, 'waiting');
    assert.ok(waiting.waiting);
    assert.equal(waiting.waiting.reason, 'not_enough_people');
    const suggestion = waiting.waiting.suggestions[0];
    assert.ok(suggestion, 'the waiting fixture has a suggestion');
    // Enough balance that the owner's own resume would succeed: a refusal cannot be a balance failure.
    ok(await topUp(owner, OWNER, { tokens: PACKAGE, method: 'card', idempotencyKey: 'r5-2' }), 'second top-up');
    assert.ok(getBalances(app, OWNER).available >= ESCROW);
    const registerBody = { ...defaults.surfing, consent: true }; // valid and no open surfing request

    const releaseDenials = holdJobs(); // a job queued by any denial would stay visible in the queue
    assert.equal(app.jobs.size, 0);

    const own = requestsPath(OWNER);
    const denials: Denial[] = [
      { label: 'anonymous register', client: anonymous, path: own, body: registerBody, status: 401, code: 'unauthenticated' },
      { label: 'register on the owner’s URL', client: attacker, path: own, body: registerBody, status: 403, code: 'forbidden' },
    ];
    const targets = [
      { action: 'withdraw', id: waiting.id, body: undefined },
      { action: 'resume', id: needsCharge.id, body: undefined },
      { action: 'apply-suggestion', id: waiting.id, body: { suggestionId: suggestion.id, consent: true } },
    ] as const;
    for (const { action, id, body } of targets) {
      denials.push(
        { label: `anonymous ${action}`, client: anonymous, path: `${own}/${id}/${action}`, body, status: 401, code: 'unauthenticated' },
        { label: `${action} on the owner’s URL`, client: attacker, path: `${own}/${id}/${action}`, body, status: 403, code: 'forbidden' },
        {
          label: `${action} of the owner’s id under the attacker’s URL`,
          client: attacker,
          path: `${requestsPath(ATTACKER)}/${id}/${action}`,
          body,
          status: 403,
          code: 'forbidden',
        },
      );
      for (const malformed of ['0', '-1', '1.5', String(Number.MAX_SAFE_INTEGER + 2)]) {
        denials.push({ label: `${action} with id ${malformed}`, client: owner, path: `${own}/${malformed}/${action}`, body, status: 400, code: 'validation' });
      }
    }

    for (const denial of denials) {
      const before = snapshotData(app.db); // requests, consent, memberships, meetings and every ledger table
      const res = await denial.client.post(denial.path, denial.body);
      const error = refused(res, denial.status, denial.code, denial.label);
      if (denial.status === 400) assert.ok(error.error.fields?.requestId, `${denial.label}: requestId field`);
      assert.deepEqual(snapshotData(app.db), before, `${denial.label}: state unchanged`);
      assert.equal(app.jobs.size, 0, `${denial.label}: no matching job queued`);
    }

    // The same inputs succeed for the owner, so every refusal above was authorization or id validation.
    const applied = ok(
      await owner.post<MatchRequestResponse | ApiErrorBody>(`${own}/${waiting.id}/apply-suggestion`, { suggestionId: suggestion.id, consent: true }),
      'owner applies the suggestion',
    ).request;
    assert.deepEqual([applied.id, applied.conditions], [waiting.id, suggestion.conditions]);
    assert.equal(ok(await owner.post<MatchRequestResponse | ApiErrorBody>(`${own}/${waiting.id}/withdraw`), 'owner withdraws').request.status, 'withdrawn');
    const resumed = ok(await owner.post<MatchRequestResponse | ApiErrorBody>(`${own}/${needsCharge.id}/resume`), 'owner resumes').request;
    assert.equal(resumed.status, 'waiting');
    const registered = ok(await owner.post<MatchRequestResponse | ApiErrorBody>(own, registerBody), 'owner registers').request;
    assert.equal(registered.category, 'surfing');
    assert.equal(app.jobs.isPending('matching'), true, 'the owner’s mutations queue matching');
    releaseDenials();
    await app.jobs.idle();
    assert.equal((await requestById(owner, OWNER, resumed.id)).status, 'matched', 'the resumed request forms its group');
    assert.equal((await requestById(owner, OWNER, registered.id)).status, 'matched', 'the registered request forms its group');
    assert.equal(verifyLedger(app).ok, true);
  }),
);
