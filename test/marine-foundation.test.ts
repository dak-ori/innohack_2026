// t01 — 해양·야구 종목, 근무표 프로필과 데모 지갑: migration of earlier data, the profile with its
// work schedule, the one-time 가입 지급, the operator's 관리자 재지급, the read-only wallet and the
// explicit resume of a request that lacked demo tokens. Real services and HTTP routes throughout;
// expected numbers are the literals of the contract (100 tokens once, escrow 10).
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type {
  ApiErrorBody,
  PersonasResponse,
  SessionResponse,
  TokenGrantResponse,
  TokenGrantsResponse,
  UserProfile,
  WalletResponse,
} from '../src/shared/api.ts';
import { CATEGORIES, categoryLabel, SELECTABLE_CATEGORIES } from '../src/shared/domain.ts';
import { overlapsWork } from '../src/shared/schedule.ts';
import { createAppContext, createIsolatedContext, FIXED_DEMO_EPOCH, type AppContext } from '../src/server/context.ts';
import { LEGACY_SCHEMA_VERSION, migrate, openDatabase, snapshotData, tableNames, transaction, type Db } from '../src/server/db.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { createSession, demoLogin, demoSignup, findSession, setOperatorMode } from '../src/server/services/auth.ts';
import { getBalances, hold, release, topup, verifyLedger } from '../src/server/services/ledger.ts';
import { resumeRequest } from '../src/server/services/match-requests.ts';
import { storedMeetingPolicy } from '../src/server/services/meetings.ts';
import { createUser, getUser, publicProfile, registerUser } from '../src/server/services/users.ts';
import { getWallet, grantSignupTokens, grantTokensByOperator } from '../src/server/services/wallet.ts';
import { insertLegacyRefund, startTestServer, type TestClient, type TestServer } from './helpers.ts';

/** Rows as plain objects (node:sqlite returns them without a prototype), so they compare with literals. */
const all = (db: Db, sql: string, ...params: (string | number)[]): Record<string, unknown>[] =>
  db.prepare(sql).all(...params).map((row) => ({ ...row }));
const count = (db: Db, sql: string, ...params: (string | number)[]) => (db.prepare(sql).get(...params) as { n: number }).n;
const userVersion = (db: Db) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const isHttp = (status: number, code: string) => (e: unknown) => e instanceof HttpError && e.status === status && e.code === code;

async function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'marine-foundation-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

// ---------- R3: a database from before the pivot ----------

const T0 = '2026-11-20T01:00:00.000Z';

/** A database at the pre-pivot schema holding users, a confirmed 풋살 meeting, its escrow and a pending mock refund. */
function legacyDatabase(path: string): Db {
  const db = openDatabase(path, { migrateTo: LEGACY_SCHEMA_VERSION });
  db.exec(`
    INSERT INTO users (id, nickname, birth_year, gender, region, district, featured, intro, created_at) VALUES
      ('u01', '옛풋살지수', 1997, 'female', 'busan', 'busan-haeundae', 1, '주말 풋살', '${T0}'),
      ('u02', '옛풋살민호', 1993, 'male', 'ulsan', 'ulsan-nam', 0, '', '${T0}'),
      ('u03', '옛러너하나', 1999, 'female', 'gyeongnam', 'gyeongnam-changwon', 0, '', '${T0}');
    INSERT INTO user_interests (user_id, category, skill) VALUES
      ('u01', 'futsal', 3), ('u01', 'surfing', 2), ('u02', 'futsal', 2), ('u03', 'online-study', 1);
    INSERT INTO sessions (id, user_id, provider, created_at) VALUES ('legacy-session', 'u01', 'kakao', '${T0}');
    INSERT INTO venues (id, name, category, district, lat, lng, cost_krw) VALUES
      ('v-futsal-haeundae', '해운대 실내 풋살장', 'futsal', 'busan-haeundae', 35.1689, 129.1571, 8000);
    INSERT INTO travel_times (from_district, to_district, minutes) VALUES ('busan-haeundae', 'ulsan-nam', 80);

    INSERT INTO ledger_accounts (id, kind, user_id, meeting_id, balance) VALUES
      ('user:u01:available', 'available', 'u01', NULL, 14), ('user:u01:escrow', 'escrow', 'u01', NULL, 6),
      ('user:u02:available', 'available', 'u02', NULL, 4), ('user:u02:escrow', 'escrow', 'u02', NULL, 6),
      ('user:u03:available', 'available', 'u03', NULL, 0);
    INSERT INTO ledger_entries (id, type, amount, from_account, to_account, user_id, meeting_id, operation_key, created_at) VALUES
      (1, 'topup', 20, NULL, 'user:u01:available', 'u01', NULL, 'wallet:u01:topup:a', '${T0}'),
      (2, 'topup', 10, NULL, 'user:u02:available', 'u02', NULL, 'wallet:u02:topup:a', '${T0}'),
      (3, 'hold', 6, 'user:u01:available', 'user:u01:escrow', 'u01', 'm1', 'meeting:m1:hold', '${T0}'),
      (4, 'hold', 6, 'user:u02:available', 'user:u02:escrow', 'u02', 'm1', 'meeting:m1:hold', '${T0}'),
      (5, 'topup', 5, NULL, 'user:u03:available', 'u03', NULL, 'wallet:u03:topup:a', '${T0}'),
      (6, 'refund', 5, 'user:u03:available', NULL, 'u03', NULL, 'wallet:u03:refund:a', '${T0}');
    INSERT INTO idempotency_keys (key, operation, params, result, created_at) VALUES
      ('meeting:m1:hold', 'hold-group', '{"meetingId":"m1"}', '{"entries":[]}', '${T0}');
    INSERT INTO refunds (id, user_id, amount, status, entry_id, requested_at) VALUES (1, 'u03', 5, 'requested', 6, '${T0}');

    INSERT INTO meetings (id, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, created_at) VALUES
      ('m1', 'futsal', 'confirmed', '2026-11-29T01:00:00.000Z', '2026-11-29T03:00:00.000Z', 'v-futsal-haeundae', 6, '{"score":0.8}', '${T0}');
    INSERT INTO match_requests (id, user_id, category, status, conditions, consent, meeting_id, created_at, updated_at) VALUES
      (1, 'u01', 'futsal', 'matched', '{"format":"offline","category":"futsal"}', '{"escrowTokens":6}', 'm1', '${T0}', '${T0}'),
      (2, 'u02', 'futsal', 'matched', '{"format":"offline","category":"futsal"}', '{"escrowTokens":6}', 'm1', '${T0}', '${T0}'),
      (3, 'u03', 'running', 'needs_charge', '{"format":"offline","category":"running"}', '{"escrowTokens":6}', NULL, '${T0}', '${T0}');
    INSERT INTO meeting_members (meeting_id, user_id, request_id, skill, manner, travel_minutes, team, effective_skill) VALUES
      ('m1', 'u01', 1, 3, 3.0, 15, 1, 3), ('m1', 'u02', 2, 2, 3.0, 80, 2, 2);
    INSERT INTO chat_rooms (id, created_at) VALUES ('m1', '${T0}');
    INSERT INTO chat_room_members (room_id, user_id, last_read_seq) VALUES ('m1', 'u01', 1), ('m1', 'u02', 0);
    INSERT INTO chat_messages (id, room_id, seq, sender_id, bot_key, body, labels, created_at) VALUES
      (1, 'm1', 1, 'u01', NULL, '내일 봬요', '[]', '${T0}');
    INSERT INTO notifications (id, user_id, type, title, body, link, created_at) VALUES
      (1, 'u01', 'match_formed', '매칭이 성사되었습니다', '풋살 2명', '/chat/m1', '${T0}');
    INSERT INTO meeting_checkin (meeting_id, code) VALUES ('m1', 'legacy-code');
    INSERT INTO attendance (meeting_id, user_id, status, location_ok, code_ok, mock, returned, verified_at) VALUES
      ('m1', 'u01', 'verified', 1, 1, 0, 0, '${T0}'), ('m1', 'u02', 'pending', 0, 0, 0, 0, NULL);
    INSERT INTO penalties (meeting_id, user_id, reason, points, status, created_at) VALUES ('m1', 'u02', 'no_show', 0.5, 'active', '${T0}');
    INSERT INTO peer_ratings (meeting_id, rater_id, target_id, manner, punctuality, skill_fit, created_at) VALUES
      ('m1', 'u01', 'u02', 4, 5, 0, '${T0}');
  `);
  return db;
}

