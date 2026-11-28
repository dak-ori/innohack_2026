// 야구 직관 (t06), first part: the synthetic game schedule, the 일정 고정형 conditions, the group key,
// the 우천 위험 label and the 좌석 규칙 guide text.
// Expected times follow from the schedule's documented roles for the frozen demo day
// 2026-11-28 (Asia/Seoul): 사직 1 the next day 18:30, 창원 the same day 18:30, 사직 2 two days later
// 17:00, 문수 four days later 18:30, each 180 minutes.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RAIN_RISK_HINT, SEAT_GUIDE } from '../src/shared/baseball.ts';
import { RAIN_RISK_LABELS } from '../src/shared/marine.ts';
import { DEMO_GAME_IDS, gameSchedule } from '../src/server/baseball-games.ts';
import { FIXED_DEMO_EPOCH, createAppContext, createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { LEGACY_SCHEMA_VERSION, migrate, openDatabase } from '../src/server/db.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { CURRENT_POLICY, type Policy } from '../src/server/policy.ts';
import {
  baseballRainRisk,
  ensureBaseballGames,
  getGame,
  listGames,
  sameGroupKey,
  validateFixedConditions,
} from '../src/server/services/baseball.ts';

const GAME_LABEL = '합성 데이터 — 목업 일정, 실제 경기·예매와 무관';
const RAIN_LABEL = '합성 강수확률 — 실제 예보와 무관';

const SAJIK_1 = 'game-sajik-1';
const SAJIK_2 = 'game-sajik-2';
const CHANGWON = 'game-changwon-1';
const MUNSU = 'game-munsu-1';

/**
 * The three 구장 rows. The product seed belongs to another task, so the test adds them when they
 * are missing (test fixtures with approximate coordinates) and never overwrites seeded ones.
 */
function insertStadiums(app: AppContext): void {
  const insert = app.db.prepare(
    `INSERT OR IGNORE INTO venues (id, name, category, district, lat, lng, cost_krw, kind, meeting_point, source)
     VALUES (?, ?, 'baseball', ?, ?, ?, 0, 'stadium', ?, '테스트 fixture')`,
  );
  insert.run('st-baseball-sajik', '사직야구장', 'busan-dongnae', 35.194, 129.0615, '사직야구장 정문');
  insert.run('st-baseball-munsu', '울산 문수야구장', 'ulsan-nam', 35.5321, 129.2655, '울산 문수야구장 정문');
  insert.run('st-baseball-changwon', '창원NC파크', 'gyeongnam-changwon', 35.2225, 128.5822, '창원NC파크 정문');
}

/** Rebuilds the schedule from the current demo day, whatever the context loaded at start. */
function rebuildSchedule(app: AppContext): string[] {
  insertStadiums(app);
  app.db.exec('DELETE FROM baseball_games');
  return ensureBaseballGames(app);
}

function baseballApp(options: { realNow?: () => number } = {}): AppContext {
  const app = createIsolatedContext(options);
  rebuildSchedule(app);
  return app;
}

const gameRows = (app: AppContext): unknown[] => app.db.prepare('SELECT * FROM baseball_games ORDER BY id').all();

const times = (app: AppContext, gameId: string): { startsAt: string; endsAt: string } => {
  const { startsAt, endsAt } = getGame(app, gameId);
  return { startsAt, endsAt };
};

/** Records an 우천취소 directly: the operator action that writes it belongs to a later step. */
function recordRainout(app: AppContext, gameId: string): void {
  app.db
    .prepare(
      `UPDATE baseball_games SET status = 'rainout', rainout_source = ?, rainout_operator_id = ?, rainout_at = ? WHERE id = ?`,
    )
    .run('구단 우천취소 발표 (목업 입력)', 'u01', app.clock.now().toISOString(), gameId);
}

/** The field errors of the validation error `fn` throws. */
function refusedFields(fn: () => unknown): Record<string, string> {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof HttpError, `expected an HttpError, got ${String(error)}`);
    assert.equal(error.status, 400);
    assert.equal(error.code, 'validation');
    assert.ok(error.fields, 'a validation error carries field messages');
    return error.fields;
  }
  assert.fail('expected the conditions to be refused');
}

