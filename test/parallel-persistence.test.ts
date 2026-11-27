// Durable SQLite state regression: committed product state, idempotency keys and refund outcomes
// survive a graceful close and reopen of the same database file, and a demo reset that fails
// part-way rolls back completely. Every case uses the real createAppContext on a file in a fresh OS
// temp directory with a fixed real-time source; nothing is mocked and no source is changed.
//
// Scope: GRACEFUL reopen only. Each context is closed with db.close() after its job queue drained,
// which is what a clean server shutdown does. Process-crash or power-loss recovery (WAL replay of a
// killed process, torn writes) is NOT exercised here, and queued in-memory jobs are not durable: the
// JobQueue lives in the process, so a job that has not run before shutdown is simply gone.
// See docs/parallel-persistence.md for how each case extends the existing tests.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { LedgerResult, MatchRequestView, RefundView } from '../src/shared/api.ts';
import { FIXED_DEMO_EPOCH, createAppContext, createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { snapshotData, tableNames, type Db } from '../src/server/db.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { POLICY } from '../src/server/policy.ts';
import { SEED_POOL_TOKENS, SEED_USERS } from '../src/server/seed.ts';
import { createSession, findSession, mockLogin } from '../src/server/services/auth.ts';
import { advanceClock, resetDemo } from '../src/server/services/demo.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { getRequestView, matchDefaults, registerRequest } from '../src/server/services/match-requests.ts';
import { createUser, getUser, updateProfile } from '../src/server/services/users.ts';
import { mockTopUp, requestRefund, resolveRefund } from '../src/server/services/wallet.ts';

const TEST_TIMEOUT_MS = 30_000;
const TEMP_PREFIX = 'parallel-persistence-';
const OWNER = 'u01'; // featured persona in 해운대: the futsal defaults complete a group with the seeded pool
const OFFSET_MINUTES = 120;
const OFFSET_MS = OFFSET_MINUTES * 60_000;
const TOPUP_TOKENS = 30;
const REFUND_TOKENS = 5;
const ESCROW = POLICY.escrowTokens;
const PROFILE = { nickname: '영속확인지수', birthYear: 1995, gender: 'female', region: 'busan', district: 'busan-haeundae' };
const TOPUP_INPUT = { tokens: TOPUP_TOKENS, method: 'card', idempotencyKey: 'persist-topup-1' };
const REFUND_INPUT = { amount: REFUND_TOKENS, idempotencyKey: 'persist-refund-1' };

type Row = Record<string, unknown>;

interface DbFile {
  dbPath: string;
  /** A new context on the same file with the fixed real-time source. */
  open(): AppContext;
  /** Graceful shutdown: waits for queued jobs, then closes the database handle. */
  close(app: AppContext): Promise<void>;
}

/** A database file in a fresh temp directory; open handles and the directory are removed in `finally`. */
async function withDbFile(fn: (file: DbFile) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), TEMP_PREFIX));
  const dbPath = join(dir, 'app.db');
  const opened: AppContext[] = [];
  const close = async (app: AppContext) => {
    await app.jobs.idle();
    app.db.close();
  };
  try {
    await fn({
      dbPath,
      open: () => {
        const app = createAppContext({ dbPath, realNow: () => FIXED_DEMO_EPOCH, demoMode: true });
        opened.push(app);
        return app;
      },
      close,
    });
  } finally {
    for (const app of opened) if (app.db.isOpen) await close(app);
    // Remove only the directory this case created.
    if (dirname(dir) === tmpdir() && basename(dir).startsWith(TEMP_PREFIX)) {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

interface DbState {
  /** snapshotData: every table except PRESERVED_ON_RESET, in creation order. */
  data: Record<string, unknown[]>;
  /** The table snapshotData omits. */
  sessions: unknown[];
}

/** Every row of every application table, sessions included explicitly. */
function captureState(db: Db): DbState {
  const data = snapshotData(db);
  const omitted = tableNames(db).filter((table) => !(table in data));
  assert.deepEqual(omitted, ['sessions'], 'snapshotData omits exactly the sessions table, captured separately');
  return { data, sessions: db.prepare('SELECT * FROM sessions ORDER BY rowid').all() };
}

const userVersion = (db: Db): number => {
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  assert.ok(typeof version === 'number');
  return version;
};

const rows = (app: AppContext, sql: string, ...params: (string | number)[]): Row[] =>
  app.db.prepare(sql).all(...params).map((row) => ({ ...row }));

const row = (app: AppContext, sql: string, ...params: (string | number)[]): Row => {
  const found = app.db.prepare(sql).get(...params);
  assert.ok(found, sql);
  return { ...found };
};

/** Foreign keys, file integrity and the ledger's own verification at a settled checkpoint. */
function assertConsistent(app: AppContext, label: string): void {
  assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), [], `${label}: foreign_key_check`);
  assert.deepEqual(rows(app, 'PRAGMA quick_check'), [{ quick_check: 'ok' }], `${label}: quick_check`);
  const ledger = verifyLedger(app);
  assert.equal(ledger.ok, true, `${label}: ${ledger.discrepancy}`);
}