/** Every row of every table, as stored. */
const dump = (db: Db): Record<string, Record<string, unknown>[]> =>
  Object.fromEntries(tableNames(db).map((table) => [table, all(db, `SELECT * FROM "${table}" ORDER BY rowid`)]));

const ledgerSums = (db: Db) => all(db, 'SELECT type, SUM(amount) AS total, COUNT(*) AS n FROM ledger_entries GROUP BY type ORDER BY type');
const balances = (db: Db) => all(db, 'SELECT id, balance FROM ledger_accounts ORDER BY id');
const insertInterest = (db: Db, category: string) =>
  db.prepare('INSERT INTO user_interests (user_id, category, skill) VALUES (?, ?, 2)').run('u02', category);

test('upgrading a pre-pivot database keeps every row, the ledger sums and balances, and the old meeting', () =>
  withTempDir((dir) => {
    const path = join(dir, 'legacy.db');
    const db = legacyDatabase(path);
    assert.equal(userVersion(db), 9);
    assert.throws(() => insertInterest(db, 'fishing'), /CHECK constraint failed/, 'the old schema knows no marine category');
    const before = dump(db);

    migrate(db);

    assert.ok(userVersion(db) > 9);
    for (const [table, rows] of Object.entries(before)) {
      // Every row and value of the old schema is still there; the upgrade only adds columns and tables.
      const kept = all(db, `SELECT * FROM "${table}" ORDER BY rowid`).map((row, i) =>
        Object.fromEntries(Object.keys(rows[i] ?? row).map((column) => [column, row[column]])),
      );
      assert.deepEqual(kept, rows, table);
    }
    assert.deepEqual(ledgerSums(db), [
      { type: 'hold', total: 12, n: 2 },
      { type: 'refund', total: 5, n: 1 },
      { type: 'topup', total: 35, n: 3 },
    ]);
    assert.deepEqual(balances(db), [
      { id: 'user:u01:available', balance: 14 },
      { id: 'user:u01:escrow', balance: 6 },
      { id: 'user:u02:available', balance: 4 },
      { id: 'user:u02:escrow', balance: 6 },
      { id: 'user:u03:available', balance: 0 },
    ]);
    // Earlier records are marked as such, never re-read under the new policy.
    assert.deepEqual(all(db, 'SELECT id, category, status, escrow_amount, policy_version, policy, kind, weather_state FROM meetings'), [
      { id: 'm1', category: 'futsal', status: 'confirmed', escrow_amount: 6, policy_version: 1, policy: null, kind: 'legacy', weather_state: 'none' },
    ]);
    assert.deepEqual(all(db, 'SELECT DISTINCT kind, source FROM match_requests'), [{ kind: 'legacy', source: 'form' }]);
    assert.deepEqual(all(db, 'SELECT kind, trait, meeting_point, source FROM venues'), [
      { kind: 'legacy', trait: null, meeting_point: null, source: null },
    ]);
    assert.deepEqual(all(db, "SELECT departure, work_type, day_work FROM users WHERE id = 'u01'"), [
      { departure: null, work_type: 'day', day_work: null },
    ]);

    // The widened CHECKs accept the new categories and states, and still refuse an unknown one.
    for (const category of ['fishing', 'surfing', 'sup', 'scuba', 'baseball']) insertInterest(db, category);
    assert.throws(() => insertInterest(db, 'golf'), /CHECK constraint failed/);
    db.exec(`
      INSERT INTO venues (id, name, category, district, lat, lng, cost_krw, kind) VALUES ('st-x', '구장', 'baseball', 'busan-dongnae', 35.19, 129.06, 0, 'stadium');
      INSERT INTO meetings (id, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, created_at, policy_version, policy, kind)
        VALUES ('m2', 'sup', 'confirmed', '${T0}', '${T0}', 'st-x', 10, '{}', '${T0}', 2, '{"version":2}', 'conditional');
      INSERT INTO match_requests (user_id, category, status, conditions, consent, created_at, updated_at, kind)
        VALUES ('u02', 'scuba', 'on_hold', '{}', '{}', '${T0}', '${T0}', 'conditional'), ('u02', 'baseball', 'proposed', '{}', '{}', '${T0}', '${T0}', 'fixed');
      DELETE FROM match_requests WHERE id > 3; DELETE FROM meetings WHERE id = 'm2'; DELETE FROM venues WHERE id = 'st-x';
      DELETE FROM user_interests WHERE category IN ('fishing', 'sup', 'scuba', 'baseball') OR (user_id = 'u02' AND category = 'surfing');
    `);
    db.close();

    // The running app on the upgraded file: same users and balances, nobody is granted anything.
    const app = createAppContext({ dbPath: path, realNow: () => FIXED_DEMO_EPOCH, demoMode: true });
    try {
      assert.equal(count(app.db, 'SELECT COUNT(*) AS n FROM users'), 3, 'an existing database is not re-seeded');
      assert.deepEqual(balances(app.db), [
        { id: 'user:u01:available', balance: 14 },
        { id: 'user:u01:escrow', balance: 6 },
        { id: 'user:u02:available', balance: 4 },
        { id: 'user:u02:escrow', balance: 6 },
        { id: 'user:u03:available', balance: 0 },
      ]);
      const report = verifyLedger(app);
      assert.equal(report.ok, true, report.discrepancy ?? '');
      assert.deepEqual(report.totals, { available: 18, escrow: 12, pools: 0, unallocated: 0, topups: 35, refunds: 5 });

      // The old meeting and its people are still readable through the services.
      assert.equal(storedMeetingPolicy(app, 'm1'), null, 'a meeting from before the pivot has no policy snapshot');
      const owner = getUser(app, 'u01');
      assert.deepEqual(owner.interests, [{ category: 'surfing', skill: 2 }, { category: 'futsal', skill: 3 }]);
      assert.equal(owner.departure, 'busan-haeundae', 'no stored 출발지: the district stands in');
      assert.deepEqual(owner.work, { workType: 'day', dayWork: null, shifts: [] });
      assert.deepEqual(findSession(app, 'legacy-session'), { id: 'legacy-session', userId: 'u01', provider: 'kakao', operator: false });
      assert.deepEqual(
        getWallet(app, 'u01').history.map((h) => [h.label, h.type, h.amount, h.availableDelta, h.escrowDelta, h.meetingId, h.createdAt]),
        [
          ['예치', 'hold', 6, -6, 6, 'm1', T0],
          ['이전 모의 충전', 'topup', 20, 20, 0, null, T0],
        ],
      );
      const refunded = getWallet(app, 'u03');
      assert.deepEqual(refunded.history.map((h) => h.label), ['이전 모의 환불', '이전 모의 충전']);
      assert.deepEqual(refunded.legacyRefunds, [{ id: 1, userId: 'u03', amount: 5, status: 'requested', requestedAt: T0, resolvedAt: null }]);

      // Logging in changes nothing: an account from before the pivot gets no automatic grant.
      createSession(app, 'u02');
      demoLogin(app, { userId: 'u01' });
      assert.equal(count(app.db, 'SELECT COUNT(*) AS n FROM token_grants'), 0);
      assert.deepEqual(getBalances(app, 'u02'), { available: 4, escrow: 6 });
      assert.deepEqual(getBalances(app, 'u01'), { available: 14, escrow: 6 });

      // Reference places were added next to the old sample venue, which stays as it was.
      assert.equal(count(app.db, "SELECT COUNT(*) AS n FROM venues WHERE kind IN ('point', 'stadium')"), 15);
      assert.deepEqual(all(app.db, "SELECT id, name, category, cost_krw, kind FROM venues WHERE kind = 'legacy'"), [
        { id: 'v-futsal-haeundae', name: '해운대 실내 풋살장', category: 'futsal', cost_krw: 8000, kind: 'legacy' },
      ]);
    } finally {
      app.db.close();
    }
  }));

