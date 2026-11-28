// Durable SQLite state regression: committed product state and ledger idempotency keys survive a
// graceful close and reopen of the same database file, and a demo reset that fails part-way rolls
// back completely. Every case uses the real createAppContext on a file in a fresh OS temp directory
// with a fixed real-time source; nothing is mocked and no source is changed.
//
// The product state is a record from before the pivot (legacy-fixtures.ts): a confirmed futsal
// meeting with its requests, escrow holds, chat room and attendance rows, next to a modified
// profile of a seeded account, a nonzero clock offset and stored sessions.
//
// Scope: GRACEFUL reopen only. Each context is closed with db.close() after its job queue drained,
// which is what a clean server shutdown does. Process-crash or power-loss recovery (WAL replay of a
// killed process, torn writes) is NOT exercised here, and queued in-memory jobs are not durable: the
// JobQueue lives in the process, so a job that has not run before shutdown is simply gone.
// See docs/parallel-persistence.md for how each case extends the existing tests.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { ProfileInput } from '../src/shared/api.ts';
import { FIXED_DEMO_EPOCH, createAppContext, createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { snapshotData, tableNames, type Db } from '../src/server/db.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { meetingRow } from '../src/server/services/attendance.ts';
import { findSession } from '../src/server/services/auth.ts';
import { advanceClock, resetDemo } from '../src/server/services/demo.ts';
import { getBalances, holdGroup, release, topup, verifyLedger } from '../src/server/services/ledger.ts';
import { createUser, getUser, updateProfile } from '../src/server/services/users.ts';
import { formLegacyGroup, verifyLegacyMember, type LegacyGroup, type LegacyUser } from './legacy-fixtures.ts';

const TEST_TIMEOUT_MS = 30_000;
const TEMP_PREFIX = 'parallel-persistence-';
const PERSONA = 'u01'; // a seeded demo account: its profile is modified and must survive every reopen
const OTHER_PERSONA = 'u02';
const OFFSET_MINUTES = 120;
const OFFSET_MS = OFFSET_MINUTES * 60_000;
const EXTRA_TOKENS = 30;
const PROFILE: ProfileInput = {
  nickname: '영속확인지수',
  birthYear: 1995,
  gender: 'female',
  region: 'busan',
  district: 'busan-haeundae',
  departure: 'busan-haeundae',
  interests: [{ category: 'surfing', skill: 3 }],
  work: { workType: 'day', dayWork: null, shifts: [] },
};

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

/**
 * A stored session row, written directly so the case does not depend on today's login route: with a
 * mock social provider as a login before the pivot left it, or without one as a session has now.
 */
function insertSession(app: AppContext, userId: string, provider: 'kakao' | null): string {
  const id = randomBytes(32).toString('base64url');
  app.db
    .prepare('INSERT INTO sessions (id, user_id, provider, created_at) VALUES (?, ?, ?, ?)')
    .run(id, userId, provider, app.clock.now().toISOString());
  return id;
}

interface Fixture {
  sessionIds: [string, string];
  group: LegacyGroup;
  /** The first member of the legacy meeting. */
  owner: LegacyUser;
}

/**
 * Nontrivial committed state: a nonzero clock offset, a modified profile of a seeded account, two
 * sessions and a confirmed legacy futsal meeting of four fixture users (20 tokens each, 6 escrowed).
 */
async function buildState(app: AppContext): Promise<Fixture> {
  assert.equal(advanceClock(app, { minutes: OFFSET_MINUTES }).offsetMs, OFFSET_MS);
  updateProfile(app, PERSONA, PROFILE);
  const sessionIds: [string, string] = [insertSession(app, PERSONA, 'kakao'), insertSession(app, OTHER_PERSONA, null)];
  const group = await formLegacyGroup(app, 'futsal', ['A', 'B', 'C', 'D']); // waits for the bot's opening messages
  const owner = group.users[0];
  assert.ok(owner, 'fixture members');
  assert.equal(app.jobs.size, 0, 'no job is pending before close');
  for (const u of group.users) assert.deepEqual(getBalances(app, u.id), { available: 14, escrow: 6 });
  assertConsistent(app, 'built state');
  return { sessionIds, group, owner };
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

    // Modified profile and sessions: both still resolve, and the pre-pivot provider is kept as stored.
    const profile = getUser(second, PERSONA);
    assert.equal(profile.nickname, PROFILE.nickname);
    assert.equal(profile.birthYear, PROFILE.birthYear);
    assert.equal(findSession(second, fixture.sessionIds[0])?.userId, PERSONA);
    assert.equal(findSession(second, fixture.sessionIds[1])?.userId, OTHER_PERSONA);
    assert.deepEqual(rows(second, 'SELECT id, user_id, provider FROM sessions ORDER BY rowid'), [
      { id: fixture.sessionIds[0], user_id: PERSONA, provider: 'kakao' },
      { id: fixture.sessionIds[1], user_id: OTHER_PERSONA, provider: null },
    ]);

    // Balances.
    const { meetingId, users, requests } = fixture.group;
    for (const u of users) assert.deepEqual(getBalances(second, u.id), { available: 14, escrow: 6 });

    // Request, meeting and membership associations, and the stored consent.
    const ownRequest = requests[0];
    assert.ok(ownRequest);
    const request = row(second, 'SELECT user_id, status, meeting_id, kind, consent FROM match_requests WHERE id = ?', ownRequest.id);
    assert.deepEqual({ ...request, consent: undefined }, { user_id: fixture.owner.id, status: 'matched', meeting_id: meetingId, kind: 'legacy', consent: undefined });
    assert.deepEqual(JSON.parse(request.consent as string), ownRequest.consent);
    assert.equal(ownRequest.consent.consentedAt, new Date(FIXED_DEMO_EPOCH + OFFSET_MS).toISOString());
    assert.deepEqual(row(second, 'SELECT category, status, escrow_amount, policy_version, policy, kind FROM meetings WHERE id = ?', meetingId), {
      category: 'futsal',
      status: 'confirmed',
      escrow_amount: 6,
      policy_version: 1,
      policy: null,
      kind: 'legacy',
    });
    const members = rows(
      second,
      `SELECT mm.user_id, mm.request_id, mm.team, r.user_id AS request_user, r.status, r.meeting_id
       FROM meeting_members mm JOIN match_requests r ON r.id = mm.request_id WHERE mm.meeting_id = ? ORDER BY mm.request_id`,
      meetingId,
    );
    assert.deepEqual(members.map((m) => m.user_id), users.map((u) => u.id));
    assert.deepEqual(members.map((m) => m.team), [1, 1, 2, 2], 'the futsal teams');
    for (const member of members) {
      assert.equal(member.request_user, member.user_id);
      assert.equal(member.status, 'matched');
      assert.equal(member.meeting_id, meetingId);
    }
    assert.ok(members.some((m) => m.user_id === fixture.owner.id && m.request_id === ownRequest.id));
    const holds = rows(second, "SELECT user_id, amount FROM ledger_entries WHERE type = 'hold' AND meeting_id = ? ORDER BY id", meetingId);
    assert.deepEqual(holds, users.map((u) => ({ user_id: u.id, amount: 6 })), 'one escrow hold per member');

    // The members-only room with the bot's three opening messages, and the attendance rows.
    assert.deepEqual(
      rows(second, 'SELECT user_id FROM chat_room_members WHERE room_id = ? ORDER BY rowid', meetingId).map((m) => m.user_id),
      users.map((u) => u.id),
    );
    assert.deepEqual(rows(second, 'SELECT seq, bot_key FROM chat_messages WHERE room_id = ? ORDER BY seq', meetingId), [
      { seq: 1, bot_key: 'icebreaker' },
      { seq: 2, bot_key: 'venue' },
      { seq: 3, bot_key: 'weather' },
    ]);
    assert.deepEqual(
      rows(second, 'SELECT user_id, status, returned FROM attendance WHERE meeting_id = ? ORDER BY rowid', meetingId),
      users.map((u) => ({ user_id: u.id, status: 'pending', returned: 0 })),
    );

    // A third open: migrations and seeding neither duplicate nor overwrite existing records.
    await file.close(second);
    const third = file.open();
    assert.deepEqual(captureState(third.db), before);
    assert.equal(userVersion(third.db), version);
    assert.equal(rows(third, 'SELECT id FROM users').length, (before.data.users as Row[]).length, 'no user was seeded again');
    assert.equal(getUser(third, PERSONA).nickname, PROFILE.nickname, 'the seed did not overwrite the modified profile');
    assertConsistent(third, 'after second reopen');
  });
});