function assertHttpError(fn: () => unknown, status: number, code: string, label: string): void {
  assert.throws(fn, (error) => error instanceof HttpError && error.status === status && error.code === code, label);
}

interface Fixture {
  sessionIds: string[];
  topup: LedgerResult;
  request: MatchRequestView;
  refund: RefundView;
}

/**
 * Nontrivial committed state through the real services: a nonzero clock offset, a modified profile,
 * two sessions, a mock top-up, a confirmed futsal meeting with escrow and a pending refund.
 */
async function buildState(app: AppContext): Promise<Fixture> {
  assert.equal(advanceClock(app, { minutes: OFFSET_MINUTES }).offsetMs, OFFSET_MS);
  updateProfile(app, OWNER, PROFILE);
  const sessionIds = [mockLogin(app, { provider: 'kakao', userId: OWNER }).id, createSession(app, 'u02', null).id];
  const topup = mockTopUp(app, OWNER, TOPUP_INPUT);
  const registered = registerRequest(app, OWNER, { ...matchDefaults(app, OWNER).futsal, consent: true });
  assert.equal(registered.status, 'waiting');
  await app.jobs.idle(); // the queued matching run forms the group and holds every member's escrow
  const request = getRequestView(app, OWNER, registered.id);
  assert.equal(request.status, 'matched', 'the seeded futsal pool completes the group');
  const refund = requestRefund(app, OWNER, REFUND_INPUT);
  assert.equal(refund.status, 'requested');
  await app.jobs.idle();
  assert.equal(app.jobs.size, 0, 'no job is pending before close');
  assert.deepEqual(getBalances(app, OWNER), { available: TOPUP_TOKENS - ESCROW - REFUND_TOKENS, escrow: ESCROW });
  assertConsistent(app, 'built state');
  return { sessionIds, topup, request, refund };
}