test('an upgrade that fails rolls back completely: version, rows and tables stay as they were', () =>
  withTempDir((dir) => {
    const db = legacyDatabase(join(dir, 'broken.db'));
    // A dangling reference the rebuild's foreign-key check must refuse.
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec("INSERT INTO meeting_members (meeting_id, user_id, request_id, skill, manner) VALUES ('ghost', 'u03', 3, 1, 3.0)");
    db.exec('PRAGMA foreign_keys = ON');
    const before = dump(db);
    const tables = tableNames(db);

    assert.throws(() => migrate(db), /foreign key violation/);

    assert.equal(userVersion(db), 9, 'the version did not move');
    assert.deepEqual(tableNames(db), tables, 'no half-built table is left behind');
    assert.deepEqual(dump(db), before, 'every old row is intact');
    assert.equal(db.isTransaction, false);
    assert.deepEqual(all(db, 'PRAGMA foreign_keys'), [{ foreign_keys: 1 }], 'foreign keys are enforced again');
    assert.throws(() => insertInterest(db, 'fishing'), /CHECK constraint failed/, 'still the old schema');

    // Once the data is repaired the same upgrade goes through.
    db.exec("DELETE FROM meeting_members WHERE meeting_id = 'ghost'");
    migrate(db);
    const fresh = openDatabase(':memory:');
    assert.equal(userVersion(db), userVersion(fresh));
    assert.deepEqual(tableNames(db), tableNames(fresh));
    insertInterest(db, 'fishing');
    fresh.close();
    db.close();
  }));

// ---------- HTTP fixtures ----------

let server: TestServer;
before(async () => {
  server = await startTestServer();
});
after(() => server.close());

const NIGHT = { date: '2026-12-04', start: '22:00', end: '06:00', label: '야간' };
const EARLY = { date: '2026-12-01', start: '06:00', end: '14:00', label: '주간' };

const profileInput = (patch: Record<string, unknown> = {}) => ({
  nickname: '거제교대근무',
  birthYear: 1992,
  gender: 'male',
  region: 'gyeongnam',
  district: 'gyeongnam-geoje',
  departure: 'gyeongnam-tongyeong',
  interests: [
    { category: 'baseball', skill: 1 },
    { category: 'fishing', skill: 3 },
  ],
  work: { workType: 'shift', dayWork: null, shifts: [NIGHT, EARLY] },
  ...patch,
});