test('ledger idempotency keys and an escrow return stay exactly-once across reopen', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withDbFile(async (file) => {
    const first = file.open();
    const fixture = await buildState(first);
    const { meetingId, users } = fixture.group;
    const owner = fixture.owner;
    const topupInput = { userId: owner.id, amount: EXTRA_TOKENS, idempotencyKey: 'persist-topup-1' };
    const granted = topup(first, topupInput);
    // The meeting's all-or-nothing escrow hold, exactly as it was committed.
    const holdInput = { idempotencyKey: `meeting:${meetingId}:hold`, meetingId, members: users.map((u) => ({ userId: u.id, amount: 6 })) };
    await file.close(first);

    const second = file.open();
    const settled = captureState(second.db);

    // Replays of committed keys return the stored results and write nothing.
    assert.deepEqual(topup(second, topupInput), granted);
    assert.deepEqual(captureState(second.db), settled, 'top-up replay writes nothing');
    assert.deepEqual(
      holdGroup(second, holdInput).entries.map((e) => [e.type, e.userId, e.amount, e.meetingId]),
      users.map((u) => ['hold', u.id, 6, meetingId]),
      'the stored escrow hold',
    );
    assert.deepEqual(captureState(second.db), settled, 'escrow hold replay writes nothing');

    // The same keys with a different, otherwise valid payload are conflicts and change nothing.
    assertHttpError(() => topup(second, { ...topupInput, amount: 50 }), 409, 'idempotency_conflict', 'top-up conflict');
    assert.deepEqual(captureState(second.db), settled);
    assertHttpError(() => holdGroup(second, { ...holdInput, members: holdInput.members.slice(1) }), 409, 'idempotency_conflict', 'escrow hold conflict');
    assert.deepEqual(captureState(second.db), settled);
    assert.deepEqual(getBalances(second, owner.id), { available: 44, escrow: 6 });
    assertConsistent(second, 'after replays');

    // The owner checks in at the start of the meeting: exactly one escrow return.
    const meeting = meetingRow(second, meetingId);
    second.clock.set(new Date(meeting.starts_at));
    verifyLegacyMember(second, meetingId, owner.id);
    const after = captureState(second.db);
    const changed = new Set(['app_state', 'ledger_accounts', 'ledger_entries', 'idempotency_keys', 'attendance', 'attendance_attempts', 'notifications']);
    for (const table of Object.keys(settled.data).filter((t) => !changed.has(t))) {
      assert.deepEqual(after.data[table], settled.data[table], `${table} unchanged by the escrow return`);
    }
    assert.deepEqual(after.sessions, settled.sessions);
    const ownerAccounts = new Set([`user:${owner.id}:available`, `user:${owner.id}:escrow`]);
    const otherAccounts = (state: DbState) => (state.data.ledger_accounts as Row[]).filter((a) => !ownerAccounts.has(a.id as string));
    assert.deepEqual(otherAccounts(after), otherAccounts(settled), 'only the owner balances move');
    assert.deepEqual(getBalances(second, owner.id), { available: 50, escrow: 0 });

    const entriesBefore = settled.data.ledger_entries as Row[];
    const entriesAfter = after.data.ledger_entries as Row[];
    assert.deepEqual(entriesAfter.slice(0, entriesBefore.length), entriesBefore, 'existing entries untouched');
    assert.equal(entriesAfter.length, entriesBefore.length + 1, 'exactly one new entry');
    const returned = { ...(entriesAfter.at(-1) as Row) };
    const releaseKey = returned.operation_key;
    assert.ok(typeof releaseKey === 'string' && releaseKey.includes(meetingId) && releaseKey.includes(owner.id), 'a key of this meeting and member');
    assert.deepEqual({ ...returned, id: undefined }, {
      id: undefined,
      type: 'release',
      amount: 6,
      from_account: `user:${owner.id}:escrow`,
      to_account: `user:${owner.id}:available`,
      user_id: owner.id,
      meeting_id: meetingId,
      corrects_entry_id: null,
      operation_key: releaseKey,
      created_at: meeting.starts_at,
    });
    const keysBefore = (settled.data.idempotency_keys as Row[]).map((k) => k.key);
    assert.deepEqual((after.data.idempotency_keys as Row[]).map((k) => k.key), [...keysBefore, releaseKey]);
    assert.deepEqual(rows(second, 'SELECT status, returned FROM attendance WHERE meeting_id = ? AND user_id = ?', meetingId, owner.id), [
      { status: 'verified', returned: 1 },
    ]);
    assertConsistent(second, 'after escrow return');

    // Close, reopen and replay the return: the stored result, no second release.
    await file.close(second);
    const third = file.open();
    assert.deepEqual(captureState(third.db), after);
    const releaseInput = { userId: owner.id, meetingId, amount: 6, idempotencyKey: releaseKey };
    assert.deepEqual(release(third, releaseInput).entries.map((e) => e.id), [returned.id]);
    assert.deepEqual(captureState(third.db), after, 'release replay writes nothing');
    assertHttpError(() => release(third, { ...releaseInput, amount: 5 }), 409, 'idempotency_conflict', 'other amount');
    assert.deepEqual(captureState(third.db), after);
    // Checking in again, still inside the window, returns nothing more.
    verifyLegacyMember(third, meetingId, owner.id);
    assert.deepEqual(captureState(third.db).data.ledger_entries, after.data.ledger_entries, 'a repeated check-in moves no token');
    assert.equal(rows(third, "SELECT id FROM ledger_entries WHERE type = 'release' AND meeting_id = ? AND user_id = ?", meetingId, owner.id).length, 1);
    assert.deepEqual(getBalances(third, owner.id), { available: 50, escrow: 0 });
    assertConsistent(third, 'after replay');
  });
});