test('graceful close and reopen of the same file preserves every committed row', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withDbFile(async (file) => {
    const first = file.open();
    const location = first.db.location();
    assert.equal(location, file.dbPath);
    const fixture = await buildState(first);
    const before = captureState(first.db);
    const version = userVersion(first.db);
    assert.ok(version > 0);
    await file.close(first);
    assert.equal(first.db.isOpen, false);

    const second = file.open();
    assert.notStrictEqual(second, first);
    assert.notStrictEqual(second.db, first.db);
    assert.notStrictEqual(second.clock, first.clock);
    assert.notStrictEqual(second.jobs, first.jobs);
    assert.equal(second.db.location(), location, 'the same database file');
    assert.equal(second.jobs.size, 0, 'nothing queued in the old process carries over');

    assert.deepEqual(captureState(second.db), before, 'every table, sessions included, is byte-for-byte unchanged');
    assert.equal(userVersion(second.db), version);
    assertConsistent(second, 'after reopen');

    // Clock offset and demo time.
    assert.equal(second.clock.offsetMs(), OFFSET_MS);
    assert.equal(second.clock.now().getTime(), FIXED_DEMO_EPOCH + OFFSET_MS);

    // Modified profile and sessions.
    const profile = getUser(second, OWNER);
    assert.equal(profile.nickname, PROFILE.nickname);
    assert.equal(profile.birthYear, PROFILE.birthYear);
    assert.deepEqual(findSession(second, fixture.sessionIds[0] as string), { id: fixture.sessionIds[0], userId: OWNER, provider: 'kakao' });
    assert.deepEqual(findSession(second, fixture.sessionIds[1] as string), { id: fixture.sessionIds[1], userId: 'u02', provider: null });

    // Balances.
    assert.deepEqual(getBalances(second, OWNER), { available: TOPUP_TOKENS - ESCROW - REFUND_TOKENS, escrow: ESCROW });

    // Request, meeting and membership associations, and the stored consent.
    const meetingId = fixture.request.meeting?.id;
    assert.ok(meetingId);
    const request = row(second, 'SELECT status, meeting_id, consent FROM match_requests WHERE id = ?', fixture.request.id);
    assert.equal(request.status, 'matched');
    assert.equal(request.meeting_id, meetingId);
    assert.deepEqual(JSON.parse(request.consent as string), fixture.request.consent);
    assert.equal(fixture.request.consent.consentedAt, new Date(FIXED_DEMO_EPOCH + OFFSET_MS).toISOString());
    assert.deepEqual(row(second, 'SELECT category, status, escrow_amount FROM meetings WHERE id = ?', meetingId), {
      category: 'futsal',
      status: 'confirmed',
      escrow_amount: ESCROW,
    });
    const members = rows(
      second,
      `SELECT mm.user_id, mm.request_id, r.user_id AS request_user, r.status, r.meeting_id
       FROM meeting_members mm JOIN match_requests r ON r.id = mm.request_id WHERE mm.meeting_id = ? ORDER BY mm.user_id`,
      meetingId,
    );
    assert.equal(members.length, 4);
    for (const member of members) {
      assert.equal(member.request_user, member.user_id);
      assert.equal(member.status, 'matched');
      assert.equal(member.meeting_id, meetingId);
    }
    assert.ok(members.some((m) => m.user_id === OWNER && m.request_id === fixture.request.id));
    const holds = rows(second, "SELECT user_id, amount FROM ledger_entries WHERE type = 'hold' AND meeting_id = ? ORDER BY user_id", meetingId);
    assert.deepEqual(holds, members.map((m) => ({ user_id: m.user_id, amount: ESCROW })), 'one escrow hold per member');
    for (const member of members.filter((m) => m.user_id !== OWNER)) {
      assert.deepEqual(getBalances(second, member.user_id as string), { available: SEED_POOL_TOKENS - ESCROW, escrow: ESCROW });
    }

    // The pending refund and its ledger entry.
    const refund = row(second, 'SELECT user_id, amount, status, entry_id, correction_entry_id, resolved_at FROM refunds WHERE id = ?', fixture.refund.id);
    assert.deepEqual({ ...refund, entry_id: undefined }, {
      user_id: OWNER, amount: REFUND_TOKENS, status: 'requested', entry_id: undefined, correction_entry_id: null, resolved_at: null,
    });
    assert.deepEqual(row(second, 'SELECT type, amount, from_account FROM ledger_entries WHERE id = ?', refund.entry_id as number), {
      type: 'refund', amount: REFUND_TOKENS, from_account: `user:${OWNER}:available`,
    });

    // A third open: migrations and seeding neither duplicate nor overwrite existing records.
    await file.close(second);
    const third = file.open();
    assert.deepEqual(captureState(third.db), before);
    assert.equal(userVersion(third.db), version);
    assert.equal(rows(third, 'SELECT id FROM users').length, SEED_USERS.length);
    assert.equal(getUser(third, OWNER).nickname, PROFILE.nickname, 'the seed did not overwrite the modified profile');
    assertConsistent(third, 'after second reopen');
  });
});