/** Signs up a new account over HTTP and returns its logged-in client and user. */
async function signUp(nickname: string, target: TestServer = server): Promise<{ client: TestClient; user: UserProfile }> {
  const client = target.client();
  const res = await client.post<SessionResponse>('/api/auth/demo-signup', profileInput({ nickname }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { client, user: res.body.user };
}

async function operatorClient(userId = 'u08', target: TestServer = server): Promise<TestClient> {
  const client = target.client();
  await client.login(userId);
  await client.operatorMode(true);
  return client;
}

// ---------- R1, R7: the profile and its work schedule ----------

test('a profile saves and returns the 권역, 출발지, 종목별 숙련도 and a shift table with a shift across midnight', async () => {
  const { client, user } = await signUp('근무표저장');
  assert.equal(user.departure, 'gyeongnam-tongyeong');
  assert.deepEqual(user.interests, [{ category: 'fishing', skill: 3 }, { category: 'baseball', skill: 1 }], 'canonical category order');
  assert.deepEqual(user.work, { workType: 'shift', dayWork: null, shifts: [EARLY, NIGHT] }, 'ordered by date');

  const saved = await client.put<{ user: UserProfile }>(
    `/api/users/${user.id}/profile`,
    profileInput({
      nickname: '  근무표수정  ',
      region: 'ulsan',
      district: 'ulsan-dong',
      departure: 'ulsan-buk',
      interests: [{ category: 'scuba', skill: 4 }],
      work: {
        workType: 'shift',
        dayWork: { weekdays: [6, 5], start: '22:00', end: '06:00' },
        // The second shift starts the minute the first one ends: touching is not overlapping.
        shifts: [NIGHT, { date: '2026-12-05', start: '06:00', end: '14:00' }],
      },
    }),
  );
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const expected = {
    id: user.id,
    nickname: '근무표수정',
    region: 'ulsan',
    district: 'ulsan-dong',
    featured: false,
    intro: '',
    interests: [{ category: 'scuba', skill: 4 }],
    birthYear: 1992,
    gender: 'male',
    departure: 'ulsan-buk',
    work: {
      workType: 'shift',
      dayWork: { weekdays: [5, 6], start: '22:00', end: '06:00' },
      shifts: [NIGHT, { date: '2026-12-05', start: '06:00', end: '14:00', label: '' }],
    },
  };
  assert.deepEqual(saved.body.user, expected);
  const read = await client.get<{ user: UserProfile }>(`/api/users/${user.id}/profile`);
  assert.deepEqual(read.body.user, expected, 'what was saved is what is read back');
  assert.deepEqual((await client.get<SessionResponse>('/api/me')).body, { user: expected, operator: false });

  // 자정을 넘는 근무: Friday 22:00 runs to Saturday 06:00 in real time.
  const at = (text: string) => Date.parse(text);
  const { work } = read.body.user;
  assert.equal(overlapsWork(work, at('2026-12-05T02:00:00+09:00'), at('2026-12-05T03:00:00+09:00')), true);
  assert.equal(overlapsWork(work, at('2026-12-04T20:00:00+09:00'), at('2026-12-04T22:00:00+09:00')), false);
  assert.equal(overlapsWork(work, at('2026-12-05T14:00:00+09:00'), at('2026-12-05T16:00:00+09:00')), false);
});

test('invalid work schedules and profile fields are refused per field in Korean and change nothing', async () => {
  const { client, user } = await signUp('검증대상');
  const path = `/api/users/${user.id}/profile`;
  const shifts = (...list: unknown[]) => ({ work: { workType: 'shift', dayWork: null, shifts: list } });
  const dayWork = (value: unknown) => ({ work: { workType: 'day', dayWork: value, shifts: [] } });
  const cases: [name: string, patch: Record<string, unknown>, field: string, message: RegExp][] = [
    ['overlap across midnight', shifts(NIGHT, { date: '2026-12-05', start: '05:00', end: '13:00' }), 'work.shifts.1', /다른 근무\(2026-12-04 22:00–06:00\)와 시간이 겹칩니다/],
    ['the same shift twice', shifts(EARLY, EARLY), 'work.shifts.1', /시간이 겹칩니다/],
    ['a shift inside another', shifts({ date: '2026-12-01', start: '08:00', end: '09:00' }, EARLY), 'work.shifts.0', /시간이 겹칩니다/],
    ['not a calendar date', shifts({ date: '2026-02-30', start: '09:00', end: '18:00' }), 'work.shifts.0', /올바른 날짜/],
    ['not a time', shifts({ date: '2026-12-01', start: '24:00', end: '06:00' }), 'work.shifts.0', /HH:MM 형식/],
    ['missing end', shifts({ date: '2026-12-01', start: '09:00' }), 'work.shifts.0', /HH:MM 형식/],
    ['zero length', shifts({ date: '2026-12-01', start: '09:00', end: '09:00' }), 'work.shifts.0', /시작과 종료 시각이 같을 수 없습니다/],
    ['too far ahead', shifts({ date: '2027-01-30', start: '09:00', end: '18:00' }), 'work.shifts.0', /2025-11-27부터 2027-01-29까지만/],
    ['too long ago', shifts({ date: '2025-11-26', start: '09:00', end: '18:00' }), 'work.shifts.0', /2025-11-27부터 2027-01-29까지만/],
    ['a label that is not text', shifts({ ...EARLY, label: 7 }), 'work.shifts.0', /근무 이름은 20자 이내/],
    ['63 shifts', shifts(...Array.from({ length: 63 }, () => EARLY)), 'work.shifts', /최대 62건/],
    ['shifts is not a list', { work: { workType: 'shift', dayWork: null, shifts: 'none' } }, 'work.shifts', /목록이 올바르지 않습니다/],
    ['unknown work type', { work: { workType: 'night', dayWork: null, shifts: [] } }, 'work.workType', /근무 형태\(주간·교대 근무\)를 선택/],
    ['no schedule at all', { work: undefined }, 'work.workType', /근무 형태/],
    ['no weekday', dayWork({ weekdays: [], start: '09:00', end: '18:00' }), 'work.dayWork', /근무 요일을 하나 이상/],
    ['a weekday twice', dayWork({ weekdays: [1, 1], start: '09:00', end: '18:00' }), 'work.dayWork', /중복 없이/],
    ['weekday 7', dayWork({ weekdays: [7], start: '09:00', end: '18:00' }), 'work.dayWork', /근무 요일/],
    ['day work without times', dayWork({ weekdays: [1], start: '9시', end: '18:00' }), 'work.dayWork', /HH:MM 형식/],
    ['day work of zero length', dayWork({ weekdays: [1], start: '09:00', end: '09:00' }), 'work.dayWork', /같을 수 없습니다/],
    ['unknown departure', { departure: 'seoul-gangnam' }, 'departure', /출발지/],
    ['no departure', { departure: undefined }, 'departure', /출발지/],
    ['skill 5', { interests: [{ category: 'fishing', skill: 5 }] }, 'interests.0', /숙련도는 1~4/],
    ['a category twice', { interests: [{ category: 'sup', skill: 1 }, { category: 'sup', skill: 2 }] }, 'interests.1', /같은 종목을 두 번/],
    ['unknown category', { interests: [{ category: 'golf', skill: 1 }] }, 'interests.0', /낚시·서핑·SUP·스쿠버·야구 직관 중에서 선택/],
    ['interests is not a list', { interests: 'fishing' }, 'interests', /목록이 올바르지 않습니다/],
    ['district outside the region', { region: 'busan' }, 'district', /권역에 속한 구·군/],
    ['nickname too short', { nickname: 'a' }, 'nickname', /2~12자/],
    ['born too late', { birthYear: 2013 }, 'birthYear', /1940년부터 2012년 사이/],
  ];
  const stored = (await client.get<{ user: UserProfile }>(path)).body.user;
  for (const [name, patch, field, message] of cases) {
    const res = await client.put<ApiErrorBody>(path, profileInput({ nickname: '검증대상', ...patch }));
    assert.equal(res.status, 400, name);
    assert.equal(res.body.error.code, 'validation', name);
    assert.match(res.body.error.fields?.[field] ?? '', message, `${name}: ${JSON.stringify(res.body.error.fields)}`);
  }
  assert.deepEqual((await client.get<{ user: UserProfile }>(path)).body.user, stored, 'no refused save changed the profile');

  // Contrast: the limits themselves are accepted (62 shifts, the last allowed day).
  const days = Array.from({ length: 61 }, (_, i) => ({ date: `2026-12-${String((i % 31) + 1).padStart(2, '0')}`, start: i < 31 ? '01:00' : '13:00', end: i < 31 ? '02:00' : '14:00' }));
  const ok = await client.put<{ user: UserProfile }>(path, profileInput({ nickname: '검증대상', ...shifts(...days, { date: '2027-01-29', start: '23:00', end: '01:00' }) }));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.user.work.shifts.length, 62);
});

test("only the owner reads or writes a profile: another user's is 403 and an anonymous request is 401", async () => {
  const { client, user } = await signUp('프로필주인');
  const stranger = server.client();
  await stranger.login('u03');
  const anonymous = server.client();
  const path = `/api/users/${user.id}/profile`;
  const owned = (await client.get<{ user: UserProfile }>(path)).body.user;

  for (const [who, status, message] of [[stranger, 403, /본인의 정보만/], [anonymous, 401, /로그인이 필요합니다/]] as const) {
    const read = await who.get<ApiErrorBody>(path);
    assert.equal(read.status, status);
    assert.match(read.body.error.message, message);
    assert.equal(JSON.stringify(read.body).includes('shifts'), false, 'no schedule leaks with the refusal');
    const write = await who.put<ApiErrorBody>(path, profileInput({ nickname: '남이바꿈' }));
    assert.equal(write.status, status);
  }
  assert.deepEqual((await client.get<{ user: UserProfile }>(path)).body.user, owned);
});

test('work schedules, 출발지 and birth years never appear in the login picker or the user list', async () => {
  const own = server.client();
  await own.login('u02');
  const me = (await own.get<SessionResponse>('/api/me')).body.user;
  assert.equal(me.work.workType, 'shift');
  assert.ok(me.work.shifts.some((s) => s.end <= s.start), 'the seeded 교대근무자 has a shift across midnight, visible to himself');

  const publicKeys = ['featured', 'id', 'interests', 'intro', 'nickname', 'region', 'district'].sort();
  const personas = await server.client().get<PersonasResponse>('/api/auth/personas');
  const users = await server.client().get<{ users: Record<string, unknown>[] }>('/api/demo/users');
  assert.equal(personas.status, 200);
  assert.equal(personas.body.personas.length, 8);
  assert.ok(users.body.users.length >= 64);
  for (const listed of [...personas.body.personas, ...users.body.users]) {
    assert.deepEqual(Object.keys(listed).sort(), publicKeys);
  }
  for (const body of [personas.body, users.body]) {
    assert.doesNotMatch(JSON.stringify(body), /shifts|dayWork|workType|departure|birthYear|gender/);
  }
  assert.ok(users.body.users.some((u) => u.id === 'u02'), 'the 교대근무자 is listed, without his table');
  // The projection other features use to show a member to somebody else.
  assert.deepEqual(
    publicProfile(getUser(server.app, 'u02')),
    users.body.users.find((u) => u.id === 'u02'),
  );
});

test('an earlier category cannot be chosen any more, while a stored one keeps showing', async () => {
  const { client, user } = await signUp('옛종목보유');
  // A 풋살 skill recorded before the pivot.
  server.app.db.prepare("INSERT INTO user_interests (user_id, category, skill) VALUES (?, 'futsal', 3)").run(user.id);
  const path = `/api/users/${user.id}/profile`;

  for (const legacy of ['futsal', 'running', 'boardgame', 'online-study']) {
    const res = await client.put<ApiErrorBody>(path, profileInput({ nickname: '옛종목보유', interests: [{ category: legacy, skill: 2 }] }));
    assert.equal(res.status, 400, legacy);
    assert.match(res.body.error.fields?.['interests.0'] ?? '', /새로 선택할 수 없는 이전 종목입니다/, legacy);
  }
  const saved = await client.put<{ user: UserProfile }>(path, profileInput({ nickname: '옛종목보유', interests: [{ category: 'surfing', skill: 2 }] }));
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.user.interests, [{ category: 'surfing', skill: 2 }, { category: 'futsal', skill: 3 }]);

  // The vocabulary itself: five selectable categories in two meeting types; four kept only for display.
  assert.deepEqual(SELECTABLE_CATEGORIES.map((c) => [c.id, c.kind]), [
    ['fishing', 'conditional'],
    ['surfing', 'conditional'],
    ['sup', 'conditional'],
    ['scuba', 'conditional'],
    ['baseball', 'fixed'],
  ]);
  assert.deepEqual(CATEGORIES.filter((c) => !c.selectable).map((c) => [c.id, c.kind, categoryLabel(c.id)]), [
    ['futsal', 'legacy', '풋살'],
    ['running', 'legacy', '러닝'],
    ['boardgame', 'legacy', '보드게임'],
    ['online-study', 'legacy', '온라인 스터디'],
  ]);
});

// ---------- R4: 가입 지급, once ----------

test('signing up grants 100 demo tokens once through the ledger; logins and repeated grant calls add nothing', async () => {
  const { client, user } = await signUp('신규가입자');
  const wallet = (await client.get<WalletResponse>(`/api/users/${user.id}/wallet`)).body.wallet;
  assert.deepEqual(
    { available: wallet.available, escrow: wallet.escrow, escrowTokens: wallet.escrowTokens, signupGrant: wallet.signupGrant, legacyRefunds: wallet.legacyRefunds },
    { available: 100, escrow: 0, escrowTokens: 10, signupGrant: 100, legacyRefunds: [] },
  );
  assert.deepEqual(wallet.history.map((h) => [h.label, h.type, h.amount, h.availableDelta, h.escrowDelta]), [['가입 지급', 'topup', 100, 100, 0]]);
  const grants = () => all(server.app.db, 'SELECT kind, amount, reason, operator_id FROM token_grants WHERE user_id = ?', user.id);
  assert.deepEqual(grants(), [{ kind: 'signup', amount: 100, reason: '신규 가입', operator_id: null }]);

  // Logging in again and again — as the new account and as a seeded demo account.
  for (let i = 0; i < 3; i += 1) {
    await client.switchUser(user.id);
    await server.client().login('u01');
  }
  const first = grantSignupTokens(server.app, user.id);
  assert.deepEqual(grantSignupTokens(server.app, user.id), first, 'a repeated call returns the original grant');
  assert.deepEqual(grantSignupTokens(server.app, 'u01').amount, 100);
  assert.deepEqual(grants().length, 1);
  assert.deepEqual(getBalances(server.app, user.id), { available: 100, escrow: 0 });
  assert.deepEqual(getBalances(server.app, 'u01'), { available: 100, escrow: 0 });
  assert.equal(count(server.app.db, "SELECT COUNT(*) AS n FROM token_grants WHERE user_id = 'u01'"), 1);
  assert.equal(count(server.app.db, "SELECT COUNT(*) AS n FROM ledger_entries WHERE user_id = ? AND type = 'topup'", user.id), 1);
  // The database itself refuses a second 가입 지급 row for one account (the attempt is rolled back whole).
  assert.throws(
    () =>
      transaction(server.app.db, () => {
        const [entry] = topup(server.app, { userId: user.id, amount: 100, idempotencyKey: 'second-signup-attempt' }).entries;
        server.app.db
          .prepare("INSERT INTO token_grants (user_id, kind, amount, reason, entry_id, created_at) VALUES (?, 'signup', 100, '신규 가입', ?, ?)")
          .run(user.id, entry?.id ?? 0, T0);
      }),
    /UNIQUE constraint failed: token_grants\.user_id/,
  );
  assert.deepEqual(getBalances(server.app, user.id), { available: 100, escrow: 0 });
  assert.equal(verifyLedger(server.app).ok, true);
});