const good = { gameId: SAJIK_1, zone: 'cheer', sizeMin: 2, sizeMax: 4 };

// ---------- R1: the schedule ----------

test('every game carries the synthetic flag and the visible label, and the three 구장 are covered', () => {
  const app = baseballApp();
  const games = listGames(app);
  assert.equal(games.length, 4);
  for (const game of games) {
    assert.equal(game.synthetic, true, game.id);
    assert.equal(game.syntheticLabel, GAME_LABEL, game.id);
    assert.equal(game.rain?.synthetic, true, game.id);
    assert.equal(game.rain?.sourceLabel, RAIN_LABEL, game.id);
    assert.equal(getGame(app, game.id).syntheticLabel, GAME_LABEL, game.id);
  }
  const stored = app.db.prepare('SELECT COUNT(*) AS n FROM baseball_games WHERE synthetic = 1').get() as { n: number };
  assert.equal(stored.n, 4, 'every stored row is marked synthetic');

  const byStadium = (stadiumId: string) => games.filter((g) => g.stadium.id === stadiumId).map((g) => g.id);
  assert.deepEqual(byStadium('st-baseball-sajik'), [SAJIK_1, SAJIK_2]);
  assert.deepEqual(byStadium('st-baseball-munsu'), [MUNSU]);
  assert.deepEqual(byStadium('st-baseball-changwon'), [CHANGWON]);
  app.db.close();
});

test('a game shows its 구장 name and coordinates from the places table, with the corrected 문수 team', () => {
  const app = baseballApp();
  for (const game of listGames(app)) {
    const place = app.db.prepare('SELECT id, name, lat, lng FROM venues WHERE id = ?').get(game.stadium.id);
    assert.deepEqual({ ...game.stadium }, { ...place }, game.id);
    assert.ok(game.stadium.name.length > 0 && Number.isFinite(game.stadium.lat) && Number.isFinite(game.stadium.lng));
    // 원문의 "문수(울산 HD)"는 축구단 표기다: no game may carry it as a team.
    assert.ok(!game.homeTeam.includes('울산 HD') && !game.awayTeam.includes('울산 HD'), game.id);
  }
  const munsu = getGame(app, MUNSU);
  assert.equal(munsu.stadium.id, 'st-baseball-munsu');
  assert.equal(munsu.homeTeam, '롯데 자이언츠');
  assert.equal(munsu.awayTeam, '삼성 라이온즈');
  assert.deepEqual(
    { home: getGame(app, SAJIK_1).homeTeam, away: getGame(app, SAJIK_1).awayTeam },
    { home: '롯데 자이언츠', away: 'LG 트윈스' },
  );
  assert.deepEqual(
    { home: getGame(app, CHANGWON).homeTeam, away: getGame(app, CHANGWON).awayTeam },
    { home: 'NC 다이노스', away: 'KIA 타이거즈' },
  );
  app.db.close();
});