test('wallet idempotency keys and a refund failure stay exactly-once across reopen', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withDbFile(async (file) => {
    const first = file.open();
    const fixture = await buildState(first);
    await file.close(first);

    const second = file.open();
    const settled = captureState(second.db);

    // Replays of committed keys return the stored results and write nothing.
    assert.deepEqual(mockTopUp(second, OWNER, TOPUP_INPUT), fixture.topup);
    assert.deepEqual(captureState(second.db), settled, 'top-up replay writes nothing');
    assert.deepEqual(requestRefund(second, OWNER, REFUND_INPUT), fixture.refund);
    assert.deepEqual(captureState(second.db), settled, 'refund replay writes nothing');

    // The same keys with a different, otherwise valid payload are conflicts and change nothing.
    assertHttpError(() => mockTopUp(second, OWNER, { ...TOPUP_INPUT, tokens: 50 }), 409, 'idempotency_conflict', 'top-up conflict');
    assert.deepEqual(captureState(second.db), settled);
    assertHttpError(() => requestRefund(second, OWNER, { ...REFUND_INPUT, amount: 4 }), 409, 'idempotency_conflict', 'refund conflict');
    assert.deepEqual(captureState(second.db), settled);
    assertConsistent(second, 'after replays');

    // The mock processor fails the pending refund: exactly one compensating credit.
    const failed = resolveRefund(second, fixture.refund.id, { outcome: 'failed' });
    const resolvedAt = new Date(FIXED_DEMO_EPOCH + OFFSET_MS).toISOString();
    assert.deepEqual(failed, { ...fixture.refund, status: 'failed', resolvedAt });
    const after = captureState(second.db);
    const changed = new Set(['ledger_accounts', 'ledger_entries', 'idempotency_keys', 'refunds']);
    for (const table of Object.keys(settled.data).filter((t) => !changed.has(t))) {
      assert.deepEqual(after.data[table], settled.data[table], `${table} unchanged by the refund failure`);
    }
    assert.deepEqual(after.sessions, settled.sessions);
    const ownerAvailable = `user:${OWNER}:available`;
    const otherAccounts = (state: DbState) => (state.data.ledger_accounts as Row[]).filter((a) => a.id !== ownerAvailable);
    assert.deepEqual(otherAccounts(after), otherAccounts(settled), 'only the owner available balance moves');
    assert.deepEqual(getBalances(second, OWNER), { available: TOPUP_TOKENS - ESCROW, escrow: ESCROW });

    const refundEntryId = row(second, 'SELECT entry_id FROM refunds WHERE id = ?', fixture.refund.id).entry_id as number;
    const entriesBefore = settled.data.ledger_entries as Row[];
    const entriesAfter = after.data.ledger_entries as Row[];
    assert.deepEqual(entriesAfter.slice(0, entriesBefore.length), entriesBefore, 'existing entries untouched');
    assert.equal(entriesAfter.length, entriesBefore.length + 1, 'exactly one new entry');
    const correction = { ...(entriesAfter.at(-1) as Row) };
    const resolveKey = `refund:${fixture.refund.id}:resolve`;
    assert.deepEqual({ ...correction, id: undefined }, {
      id: undefined,
      type: 'correction',
      amount: REFUND_TOKENS,
      from_account: null,
      to_account: ownerAvailable,
      user_id: OWNER,
      meeting_id: null,
      corrects_entry_id: refundEntryId,
      operation_key: resolveKey,
      created_at: resolvedAt,
    });
    assert.deepEqual(
      row(second, 'SELECT status, correction_entry_id, resolved_at FROM refunds WHERE id = ?', fixture.refund.id),
      { status: 'failed', correction_entry_id: correction.id, resolved_at: resolvedAt },
    );
    const keysBefore = (settled.data.idempotency_keys as Row[]).map((k) => k.key);
    assert.deepEqual((after.data.idempotency_keys as Row[]).map((k) => k.key), [...keysBefore, resolveKey]);
    assertConsistent(second, 'after refund failure');

    // Close, reopen and replay the outcome: the stored result, no second correction.
    await file.close(second);
    const third = file.open();
    assert.deepEqual(captureState(third.db), after);
    assert.deepEqual(resolveRefund(third, fixture.refund.id, { outcome: 'failed' }), failed);
    assert.deepEqual(captureState(third.db), after, 'outcome replay writes nothing');
    assertHttpError(() => resolveRefund(third, fixture.refund.id, { outcome: 'completed' }), 409, 'idempotency_conflict', 'other outcome');
    assert.deepEqual(captureState(third.db), after);
    assert.equal(rows(third, 'SELECT id FROM ledger_entries WHERE corrects_entry_id = ?', refundEntryId).length, 1);
    assert.deepEqual(getBalances(third, OWNER), { available: TOPUP_TOKENS - ESCROW, escrow: ESCROW });
    assertConsistent(third, 'after outcome replay');
  });
});

const FAULT_TRIGGER = 'persistence_reset_fault';
const FAULT_MESSAGE = 'persistence test: injected reset failure';