test('a refused sign-up creates neither an account nor a grant, and sign-up is closed when DEMO_MODE is off', async () => {
  const users = () => count(server.app.db, 'SELECT COUNT(*) AS n FROM users');
  const before = [users(), count(server.app.db, 'SELECT COUNT(*) AS n FROM token_grants')];
  const bad = await server.client().post<ApiErrorBody>('/api/auth/demo-signup', profileInput({ nickname: '가', interests: [{ category: 'futsal', skill: 1 }] }));
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.body.error.fields ?? {}).sort(), ['interests.0', 'nickname']);
  assert.deepEqual([users(), count(server.app.db, 'SELECT COUNT(*) AS n FROM token_grants')], before);

  const off = await startTestServer({ demoMode: false });
  try {
    const seeded = count(off.app.db, 'SELECT COUNT(*) AS n FROM users');
    const res = await off.client().post<ApiErrorBody>('/api/auth/demo-signup', profileInput({ nickname: '꺼진모드가입' }));
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'demo_mode_off');
    assert.throws(() => demoSignup(off.app, profileInput({ nickname: '꺼진모드가입' })), isHttp(403, 'demo_mode_off'));
    assert.equal(count(off.app.db, 'SELECT COUNT(*) AS n FROM users'), seeded);
    // Picking a demo account still works without demo mode.
    const client = off.client();
    await client.login('u01');
    assert.equal((await client.get<SessionResponse>('/api/me')).body.user.id, 'u01');
  } finally {
    await off.close();
  }
});

test('reopening the same database file never grants again, and an account created without a grant stays at zero', () =>
  withTempDir((dir) => {
    const dbPath = join(dir, 'app.db');
    const open = () => createAppContext({ dbPath, realNow: () => FIXED_DEMO_EPOCH, demoMode: true });
    const state = (app: AppContext) => ({
      users: count(app.db, 'SELECT COUNT(*) AS n FROM users'),
      grants: count(app.db, 'SELECT COUNT(*) AS n FROM token_grants'),
      entries: count(app.db, 'SELECT COUNT(*) AS n FROM ledger_entries'),
      totals: verifyLedger(app).totals,
    });

    const first = open();
    const fresh = registerUser(first, profileInput({ nickname: '재시작가입자' }));
    const bare = createUser(first, { nickname: '지급없는계정', birthYear: 1990, gender: 'female', region: 'busan', district: 'busan-nam' });
    const expected = state(first);
    assert.deepEqual(expected, {
      users: 66,
      grants: 65,
      entries: 65,
      totals: { available: 6500, escrow: 0, pools: 0, unallocated: 0, topups: 6500, refunds: 0 },
    });
    first.db.close();

    for (let restart = 0; restart < 2; restart += 1) {
      const app = open();
      createSession(app, fresh.id);
      createSession(app, bare.id);
      demoLogin(app, { userId: 'u01' });
      assert.deepEqual(state(app), expected, `restart ${restart + 1}`);
      assert.deepEqual(getBalances(app, fresh.id), { available: 100, escrow: 0 });
      assert.deepEqual(getBalances(app, 'u01'), { available: 100, escrow: 0 });
      assert.deepEqual(getBalances(app, bare.id), { available: 0, escrow: 0 }, 'no difference is paid to an account without a grant');
      assert.deepEqual(getWallet(app, bare.id).history, []);
      app.db.close();
    }
  }));

// ---------- R4, R5, R7: 관리자 재지급 ----------

const grantBody = (userId: string, patch: Record<string, unknown> = {}) => ({
  userId,
  amount: 100,
  reason: '시연 준비 재지급',
  idempotencyKey: `grant-${userId}-1`,
  ...patch,
});

test('관리자 재지급 is for an operator session only: an ordinary session, no session and DEMO_MODE off are refused', async () => {
  const { user } = await signUp('권한대상');
  const ordinary = server.client();
  await ordinary.login('u08');
  const anonymous = server.client();

  for (const [client, status, code] of [[ordinary, 403, 'operator_only'], [anonymous, 401, 'unauthenticated']] as const) {
    const post = await client.post<ApiErrorBody>('/api/operator/token-grants', grantBody(user.id));
    assert.deepEqual([post.status, post.body.error.code], [status, code]);
    const list = await client.get<ApiErrorBody>('/api/operator/token-grants');
    assert.deepEqual([list.status, list.body.error.code], [status, code]);
  }
  assert.equal((await ordinary.post<ApiErrorBody>('/api/operator/token-grants', grantBody(user.id))).body.error.message, '운영자 세션에서만 사용할 수 있습니다.');
  assert.equal((await anonymous.post('/api/demo/operator-session', { enabled: true })).status, 401, 'operator mode needs a logged-in session');
  assert.deepEqual(getBalances(server.app, user.id), { available: 100, escrow: 0 });

  // The same session, once switched to 운영자 mode, is allowed; switched back, it is refused again.
  const on = await ordinary.post<SessionResponse>('/api/demo/operator-session', { enabled: true });
  assert.deepEqual([on.status, on.body.operator, on.body.user.id], [200, true, 'u08']);
  assert.equal((await ordinary.get<SessionResponse>('/api/me')).body.operator, true);
  assert.equal((await ordinary.post('/api/demo/operator-session', { enabled: 'yes' })).status, 400);
  const granted = await ordinary.post<TokenGrantResponse>('/api/operator/token-grants', grantBody(user.id));
  assert.equal(granted.status, 200, JSON.stringify(granted.body));
  assert.deepEqual(granted.body.balances, { available: 200, escrow: 0 });

  // 운영자 mode belongs to that one session: another login of the same user does not have it,
  // and a 사용자 전환 starts a new session without it.
  const sameUser = server.client();
  await sameUser.login('u08');
  assert.equal((await sameUser.post<ApiErrorBody>('/api/operator/token-grants', grantBody(user.id, { idempotencyKey: 'k-other' }))).status, 403);
  const off = await ordinary.post<SessionResponse>('/api/demo/operator-session', { enabled: false });
  assert.equal(off.body.operator, false);
  assert.equal((await ordinary.post('/api/operator/token-grants', grantBody(user.id, { idempotencyKey: 'k-off' }))).status, 403);
  await ordinary.operatorMode(true);
  await ordinary.switchUser('u08');
  assert.equal((await ordinary.post('/api/operator/token-grants', grantBody(user.id, { idempotencyKey: 'k-switched' }))).status, 403);
  assert.deepEqual(getBalances(server.app, user.id), { available: 200, escrow: 0 });

  // DEMO_MODE off: refused at the route and in the service, even for a session flagged as operator.
  const offServer = await startTestServer({ demoMode: false });
  try {
    const client = offServer.client();
    await client.login('u08');
    const toggle = await client.post<ApiErrorBody>('/api/demo/operator-session', { enabled: true });
    assert.deepEqual([toggle.status, toggle.body.error.code], [403, 'demo_mode_off']);
    offServer.app.db.exec('UPDATE sessions SET operator = 1');
    for (const res of [
      await client.post<ApiErrorBody>('/api/operator/token-grants', grantBody('u01')),
      await client.get<ApiErrorBody>('/api/operator/token-grants'),
    ]) {
      assert.deepEqual([res.status, res.body.error.code], [403, 'demo_mode_off']);
    }
    assert.throws(() => grantTokensByOperator(offServer.app, 'u08', grantBody('u01')), isHttp(403, 'demo_mode_off'));
    const session = createSession(offServer.app, 'u08');
    assert.throws(() => setOperatorMode(offServer.app, session.id, true), isHttp(403, 'demo_mode_off'));
    assert.deepEqual(getBalances(offServer.app, 'u01'), { available: 100, escrow: 0 });
    assert.equal(count(offServer.app.db, "SELECT COUNT(*) AS n FROM token_grants WHERE kind = 'admin'"), 0);
  } finally {
    await offServer.close();
  }
});