test('the schedule is dated from the demo day: fixed day offsets, Seoul start times, 180 minutes', () => {
  const app = baseballApp(); // 2026-11-28 09:00 Asia/Seoul
  assert.deepEqual(times(app, SAJIK_1), { startsAt: '2026-11-29T09:30:00.000Z', endsAt: '2026-11-29T12:30:00.000Z' });
  assert.deepEqual(times(app, CHANGWON), { startsAt: '2026-11-29T09:30:00.000Z', endsAt: '2026-11-29T12:30:00.000Z' });
  assert.deepEqual(times(app, SAJIK_2), { startsAt: '2026-11-30T08:00:00.000Z', endsAt: '2026-11-30T11:00:00.000Z' });
  assert.deepEqual(times(app, MUNSU), { startsAt: '2026-12-02T09:30:00.000Z', endsAt: '2026-12-02T12:30:00.000Z' });
  app.db.close();

  // The demo day is the Seoul calendar day, not the UTC one: 23:59:59 and 00:00:00 Asia/Seoul differ.
  const lateEvening = baseballApp({ realNow: () => Date.parse('2026-11-28T14:59:59.000Z') });
  assert.equal(getGame(lateEvening, SAJIK_1).startsAt, '2026-11-29T09:30:00.000Z');
  lateEvening.db.close();
  const midnight = baseballApp({ realNow: () => Date.parse('2026-11-28T15:00:00.000Z') });
  assert.equal(getGame(midnight, SAJIK_1).startsAt, '2026-11-30T09:30:00.000Z');
  midnight.db.close();

  // A moved demo clock moves the schedule that is built afterwards.
  const moved = createIsolatedContext();
  moved.clock.set(new Date('2026-12-30T03:00:00.000Z')); // 2026-12-30 12:00 Asia/Seoul
  rebuildSchedule(moved);
  assert.equal(getGame(moved, SAJIK_1).startsAt, '2026-12-31T09:30:00.000Z');
  assert.equal(getGame(moved, MUNSU).startsAt, '2027-01-03T09:30:00.000Z');
  moved.db.close();
});

test('the schedule source is deterministic and the demo roles are the documented games', () => {
  assert.deepEqual(gameSchedule('2026-11-28'), gameSchedule('2026-11-28'));
  assert.deepEqual(
    gameSchedule('2026-11-28').map((g) => [g.id, g.stadiumId, g.date, g.startTime, g.durationMinutes, g.precipProbPct, g.synthetic]),
    [
      [SAJIK_1, 'st-baseball-sajik', '2026-11-29', '18:30', 180, 80, true],
      [CHANGWON, 'st-baseball-changwon', '2026-11-29', '18:30', 180, 30, true],
      [SAJIK_2, 'st-baseball-sajik', '2026-11-30', '17:00', 180, 20, true],
      [MUNSU, 'st-baseball-munsu', '2026-12-02', '18:30', 180, 55, true],
    ],
  );
  assert.deepEqual(DEMO_GAME_IDS, {
    rainout: SAJIK_1,
    sameStadiumOtherGame: SAJIK_2,
    sameDayOtherGame: CHANGWON,
    munsu: MUNSU,
  });
});

test('ensureBaseballGames adds only what is missing and never touches a game that exists', () => {
  const app = createIsolatedContext();
  assert.deepEqual(rebuildSchedule(app), [SAJIK_1, CHANGWON, SAJIK_2, MUNSU]);
  const first = gameRows(app);
  assert.deepEqual(ensureBaseballGames(app), []);
  assert.deepEqual(gameRows(app), first);

  // A later demo day does not re-date or duplicate the games, and a recorded 우천취소 stays.
  recordRainout(app, SAJIK_1);
  const withRainout = gameRows(app);
  app.clock.advance(24 * 60 * 60_000); // 2026-11-29 09:00 Asia/Seoul
  assert.deepEqual(ensureBaseballGames(app), []);
  assert.deepEqual(gameRows(app), withRainout);
  assert.equal(getGame(app, SAJIK_1).status, 'rainout');

  // Only the missing game comes back, dated from the demo day of that call (11-29 + 4 days).
  app.db.prepare('DELETE FROM baseball_games WHERE id = ?').run(MUNSU);
  assert.deepEqual(ensureBaseballGames(app), [MUNSU]);
  assert.equal(getGame(app, MUNSU).startsAt, '2026-12-03T09:30:00.000Z');
  assert.equal(getGame(app, SAJIK_2).startsAt, '2026-11-30T08:00:00.000Z');
  assert.equal(listGames(app).length, 4);
  app.db.close();
});