test('a reset that fails part-way rolls back completely; the retried reset restores the seed and persists', { timeout: TEST_TIMEOUT_MS }, async () => {
  let reference: AppContext | undefined;
  try {
    await withDbFile(async (file) => {
      const app = file.open();
      const fixture = await buildState(app);
      const extra = createUser(app, { nickname: '임시사용자', birthYear: 1990, gender: 'male', region: 'busan', district: 'busan-jung' });
      assert.ok(!SEED_USERS.some((u) => u.id === extra.id));
      const extraSession = createSession(app, extra.id, null).id;
      const version = userVersion(app.db);

      // TEMP trigger: lives only on this connection, never in the database file. Its WHEN clause holds
      // only once reset has already deleted the meetings and the owner's request and re-inserted the
      // seeded pool, so it aborts the first seed top-up INSERT after those earlier writes.
      app.db.exec(`CREATE TEMP TRIGGER ${FAULT_TRIGGER} BEFORE INSERT ON main.ledger_entries
        WHEN NOT EXISTS (SELECT 1 FROM main.meetings)
          AND NOT EXISTS (SELECT 1 FROM main.match_requests WHERE user_id = '${OWNER}')
          AND EXISTS (SELECT 1 FROM main.match_requests)
        BEGIN SELECT RAISE(ABORT, '${FAULT_MESSAGE}'); END`);
      assert.deepEqual(rows(app, "SELECT name FROM sqlite_temp_master WHERE type = 'trigger'"), [{ name: FAULT_TRIGGER }]);

      const before = captureState(app.db);
      assert.ok((before.data.meetings as Row[]).length > 0 && before.sessions.length === 3, 'meaningful state to lose');
      assert.throws(
        () => resetDemo(app),
        (error) => error instanceof Error && error.message === FAULT_MESSAGE && (error as { code?: unknown }).code === 'ERR_SQLITE_ERROR',
        'the original injected error surfaces',
      );
      assert.equal(app.db.isTransaction, false, 'the reset transaction is closed');
      assert.deepEqual(captureState(app.db), before, 'every table, sessions included, is unchanged');
      assert.equal(app.clock.offsetMs(), OFFSET_MS);
      assert.equal(app.clock.now().getTime(), FIXED_DEMO_EPOCH + OFFSET_MS);
      assert.equal(getUser(app, OWNER).nickname, PROFILE.nickname);
      assert.equal(findSession(app, extraSession)?.userId, extra.id);
      assertConsistent(app, 'after failed reset');

      app.db.exec(`DROP TRIGGER temp.${FAULT_TRIGGER}`);
      assert.deepEqual(rows(app, "SELECT name FROM sqlite_temp_master WHERE type = 'trigger'"), []);

      resetDemo(app);
      reference = createIsolatedContext({ realNow: () => FIXED_DEMO_EPOCH });
      const seed = snapshotData(reference.db);
      const restored = captureState(app.db);
      assert.deepEqual(restored.data, seed, 'product rows equal a freshly seeded reference');
      const survivors = (before.sessions as Row[]).filter((s) => s.user_id !== extra.id);
      assert.deepEqual(
        survivors.map((s) => s.id),
        fixture.sessionIds,
        'the seeded users keep their sessions; only the non-seed user loses its own',
      );
      assert.deepEqual(restored.sessions, survivors);
      assert.equal(app.clock.offsetMs(), 0);
      assert.equal(app.clock.now().getTime(), FIXED_DEMO_EPOCH);
      assert.equal(userVersion(app.db), version);
      assertConsistent(app, 'after successful reset');

      await file.close(app);
      const reopened = file.open();
      assert.deepEqual(rows(reopened, "SELECT name FROM sqlite_temp_master WHERE type = 'trigger'"), [], 'the fault never reached the file');
      assert.deepEqual(captureState(reopened.db), restored, 'the successful reset persists');
      assert.deepEqual(snapshotData(reopened.db), seed);
      assert.equal(reopened.clock.offsetMs(), 0);
      assert.equal(userVersion(reopened.db), version);
      assertConsistent(reopened, 'after reopen of the reset database');
    });
  } finally {
    if (reference?.db.isOpen) reference.db.close();
  }
});