test('관리자 재지급 records 대상·수량·사유·처리자·시각; a retried request is processed once and a new request grants again', async (t) => {
  const { client: recipient, user } = await signUp('재지급대상');
  const operator = await operatorClient('u08');
  const adminGrants = () => all(server.app.db, "SELECT amount, reason, operator_id, created_at FROM token_grants WHERE user_id = ? AND kind = 'admin' ORDER BY id", user.id);

  const list = await operator.get<TokenGrantsResponse>('/api/operator/token-grants');
  assert.equal(list.status, 200);
  assert.equal(list.body.defaultAmount, 100, 'the form starts at 100; nothing is granted by showing it');
  assert.deepEqual(adminGrants(), []);

  // The grant is stamped with the demo clock: 09:00 + 90 minutes.
  server.app.clock.advance(90 * 60_000);
  t.after(() => void server.app.clock.reset());
  const body = grantBody(user.id, { reason: '  시연 준비 재지급  ' });
  const first = await operator.post<TokenGrantResponse>('/api/operator/token-grants', body);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(
    { ...first.body.grant, id: 0 },
    { id: 0, userId: user.id, nickname: '재지급대상', kind: 'admin', amount: 100, reason: '시연 준비 재지급', operatorId: 'u08', createdAt: '2026-11-28T01:30:00.000Z' },
  );
  assert.deepEqual(first.body.balances, { available: 200, escrow: 0 });

  // The same request again — one by one and five at once — is the original result, not another grant.
  const retries = [await operator.post<TokenGrantResponse>('/api/operator/token-grants', body)];
  retries.push(...(await Promise.all(Array.from({ length: 5 }, () => operator.post<TokenGrantResponse>('/api/operator/token-grants', body)))));
  for (const retry of retries) assert.deepEqual([retry.status, retry.body], [200, first.body]);
  assert.deepEqual(adminGrants(), [{ amount: 100, reason: '시연 준비 재지급', operator_id: 'u08', created_at: '2026-11-28T01:30:00.000Z' }]);
  assert.deepEqual(getBalances(server.app, user.id), { available: 200, escrow: 0 });

  // The same key with other values is a conflict; a new key is a second grant.
  for (const patch of [{ amount: 50 }, { reason: '다른 사유' }, { userId: 'u01' }]) {
    const conflict = await operator.post<ApiErrorBody>('/api/operator/token-grants', { ...body, ...patch });
    assert.deepEqual([conflict.status, conflict.body.error.code], [409, 'idempotency_conflict'], JSON.stringify(patch));
  }
  const otherOperator = await operatorClient('u04');
  const stolenKey = await otherOperator.post<ApiErrorBody>('/api/operator/token-grants', body);
  assert.equal(stolenKey.status, 409, 'another 처리자 cannot replay the request as their own');
  assert.deepEqual(getBalances(server.app, 'u01'), { available: 100, escrow: 0 });

  const second = await operator.post<TokenGrantResponse>('/api/operator/token-grants', grantBody(user.id, { amount: 30, reason: '추가 시연', idempotencyKey: `grant-${user.id}-2` }));
  assert.equal(second.status, 200);
  assert.deepEqual(second.body.balances, { available: 230, escrow: 0 });
  assert.deepEqual(adminGrants().map((g) => [g.amount, g.reason, g.operator_id]), [[100, '시연 준비 재지급', 'u08'], [30, '추가 시연', 'u08']]);

  // The recipient sees balances and labelled history; the operator sees the grants newest first.
  const wallet = (await recipient.get<WalletResponse>(`/api/users/${user.id}/wallet`)).body.wallet;
  assert.deepEqual([wallet.available, wallet.escrow], [230, 0]);
  assert.deepEqual(wallet.history.map((h) => [h.label, h.type, h.availableDelta]), [
    ['관리자 재지급', 'topup', 30],
    ['관리자 재지급', 'topup', 100],
    ['가입 지급', 'topup', 100],
  ]);
  const after = (await operator.get<TokenGrantsResponse>('/api/operator/token-grants')).body.grants;
  assert.deepEqual(after.slice(0, 2).map((g) => [g.userId, g.kind, g.amount, g.operatorId]), [[user.id, 'admin', 30, 'u08'], [user.id, 'admin', 100, 'u08']]);
  assert.ok(after.some((g) => g.userId === user.id && g.kind === 'signup' && g.operatorId === null));
  assert.equal(verifyLedger(server.app).ok, true);
});

test('a grant needs an existing 대상, a positive whole 수량, a 사유 and a request key; nothing is granted otherwise', async () => {
  const { user } = await signUp('수량검증');
  const operator = await operatorClient('u08');
  const without = (key: string) => {
    const body: Record<string, unknown> = grantBody(user.id);
    delete body[key];
    return body;
  };
  const cases: [name: string, body: Record<string, unknown>, field: string, message: RegExp][] = [
    ['negative', grantBody(user.id, { amount: -100 }), 'amount', /1~1,000,000 사이의 정수/],
    ['zero', grantBody(user.id, { amount: 0 }), 'amount', /정수/],
    ['decimal', grantBody(user.id, { amount: 10.5 }), 'amount', /정수/],
    ['text', grantBody(user.id, { amount: '100' }), 'amount', /정수/],
    ['null', grantBody(user.id, { amount: null }), 'amount', /정수/],
    ['missing amount', without('amount'), 'amount', /정수/],
    ['too large', grantBody(user.id, { amount: 1_000_001 }), 'amount', /1~1,000,000/],
    ['unknown user', grantBody('u999'), 'userId', /지급 대상 사용자를 찾을 수 없습니다/],
    ['missing user', without('userId'), 'userId', /지급 대상을 선택/],
    ['blank reason', grantBody(user.id, { reason: '   ' }), 'reason', /지급 사유를 1~200자/],
    ['missing reason', without('reason'), 'reason', /지급 사유/],
    ['reason of 201 characters', grantBody(user.id, { reason: '가'.repeat(201) }), 'reason', /1~200자/],
    ['missing key', without('idempotencyKey'), 'idempotencyKey', /요청 키/],
  ];
  const state = () => [count(server.app.db, 'SELECT COUNT(*) AS n FROM token_grants'), count(server.app.db, 'SELECT COUNT(*) AS n FROM ledger_entries')];
  const before = state();
  for (const [name, body, field, message] of cases) {
    const res = await operator.post<ApiErrorBody>('/api/operator/token-grants', body);
    assert.deepEqual([res.status, res.body.error.code], [400, 'validation'], name);
    assert.match(res.body.error.fields?.[field] ?? '', message, `${name}: ${JSON.stringify(res.body.error.fields)}`);
  }
  const everything = await operator.post<ApiErrorBody>('/api/operator/token-grants', {});
  assert.deepEqual(Object.keys(everything.body.error.fields ?? {}).sort(), ['amount', 'idempotencyKey', 'reason', 'userId'], 'every problem is reported together');
  assert.deepEqual(state(), before);
  assert.deepEqual(getBalances(server.app, user.id), { available: 100, escrow: 0 });

  // Contrast: the smallest and a 200-character request are accepted, and a refused request left its key free.
  const ok = await operator.post<TokenGrantResponse>('/api/operator/token-grants', grantBody(user.id, { amount: 1, reason: '가'.repeat(200) }));
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.balances, { available: 101, escrow: 0 });
});

// ---------- R5: demo tokens only ----------