test('a restart on the same database a day later adds nothing and keeps the games as stored', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'baseball-games-'));
  const dbPath = join(dir, 'app.db');
  try {
    const first = createAppContext({ dbPath, realNow: () => FIXED_DEMO_EPOCH, demoMode: true });
    let stored: unknown[];
    try {
      assert.deepEqual(rebuildSchedule(first), [SAJIK_1, CHANGWON, SAJIK_2, MUNSU]);
      recordRainout(first, SAJIK_1);
      stored = gameRows(first);
    } finally {
      first.db.close();
    }

    const restarted = createAppContext({ dbPath, realNow: () => FIXED_DEMO_EPOCH + 24 * 60 * 60_000, demoMode: true });
    try {
      assert.deepEqual(ensureBaseballGames(restarted), []);
      assert.deepEqual(gameRows(restarted), stored);
      assert.equal(getGame(restarted, SAJIK_1).status, 'rainout');
      assert.equal(getGame(restarted, SAJIK_2).startsAt, '2026-11-30T08:00:00.000Z');
    } finally {
      restarted.db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('the games table is added to a database from before the pivot without touching its rows', () => {
  const db = openDatabase(':memory:', { migrateTo: LEGACY_SCHEMA_VERSION });
  db.prepare(
    `INSERT INTO users (id, nickname, birth_year, gender, region, district, created_at)
     VALUES ('old-1', '기존회원', 1990, 'female', 'busan', 'busan-dongnae', '2026-11-01T00:00:00.000Z')`,
  ).run();
  db.prepare("INSERT INTO venues (id, name, category, district, lat, lng, cost_krw) VALUES ('old-venue', '샘플 시설', 'futsal', 'busan-dongnae', 35.2, 129.08, 5000)").run();
  const selectUsers = 'SELECT id, nickname, birth_year, gender, region, district, featured, intro, created_at FROM users';
  const selectVenues = 'SELECT id, name, category, district, lat, lng, cost_krw FROM venues';
  const users = db.prepare(selectUsers).all();
  const venues = db.prepare(selectVenues).all();
  assert.equal(users.length, 1);
  assert.equal(venues.length, 1);

  migrate(db);
  assert.deepEqual(db.prepare(selectUsers).all(), users);
  assert.deepEqual(db.prepare(selectVenues).all(), venues);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM baseball_games').get()?.n, 0);
  db.close();
});

test('a schedule whose 구장 is not a stadium of the places table fails as a whole instead of guessing', () => {
  const app = createIsolatedContext();
  insertStadiums(app);
  app.db.exec('DELETE FROM baseball_games');
  app.db.prepare("UPDATE venues SET kind = 'point' WHERE id = 'st-baseball-munsu'").run();
  assert.throws(() => ensureBaseballGames(app), /st-baseball-munsu/);
  assert.deepEqual(gameRows(app), [], 'no game of the failed run is kept');
  app.db.close();
});

test('games are listed upcoming first, then the started ones from the latest', () => {
  const app = baseballApp();
  assert.deepEqual(
    listGames(app).map((g) => [g.id, g.selectable]),
    [
      [CHANGWON, true],
      [SAJIK_1, true],
      [SAJIK_2, true],
      [MUNSU, true],
    ],
  );
  app.clock.set(new Date('2026-11-30T08:00:00.000Z')); // 사직 2 starts now; the first two started the day before
  assert.deepEqual(
    listGames(app).map((g) => [g.id, g.selectable]),
    [
      [MUNSU, true],
      [SAJIK_2, false],
      [SAJIK_1, false],
      [CHANGWON, false],
    ],
  );
  app.db.close();
});

test('an unknown game is a 404 with a Korean message', () => {
  const app = baseballApp();
  assert.throws(
    () => getGame(app, 'game-nowhere'),
    (error: unknown) => error instanceof HttpError && error.status === 404 && error.message === '경기를 찾을 수 없습니다.',
  );
  app.db.close();
});

test('a game from a real schedule source would carry no synthetic label', () => {
  const app = baseballApp();
  app.db
    .prepare(
      `INSERT INTO baseball_games (id, home_team, away_team, stadium_id, starts_at, ends_at, synthetic, precip_prob_pct)
       VALUES ('real-1', 'NC 다이노스', '롯데 자이언츠', 'st-baseball-changwon', '2026-12-05T09:30:00.000Z', '2026-12-05T12:30:00.000Z', 0, ?)`,
    )
    .run(45);
  const game = getGame(app, 'real-1');
  assert.equal(game.synthetic, false);
  assert.equal(game.syntheticLabel, null);
  assert.deepEqual(game.rain, { precipProbPct: 45, risk: 'medium', synthetic: false, sourceLabel: '일정 제공처 강수확률' });
  app.db.prepare("UPDATE baseball_games SET precip_prob_pct = NULL WHERE id = 'real-1'").run();
  assert.equal(getGame(app, 'real-1').rain, null);
  app.db.close();
});

// ---------- R1·R2: the 일정 고정형 conditions ----------

test('a request for a scheduled game, a 구역 and a size in range is accepted as stored conditions', () => {
  const app = baseballApp();
  assert.deepEqual(validateFixedConditions(app, good), {
    kind: 'fixed',
    category: 'baseball',
    gameId: SAJIK_1,
    zone: 'cheer',
    sizeMin: 2,
    sizeMax: 4,
  });
  for (const zone of ['infield', 'outfield', 'cheer']) {
    assert.equal(validateFixedConditions(app, { ...good, zone }).zone, zone);
  }
  // Whatever else the input claims, the result is a 야구 fixed request for that game.
  assert.deepEqual(
    validateFixedConditions(app, { ...good, kind: 'conditional', category: 'surfing', preferredPlaceId: 'pt-surfing-songjeong' }),
    { kind: 'fixed', category: 'baseball', gameId: SAJIK_1, zone: 'cheer', sizeMin: 2, sizeMax: 4 },
  );
  app.db.close();
});

test('the size defaults to 2 and accepts the whole range 2–6', () => {
  const app = baseballApp();
  const size = (input: Record<string, unknown>) => {
    const { sizeMin, sizeMax } = validateFixedConditions(app, { gameId: SAJIK_1, zone: 'infield', ...input });
    return [sizeMin, sizeMax];
  };
  assert.deepEqual(size({}), [2, 2]);
  assert.deepEqual(size({ sizeMin: null, sizeMax: null }), [2, 2]);
  assert.deepEqual(size({ sizeMin: 2, sizeMax: 6 }), [2, 6]);
  assert.deepEqual(size({ sizeMin: 6, sizeMax: 6 }), [6, 6]);
  // One bound given: the default fills the other without contradicting it.
  assert.deepEqual(size({ sizeMin: 3 }), [3, 3]);
  assert.deepEqual(size({ sizeMax: 5 }), [2, 5]);
  app.db.close();
});

test('sizes outside 2–6, fractions, text and 최소 > 최대 are refused under the key "size"', () => {
  const app = baseballApp();
  const range = { size: '인원은 2명에서 6명 사이의 정수로 입력해 주세요.' };
  for (const input of [
    { sizeMin: 1, sizeMax: 4 },
    { sizeMin: 2, sizeMax: 7 },
    { sizeMin: 0 },
    { sizeMax: 7 },
    { sizeMin: 2.5, sizeMax: 4 },
    { sizeMin: '3', sizeMax: 4 },
    { sizeMin: 2, sizeMax: Number.NaN },
  ]) {
    assert.deepEqual(refusedFields(() => validateFixedConditions(app, { ...good, ...input })), range, JSON.stringify(input));
  }
  assert.deepEqual(refusedFields(() => validateFixedConditions(app, { ...good, sizeMin: 5, sizeMax: 3 })), {
    size: '최소 인원이 최대 인원보다 클 수 없습니다.',
  });
  app.db.close();
});

test('the size range is read from the policy in force', () => {
  const app = baseballApp();
  const size = app.policy.matching.size;
  app.policy = { ...app.policy, matching: { ...app.policy.matching, size: { ...size, max: 4, baseballDefault: 3 } } } as unknown as Policy;
  assert.deepEqual(refusedFields(() => validateFixedConditions(app, { ...good, sizeMax: 5 })), {
    size: '인원은 2명에서 4명 사이의 정수로 입력해 주세요.',
  });
  const { sizeMin, sizeMax } = validateFixedConditions(app, { gameId: SAJIK_1, zone: 'cheer' });
  assert.deepEqual([sizeMin, sizeMax], [3, 3]);
  app.db.close();
});

test('an unknown or missing game and an unknown 구역 are refused with their own keys', () => {
  const app = baseballApp();
  assert.deepEqual(refusedFields(() => validateFixedConditions(app, { ...good, gameId: 'game-nowhere' })), {
    gameId: '선택한 경기를 찾을 수 없습니다.',
  });
  for (const gameId of [undefined, '', 7]) {
    assert.deepEqual(refusedFields(() => validateFixedConditions(app, { ...good, gameId })), {
      gameId: '경기를 선택해 주세요.',
    });
  }
  for (const zone of ['vip', '내야', undefined, 1]) {
    assert.deepEqual(refusedFields(() => validateFixedConditions(app, { ...good, zone })), {
      zone: '응원 구역은 내야·외야·응원석 중에서 선택해 주세요.',
    });
  }
  // Every problem is reported at once, and input that is not an object at all is refused too.
  assert.deepEqual(Object.keys(refusedFields(() => validateFixedConditions(app, { gameId: 'x', zone: 'y', sizeMin: 0 }))).sort(), [
    'gameId',
    'size',
    'zone',
  ]);
  assert.deepEqual(Object.keys(refusedFields(() => validateFixedConditions(app, null))).sort(), ['gameId', 'zone']);
  app.db.close();
});

test('a game can be requested until the instant it starts by the demo clock, and not from then on', () => {
  const app = baseballApp();
  app.clock.set(new Date('2026-11-29T09:29:59.999Z')); // 1 ms before 사직 1 starts
  assert.equal(validateFixedConditions(app, good).gameId, SAJIK_1);
  assert.equal(getGame(app, SAJIK_1).selectable, true);

  app.clock.set(new Date('2026-11-29T09:30:00.000Z')); // the start itself
  assert.deepEqual(refusedFields(() => validateFixedConditions(app, good)), {
    gameId: '이미 시작한 경기입니다. 다른 경기를 선택해 주세요.',
  });
  assert.equal(getGame(app, SAJIK_1).selectable, false);
  assert.equal(getGame(app, SAJIK_1).status, 'scheduled', 'a started game is not a cancelled game');
  // The next day's game at the same 구장 is still open.
  assert.equal(validateFixedConditions(app, { ...good, gameId: SAJIK_2 }).gameId, SAJIK_2);
  app.db.close();
});

test('a rained-out game is refused while every other game stays requestable', () => {
  const app = baseballApp();
  recordRainout(app, SAJIK_1);
  assert.deepEqual(refusedFields(() => validateFixedConditions(app, good)), {
    gameId: '우천취소된 경기입니다. 다른 경기를 선택해 주세요.',
  });
  const cancelled = getGame(app, SAJIK_1);
  assert.equal(cancelled.status, 'rainout');
  assert.equal(cancelled.selectable, false);
  assert.deepEqual(cancelled.rainout, { source: '구단 우천취소 발표 (목업 입력)', at: '2026-11-28T00:00:00.000Z' });

  for (const gameId of [SAJIK_2, CHANGWON, MUNSU]) {
    const other = getGame(app, gameId);
    assert.equal(other.status, 'scheduled', gameId);
    assert.equal(other.rainout, null, gameId);
    assert.equal(validateFixedConditions(app, { ...good, gameId }).gameId, gameId);
  }
  app.db.close();
});

test('an 우천취소 cannot be stored without its source, its operator and its time', () => {
  const app = baseballApp();
  const set = (columns: string) => () => app.db.exec(`UPDATE baseball_games SET ${columns} WHERE id = '${SAJIK_1}'`);
  assert.throws(set("status = 'rainout'"), /CHECK constraint failed/);
  assert.throws(set("status = 'rainout', rainout_source = '발표', rainout_at = '2026-11-28T00:00:00.000Z'"), /CHECK constraint failed/);
  assert.throws(set("status = 'rainout', rainout_source = '발표', rainout_operator_id = 'u01'"), /CHECK constraint failed/);
  assert.throws(set("rainout_source = '발표'"), /CHECK constraint failed/);
  assert.throws(set("status = 'cancelled'"), /CHECK constraint failed/);
  assert.equal(getGame(app, SAJIK_1).status, 'scheduled');
  app.db.close();
});

// ---------- R2: same game, same 구역 ----------

test('group keys are equal only for the same game and the same 구역', () => {
  const app = baseballApp();
  const key = (gameId: string, zone: string, sizeMin = 2, sizeMax = 2) =>
    sameGroupKey(validateFixedConditions(app, { gameId, zone, sizeMin, sizeMax }));

  assert.equal(key(SAJIK_1, 'cheer'), key(SAJIK_1, 'cheer'));
  assert.equal(key(SAJIK_1, 'cheer', 2, 2), key(SAJIK_1, 'cheer', 3, 6), 'the size is not part of the key');

  assert.notEqual(key(SAJIK_1, 'cheer'), key(SAJIK_1, 'infield'), 'same game, other 구역');
  assert.notEqual(key(SAJIK_1, 'infield'), key(SAJIK_1, 'outfield'), 'same game, other 구역');
  assert.notEqual(key(SAJIK_1, 'cheer'), key(CHANGWON, 'cheer'), 'another game on the same day');
  assert.notEqual(key(SAJIK_1, 'cheer'), key(SAJIK_2, 'cheer'), 'another game at the same 구장');

  const all = [SAJIK_1, SAJIK_2, CHANGWON, MUNSU].flatMap((gameId) =>
    ['infield', 'outfield', 'cheer'].map((zone) => key(gameId, zone)),
  );
  assert.equal(new Set(all).size, 12, 'four games × three 구역 never collide');
  // The key cannot be forged by an id that contains the other part.
  assert.notEqual(sameGroupKey({ gameId: 'a","cheer', zone: 'infield' }), sameGroupKey({ gameId: 'a', zone: 'cheer' }));
  app.db.close();
});

// ---------- R2·R3: 우천 위험 ----------

test('우천 위험: below 40 낮음, 40 to below 70 보통, 70 and above 높음', () => {
  const label = (percent: number) => RAIN_RISK_LABELS[baseballRainRisk(CURRENT_POLICY, percent)];
  assert.equal(label(0), '낮음');
  assert.equal(label(39), '낮음');
  assert.equal(label(39.9), '낮음');
  assert.equal(label(40), '보통');
  assert.equal(label(69), '보통');
  assert.equal(label(69.9), '보통');
  assert.equal(label(70), '높음');
  assert.equal(label(100), '높음');
  assert.deepEqual(
    [39, 40, 69, 70].map((percent) => baseballRainRisk(CURRENT_POLICY, percent)),
    ['low', 'medium', 'medium', 'high'],
  );
  for (const invalid of [-1, 101, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => baseballRainRisk(CURRENT_POLICY, invalid), RangeError, String(invalid));
  }
});

test('the 우천 위험 thresholds are read from the policy', () => {
  const earlier = { weather: { baseballRainRisk: { medium: 30, high: 60 } } };
  assert.equal(baseballRainRisk(earlier, 29), 'low');
  assert.equal(baseballRainRisk(earlier, 30), 'medium');
  assert.equal(baseballRainRisk(earlier, 59), 'medium');
  assert.equal(baseballRainRisk(earlier, 60), 'high');

  const app = baseballApp();
  assert.equal(getGame(app, SAJIK_2).rain?.risk, 'low'); // 20%
  app.policy = {
    ...app.policy,
    weather: { ...app.policy.weather, baseballRainRisk: { medium: 20, high: 50 } },
  } as unknown as Policy;
  assert.equal(getGame(app, SAJIK_2).rain?.risk, 'medium');
  assert.equal(getGame(app, MUNSU).rain?.risk, 'high'); // 55%
  app.db.close();
});

test('each game shows its 강수확률 as a risk, and a 높음 risk cancels nothing', () => {
  const app = baseballApp();
  const rain = (gameId: string) => {
    const view = getGame(app, gameId).rain;
    return view && [view.precipProbPct, view.risk];
  };
  assert.deepEqual(rain(SAJIK_1), [80, 'high']);
  assert.deepEqual(rain(CHANGWON), [30, 'low']);
  assert.deepEqual(rain(SAJIK_2), [20, 'low']);
  assert.deepEqual(rain(MUNSU), [55, 'medium']);
  assert.equal(RAIN_RISK_HINT, '강수확률만으로 경기가 취소되지 않습니다');

  // The designated rainout game is 높음 from the start and still an ordinary scheduled game.
  const before = gameRows(app);
  const risky = getGame(app, SAJIK_1);
  assert.equal(risky.status, 'scheduled');
  assert.equal(risky.selectable, true);
  assert.equal(risky.rainout, null);
  assert.equal(validateFixedConditions(app, good).gameId, SAJIK_1);
  // Reading the schedule and the risk, and time passing up to and past the game, change no status.
  listGames(app);
  app.clock.set(new Date('2026-11-29T13:00:00.000Z')); // after 사직 1 ended
  listGames(app);
  assert.deepEqual(gameRows(app), before);
  assert.equal(getGame(app, SAJIK_1).status, 'scheduled');
  app.db.close();
});

// ---------- R4: 좌석 규칙 안내 ----------

test('the seat guide explains 대표 1인 연석 예매 and 토큰 분담 as steps', () => {
  assert.equal(SEAT_GUIDE.steps.length, 3);
  const [pick, book, share] = SEAT_GUIDE.steps;
  assert.match(pick.title + pick.body, /대표 1인/);
  assert.match(pick.body, /대표 한 명/);
  assert.match(book.title + book.body, /대표가 .*연석/);
  assert.match(book.body, /직접 예매/);
  assert.match(share.title, /나머지 인원은 토큰으로 분담/);
  assert.match(share.body, /좌석 비용을 토큰으로 분담/);
});

test('the seat guide says what the app does not do and marks nothing as completed', () => {
  const limits = SEAT_GUIDE.limits.join('\n');
  assert.match(limits, /티켓을 예매하지 않습니다/);
  assert.match(limits, /좌석을 확보하거나 연석을 보장하지 않습니다/);
  assert.match(limits, /티켓 대금이나 좌석 비용 분담금을 이체하지 않습니다/);
  assert.match(limits, /완료로 표시되지 않습니다/);
  assert.match(SEAT_GUIDE.intro, /앱이 대신 처리하는 단계는 없습니다/);

  // No wording anywhere in the guide claims a booking, a seat or a payment has been made.
  const everything = JSON.stringify(SEAT_GUIDE);
  for (const claim of ['예매 완료', '예매되었습니다', '예매했습니다', '확보되었습니다', '확보 완료', '이체 완료', '이체되었습니다', '분담 완료', '결제 완료']) {
    assert.ok(!everything.includes(claim), claim);
  }
});

test('the seat guide keeps the 예치 보증금 apart from the 좌석 비용', () => {
  const { deposit, seat } = SEAT_GUIDE.costs;
  assert.equal(deposit.label, '예치 보증금');
  assert.equal(seat.label, '좌석 비용');
  assert.match(deposit.body, /출석이 확인되면 전액 반환/);
  assert.match(deposit.body, /좌석 비용으로 쓰이지 않습니다/);
  assert.match(seat.body, /예치 보증금에 포함되지 않으며/);
  assert.match(SEAT_GUIDE.costsTitle, /별개/);
});