const FAULT_TRIGGER = 'persistence_reset_fault';
const FAULT_MESSAGE = 'persistence test: injected reset failure';
const EXTRA_NICKNAME = '임시사용자';

test('a reset that fails part-way rolls back completely; the retried reset restores the seed and persists', { timeout: TEST_TIMEOUT_MS }, async () => {
  let reference: AppContext | undefined;
  try {
    await withDbFile(async (file) => {
      const app = file.open();
      const fixture = await buildState(app);
      const extra = createUser(app, { nickname: EXTRA_NICKNAME, birthYear: 1990, gender: 'male', region: 'busan', district: 'busan-jung' });
      const extraSession = insertSession(app, extra.id, null);
      const version = userVersion(app.db);

      // TEMP trigger: lives only on this connection, never in the database file. Its WHEN clause holds
      // only once reset has already deleted the meetings and the non-seed user and re-inserted the
      // seeded users, so it aborts the first ledger entry the seed writes after those earlier writes.
      app.db.exec(`CREATE TEMP TRIGGER ${FAULT_TRIGGER} BEFORE INSERT ON main.ledger_entries
        WHEN NOT EXISTS (SELECT 1 FROM main.meetings)
          AND NOT EXISTS (SELECT 1 FROM main.users WHERE nickname = '${EXTRA_NICKNAME}')
          AND EXISTS (SELECT 1 FROM main.users)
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
      assert.equal(getUser(app, PERSONA).nickname, PROFILE.nickname);
      assert.equal(findSession(app, extraSession)?.userId, extra.id);
      for (const u of fixture.group.users) assert.deepEqual(getBalances(app, u.id), { available: 14, escrow: 6 });
      assertConsistent(app, 'after failed reset');

      app.db.exec(`DROP TRIGGER temp.${FAULT_TRIGGER}`);
      assert.deepEqual(rows(app, "SELECT name FROM sqlite_temp_master WHERE type = 'trigger'"), []);

      resetDemo(app);
      reference = createIsolatedContext({ realNow: () => FIXED_DEMO_EPOCH });
      const seed = snapshotData(reference.db);
      const restored = captureState(app.db);
      assert.deepEqual(restored.data, seed, 'product rows equal a freshly seeded reference');
      const survivors = (before.sessions as Row[]).filter((s) => s.user_id === PERSONA || s.user_id === OTHER_PERSONA);
      assert.deepEqual(
        survivors.map((s) => s.id),
        fixture.sessionIds,
        'the seeded users keep their sessions; the users the reset removed lose theirs',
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
      assert.equal(reopened.clock.now().getTime(), FIXED_DEMO_EPOCH);
      assert.equal(userVersion(reopened.db), version);
      assertConsistent(reopened, 'after reopen of the reset database');
    });
  } finally {
    if (reference?.db.isOpen) reference.db.close();
  }
});