test('no top-up, refund or social-login route exists, and the wallet labels every kind of entry', async () => {
  const { client, user } = await signUp('충전없는지갑');
  for (const [path, body] of [
    [`/api/users/${user.id}/wallet/topups`, { tokens: 10, method: 'card', idempotencyKey: 'a' }],
    [`/api/users/${user.id}/wallet/refunds`, { amount: 1, idempotencyKey: 'b' }],
    [`/api/users/${user.id}/wallet`, { amount: 10 }],
    ['/api/auth/mock-login', { provider: 'kakao', userId: 'u01' }],
  ] as const) {
    const res = await client.post<ApiErrorBody>(path, body);
    assert.ok(res.status === 404 || res.status === 405, `${path}: ${res.status}`);
  }
  assert.deepEqual(getBalances(server.app, user.id), { available: 100, escrow: 0 });

  // An escrow and its return, a credit without a grant behind it and a mock refund of earlier days.
  hold(server.app, { userId: user.id, amount: 10, meetingId: 'm-label', idempotencyKey: 'label-hold' });
  release(server.app, { userId: user.id, amount: 10, meetingId: 'm-label', idempotencyKey: 'label-release' });
  topup(server.app, { userId: user.id, amount: 7, idempotencyKey: 'label-legacy-topup' });
  insertLegacyRefund(server.app, user.id, 3);
  const wallet = (await client.get<WalletResponse>(`/api/users/${user.id}/wallet`)).body.wallet;
  assert.deepEqual(wallet.history.map((h) => [h.label, h.type, h.amount, h.availableDelta, h.escrowDelta, h.meetingId]), [
    ['이전 모의 환불', 'refund', 3, -3, 0, null],
    ['이전 모의 충전', 'topup', 7, 7, 0, null],
    ['반환', 'release', 10, 10, -10, 'm-label'],
    ['예치', 'hold', 10, -10, 10, 'm-label'],
    ['가입 지급', 'topup', 100, 100, 0, null],
  ]);
  assert.deepEqual([wallet.available, wallet.escrow], [104, 0]);
  assert.deepEqual(wallet.legacyRefunds.map((r) => [r.amount, r.status]), [[3, 'requested']]);
  assert.deepEqual(Object.keys(wallet).sort(), ['available', 'escrow', 'escrowTokens', 'history', 'legacyRefunds', 'signupGrant'], 'no price, package or refundable amount');

  const stranger = server.client();
  await stranger.login('u03');
  assert.equal((await stranger.get(`/api/users/${user.id}/wallet`)).status, 403);
  assert.equal((await server.client().get(`/api/users/${user.id}/wallet`)).status, 401);
});

// ---------- R7: 데모 토큰 부족 → 관리자 재지급 → explicit resume ----------

const surfingConditions = (departure: string) => ({
  kind: 'conditional',
  category: 'surfing',
  period: { from: '2026-11-29', to: '2026-12-05' },
  timeBand: { start: '06:00', end: '12:00' },
  skill: 2,
  sizeMin: 2,
  sizeMax: 3,
  departure,
  maxTravelMinutes: 90,
  workType: 'day',
  fishingTrait: null,
  preferredPlaceId: null,
});

/** Writes a 조건 탐색형 서핑 request straight into the queue, as intake stores it. Returns its id. */
function insertRequest(app: AppContext, userId: string, status: 'waiting' | 'needs_charge', createdAt: string): number {
  const consent = { consentedAt: createdAt, escrowTokens: 10, terms: ['예치 10토큰'] };
  const row = app.db
    .prepare(
      `INSERT INTO match_requests (user_id, category, status, conditions, consent, created_at, updated_at, kind, source)
       VALUES (?, 'surfing', ?, ?, ?, ?, ?, 'conditional', 'form') RETURNING id`,
    )
    .get(userId, status, JSON.stringify(surfingConditions('busan-haeundae')), JSON.stringify(consent), createdAt, createdAt) as { id: number };
  return row.id;
}

/** A confirmed meeting from before the pivot with an active 노쇼 penalty of `userId`. */
function insertActivePenalty(app: AppContext, userId: string): void {
  app.db.exec(`
    INSERT INTO venues (id, name, category, district, lat, lng, cost_krw) VALUES ('v-old', '옛 풋살장', 'futsal', 'busan-nam', 35.13, 129.08, 5000);
    INSERT INTO meetings (id, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, created_at)
      VALUES ('m-old', 'futsal', 'settled', '${T0}', '${T0}', 'v-old', 6, '{}', '${T0}');
  `);
  app.db
    .prepare("INSERT INTO penalties (meeting_id, user_id, reason, points, status, created_at) VALUES ('m-old', ?, 'no_show', 0.5, 'active', ?)")
    .run(userId, T0);
}

test('a grant moves tokens only: the 노쇼 penalty, the waiting request and every other record stay as they were', () => {
  const app = createIsolatedContext();
  try {
    const owner = createUser(app, { nickname: '제한중인사람', birthYear: 1994, gender: 'male', region: 'busan', district: 'busan-nam' });
    insertActivePenalty(app, owner.id);
    const requestId = insertRequest(app, owner.id, 'needs_charge', '2026-11-27T03:00:00.000Z');
    const ledgerTables = new Set(['ledger_accounts', 'ledger_entries', 'idempotency_keys', 'token_grants']);
    const others = () => Object.fromEntries(Object.entries(snapshotData(app.db)).filter(([table]) => !ledgerTables.has(table)));
    const before = others();

    const result = grantTokensByOperator(app, 'u08', grantBody(owner.id));

    assert.deepEqual(result.balances, { available: 100, escrow: 0 });
    assert.deepEqual(others(), before, 'only the ledger and the grant record changed');
    assert.deepEqual(all(app.db, 'SELECT user_id, points, status, reversed_at FROM penalties'), [
      { user_id: owner.id, points: 0.5, status: 'active', reversed_at: null },
    ]);
    assert.deepEqual(all(app.db, 'SELECT status FROM match_requests WHERE id = ?', requestId), [{ status: 'needs_charge' }], 'the grant resumes nothing by itself');
    assert.equal(count(app.db, "SELECT COUNT(*) AS n FROM ledger_entries WHERE type <> 'topup'"), 0);
  } finally {
    app.db.close();
  }
});

test('a request short of demo tokens resumes only when its owner asks after a grant, keeping its place and holding nothing', async () => {
  const app = createIsolatedContext();
  try {
    const owner = createUser(app, { nickname: '토큰없는대기', birthYear: 1994, gender: 'female', region: 'busan', district: 'busan-haeundae' });
    const earlier = insertRequest(app, 'u06', 'waiting', '2026-11-27T01:00:00.000Z');
    const requestId = insertRequest(app, owner.id, 'needs_charge', '2026-11-27T02:00:00.000Z');
    const later = insertRequest(app, 'u07', 'waiting', '2026-11-27T03:00:00.000Z');
    const request = () => all(app.db, 'SELECT id, user_id, status, conditions, consent, created_at, meeting_id FROM match_requests WHERE id = ?', requestId)[0];
    const stored = request();
    const refusedForTokens = (e: unknown) =>
      e instanceof HttpError && e.status === 422 && e.code === 'insufficient_balance' && e.message.includes('데모 토큰 부족');

    // 0 tokens, then 9: both below the escrow of 10.
    assert.throws(() => resumeRequest(app, owner.id, requestId), refusedForTokens);
    grantTokensByOperator(app, 'u08', grantBody(owner.id, { amount: 9, idempotencyKey: 'resume-9' }));
    assert.deepEqual(getBalances(app, owner.id), { available: 9, escrow: 0 });
    assert.throws(() => resumeRequest(app, owner.id, requestId), refusedForTokens);
    assert.deepEqual(request(), stored, 'a refused resume changes nothing');

    // One more token reaches the escrow amount. The grant itself still resumes nothing.
    grantTokensByOperator(app, 'u08', grantBody(owner.id, { amount: 1, idempotencyKey: 'resume-1' }));
    assert.deepEqual(request(), stored);
    assert.throws(() => resumeRequest(app, 'u06', requestId), isHttp(403, 'forbidden'), 'only its owner resumes a request');

    resumeRequest(app, owner.id, requestId);

    assert.deepEqual(request(), { ...stored, status: 'waiting' }, 'same id, same registration time, same conditions and consent');
    assert.deepEqual(
      all(app.db, "SELECT id FROM match_requests WHERE status = 'waiting' ORDER BY id").map((r) => r.id),
      [earlier, requestId, later],
      'back at its original place in the queue',
    );
    // Whatever the matching run does next, the resume itself escrowed nothing.
    await app.jobs.idle();
    assert.deepEqual(getBalances(app, owner.id), { available: 10, escrow: 0 }, 'resuming holds nothing');
    assert.equal(count(app.db, "SELECT COUNT(*) AS n FROM ledger_entries WHERE type = 'hold'"), 0);

    // Asking again is refused: the request is no longer short of tokens, and still nothing is held.
    assert.throws(() => resumeRequest(app, owner.id, requestId), (e) => e instanceof HttpError && e.status === 409);
    await app.jobs.idle();
    assert.equal(count(app.db, "SELECT COUNT(*) AS n FROM ledger_entries WHERE type = 'hold'"), 0);
    assert.equal(verifyLedger(app).ok, true);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
});

// ---------- R6: places and demo accounts ----------

test('the fifteen places are split by 종목, 낚시 points keep 갯바위·선상, and 문수 is recorded as the baseball stadium', () => {
  const app = createIsolatedContext();
  try {
    const places = all(app.db, 'SELECT id, name, kind, category, district, trait FROM venues ORDER BY id');
    assert.deepEqual(places, [
      { id: 'pt-fishing-geoje-boat', name: '거제 지세포항 선상', kind: 'point', category: 'fishing', district: 'gyeongnam-geoje', trait: 'boat' },
      { id: 'pt-fishing-geoje-rock', name: '거제 해금강 갯바위', kind: 'point', category: 'fishing', district: 'gyeongnam-geoje', trait: 'rock' },
      { id: 'pt-fishing-gijang-boat', name: '기장 대변항 선상', kind: 'point', category: 'fishing', district: 'busan-gijang', trait: 'boat' },
      { id: 'pt-fishing-gijang-rock', name: '기장 죽성 갯바위', kind: 'point', category: 'fishing', district: 'busan-gijang', trait: 'rock' },
      { id: 'pt-scuba-busan', name: '부산 태종대 스쿠버 포인트', kind: 'point', category: 'scuba', district: 'busan-yeongdo', trait: null },
      { id: 'pt-scuba-geoje', name: '거제 구조라 스쿠버 포인트', kind: 'point', category: 'scuba', district: 'gyeongnam-geoje', trait: null },
      { id: 'pt-sup-gwangalli', name: '광안리해수욕장', kind: 'point', category: 'sup', district: 'busan-suyeong', trait: null },
      { id: 'pt-sup-jinha', name: '진하해수욕장', kind: 'point', category: 'sup', district: 'ulsan-ulju', trait: null },
      { id: 'pt-sup-songjeong', name: '송정해수욕장', kind: 'point', category: 'sup', district: 'busan-haeundae', trait: null },
      { id: 'pt-surfing-dadaepo', name: '다대포해수욕장', kind: 'point', category: 'surfing', district: 'busan-saha', trait: null },
      { id: 'pt-surfing-jinha', name: '진하해수욕장', kind: 'point', category: 'surfing', district: 'ulsan-ulju', trait: null },
      { id: 'pt-surfing-songjeong', name: '송정해수욕장', kind: 'point', category: 'surfing', district: 'busan-haeundae', trait: null },
      { id: 'st-baseball-changwon', name: '창원NC파크', kind: 'stadium', category: 'baseball', district: 'gyeongnam-changwon', trait: null },
      { id: 'st-baseball-munsu', name: '울산 문수야구장', kind: 'stadium', category: 'baseball', district: 'ulsan-nam', trait: null },
      { id: 'st-baseball-sajik', name: '사직야구장', kind: 'stadium', category: 'baseball', district: 'busan-dongnae', trait: null },
    ]);
    const details = all(app.db, 'SELECT id, lat, lng, meeting_point, source FROM venues');
    for (const place of details) {
      // Inside 부산·울산·경남, with a 집결지 and an honest statement of where the data comes from.
      assert.ok((place.lat as number) > 34.5 && (place.lat as number) < 35.8 && (place.lng as number) > 127.5 && (place.lng as number) < 129.6, String(place.id));
      assert.ok(String(place.meeting_point).length > 0, String(place.id));
      assert.match(String(place.source), /합성 데이터/, String(place.id));
    }
    const munsu = details.find((p) => p.id === 'st-baseball-munsu');
    assert.match(String(munsu?.source), /원문은 "문수\(울산 HD\)"였으나 울산 HD는 축구단/);
  } finally {
    app.db.close();
  }
});

test('the demo accounts carry the 교대근무자, 서핑 초보 and 광역 이동 cases, and every seeded user holds exactly the 가입 지급', () => {
  const app = createIsolatedContext();
  try {
    const travel = (from: string, to: string) =>
      (app.db.prepare('SELECT minutes FROM travel_times WHERE from_district = ? AND to_district = ?').get(from, to) as { minutes: number }).minutes;
    const saturdayMorning = [Date.parse('2026-12-05T06:00:00+09:00'), Date.parse('2026-12-05T12:00:00+09:00')] as const;

    // Three 서핑 초보 around 해운대·수영, free on the next Saturday morning (the demo day is Saturday 11/28).
    for (const id of ['u01', 'u06', 'u07']) {
      const user = getUser(app, id);
      const skill = user.interests.find((i) => i.category === 'surfing')?.skill ?? 0;
      assert.ok(skill === 1 || skill === 2, `${id} surfing skill ${skill}`);
      assert.ok(['busan-haeundae', 'busan-suyeong'].includes(user.district), id);
      assert.equal(overlapsWork(user.work, ...saturdayMorning), false, id);
      assert.ok(travel(user.departure, 'busan-haeundae') <= 90, id);
    }
    // The 교대근무자: a dated table whose Friday night shift ends on Saturday 07:00 and blocks that dawn.
    const shiftWorker = getUser(app, 'u02');
    assert.equal(shiftWorker.work.workType, 'shift');
    assert.deepEqual(shiftWorker.work.shifts.find((s) => s.date === '2026-12-04'), { date: '2026-12-04', start: '23:00', end: '07:00', label: '야간' });
    assert.equal(overlapsWork(shiftWorker.work, Date.parse('2026-12-05T06:00:00+09:00'), Date.parse('2026-12-05T07:00:00+09:00')), true);
    assert.equal(overlapsWork(shiftWorker.work, Date.parse('2026-12-05T07:00:00+09:00'), Date.parse('2026-12-05T10:00:00+09:00')), false);
    assert.deepEqual([shiftWorker.work.shifts[0]?.date, shiftWorker.work.shifts.at(-1)?.date], ['2026-11-27', '2026-12-12'], 'dated around the demo day');
    // The 광역 이동 persona: more than 90 sample minutes from every 활동 포인트.
    const far = getUser(app, 'u05');
    const pointDistricts = all(app.db, "SELECT DISTINCT district FROM venues WHERE kind = 'point'").map((r) => String(r.district));
    assert.equal(pointDistricts.length, 7);
    for (const district of pointDistricts) assert.ok(travel(far.departure, district) > 90, `${district}: ${travel(far.departure, district)}`);
    // Two 야구 직관 fans within reach of 사직.
    for (const id of ['u04', 'u08']) {
      const user = getUser(app, id);
      assert.ok(user.interests.some((i) => i.category === 'baseball'), id);
      assert.ok(travel(user.departure, 'busan-dongnae') <= 90, id);
    }

    const users = all(app.db, 'SELECT id, region FROM users');
    assert.equal(users.length, 64);
    assert.deepEqual([...new Set(users.map((u) => u.region))].sort(), ['busan', 'gyeongnam', 'ulsan']);
    assert.deepEqual(
      all(app.db, 'SELECT DISTINCT category FROM user_interests ORDER BY category').map((r) => r.category),
      ['baseball', 'fishing', 'scuba', 'sup', 'surfing'],
      'only the new categories are seeded',
    );
    assert.deepEqual(all(app.db, "SELECT kind, amount, COUNT(*) AS n, COUNT(DISTINCT user_id) AS users FROM token_grants GROUP BY kind, amount"), [
      { kind: 'signup', amount: 100, n: 64, users: 64 },
    ]);
    assert.deepEqual(all(app.db, 'SELECT kind, balance, COUNT(*) AS n FROM ledger_accounts GROUP BY kind, balance'), [{ kind: 'available', balance: 100, n: 64 }]);
    assert.equal(count(app.db, 'SELECT COUNT(*) AS n FROM match_requests'), 0, 'no pre-pivot waiting pool');
    assert.equal(count(app.db, "SELECT COUNT(*) AS n FROM venues WHERE kind = 'legacy'"), 0, 'no pre-pivot sample venue');
    assert.equal(count(app.db, 'SELECT COUNT(*) AS n FROM travel_times'), 39 * 39);
  } finally {
    app.db.close();
  }
});
