import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DISTRICTS, REGIONS, SELECTABLE_CATEGORIES } from '../src/shared/domain.ts';
import { createIsolatedContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { createSession, findSession } from '../src/server/services/auth.ts';
import { ensureReferenceData, resetDemo } from '../src/server/services/demo.ts';
import { getBalances } from '../src/server/services/ledger.ts';
import { getUser, listUsers, updateProfile } from '../src/server/services/users.ts';
import { SEED_USERS } from '../src/server/seed.ts';
import { SEED_PLACES } from '../src/server/seed-places.ts';

test('the seed is deterministic: two loads yield identical data', () => {
  const a = createIsolatedContext();
  const b = createIsolatedContext();
  assert.deepEqual(snapshotData(a.db), snapshotData(b.db));
  resetDemo(a);
  resetDemo(a);
  assert.deepEqual(snapshotData(a.db), snapshotData(b.db));
  a.db.close();
  b.db.close();
});

test('the seed covers the new categories, regions, districts, demographics, skill levels and work types', () => {
  const app = createIsolatedContext();
  const users = listUsers(app);
  const profiles = users.map((u) => getUser(app, u.id));
  assert.ok(users.length >= 60, `users=${users.length}`);
  assert.deepEqual(
    new Set(users.flatMap((u) => u.interests.map((i) => i.category))),
    new Set(SELECTABLE_CATEGORIES.map((c) => c.id)),
    'the selectable categories and nothing from before the pivot',
  );
  assert.deepEqual(new Set(users.map((u) => u.region)), new Set(REGIONS.map((r) => r.id)));
  assert.ok(new Set(users.map((u) => u.district)).size >= 12);
  assert.equal(users.filter((u) => u.featured).length, 8);
  assert.deepEqual(new Set(profiles.map((u) => u.gender)), new Set(['female', 'male']));
  assert.ok(new Set(profiles.map((u) => u.birthYear)).size >= 15, 'birth years should vary');
  assert.deepEqual(new Set(users.flatMap((u) => u.interests.map((i) => i.skill))), new Set([1, 2, 3, 4]));
  assert.equal(new Set(users.map((u) => u.nickname)).size, users.length, 'nicknames are unique');
  assert.deepEqual(new Set(profiles.map((u) => u.work.workType)), new Set(['day', 'shift']));
  assert.ok(profiles.some((u) => u.work.workType === 'day' && u.work.dayWork === null), 'some users entered no work time');
  for (const user of profiles) {
    const district = DISTRICTS.find((d) => d.id === user.district);
    assert.equal(district?.region, user.region, `${user.id} district belongs to its region`);
    assert.ok(user.interests.length >= 1);
    assert.deepEqual(getBalances(app, user.id), { available: 100, escrow: 0 }, `${user.id} holds the 가입 지급`);
    if (user.work.workType === 'shift') assert.ok(user.work.shifts.length >= 10, `${user.id} has a dated shift table`);
  }
  for (const persona of users.filter((u) => u.featured)) assert.ok(persona.intro.length > 0);
  assert.equal(users.length, SEED_USERS.length);
  app.db.close();
});

test('reset restores exactly the seed state, keeps live sessions and returns to real time', () => {
  const app = createIsolatedContext();
  const seed = snapshotData(app.db);
  const session = createSession(app, 'u02');

  updateProfile(app, 'u02', {
    nickname: '바뀐닉네임', birthYear: 1990, gender: 'male', region: 'busan', district: 'busan-jung', departure: 'busan-jung',
    interests: [], work: { workType: 'day', dayWork: null, shifts: [] },
  });
  app.db.prepare("DELETE FROM user_interests WHERE user_id = 'u03'").run();
  app.db.prepare("DELETE FROM venues WHERE id = 'pt-surfing-songjeong'").run();
  app.clock.advance(86_400_000);
  assert.notDeepEqual(snapshotData(app.db), seed);

  resetDemo(app);
  assert.deepEqual(snapshotData(app.db), seed);
  assert.equal(app.clock.offsetMs(), 0);
  assert.equal(findSession(app, session.id)?.userId, 'u02');
  app.db.close();
});

test('the shift tables of the seed follow the demo day the reset restores', () => {
  // The same seed on another demo day (Wednesday 2026-12-02 09:00 KST).
  const app = createIsolatedContext({ realNow: () => Date.parse('2026-12-02T00:00:00.000Z') });
  const { shifts } = getUser(app, 'u02').work;
  assert.deepEqual([shifts[0]?.date, shifts.at(-1)?.date], ['2026-12-01', '2026-12-16']);
  assert.deepEqual(shifts.find((s) => s.date === '2026-12-04'), { date: '2026-12-04', start: '23:00', end: '07:00', label: '야간' });
  assert.equal(shifts.some((s) => s.date === '2026-12-06'), false, 'Sunday is a day off');
  app.db.close();
});

test('reference places are restored at start-up without touching anything else', () => {
  const app = createIsolatedContext();
  const seed = snapshotData(app.db);
  assert.equal(SEED_PLACES.length, 15);

  app.db.prepare("DELETE FROM venues WHERE id IN ('pt-sup-gwangalli', 'st-baseball-munsu')").run();
  app.db.prepare("UPDATE venues SET name = '옛 이름', lat = 0, source = NULL WHERE id = 'st-baseball-sajik'").run();
  app.db
    .prepare("INSERT INTO venues (id, name, category, district, lat, lng, cost_krw) VALUES ('v-old', '옛 풋살장', 'futsal', 'busan-nam', 35.13, 129.08, 5000)")
    .run();
  ensureReferenceData(app);

  const { venues, ...rest } = snapshotData(app.db);
  const { venues: seedVenues, ...seedRest } = seed;
  assert.deepEqual(rest, seedRest, 'users, balances and every other table are untouched');
  const byId = (rows: unknown[] | undefined) => [...(rows ?? [])].sort((a, b) => String((a as { id: string }).id).localeCompare((b as { id: string }).id));
  assert.deepEqual(
    byId(venues).filter((v) => (v as { id: string }).id !== 'v-old'),
    byId(seedVenues),
    'the fifteen places are back with their reference values',
  );
  assert.equal((venues ?? []).filter((v) => (v as { id: string }).id === 'v-old').length, 1, 'a sample venue of earlier records stays');
  app.db.close();
});

test('reset removes sessions of users that are not in the seed', () => {
  const app = createIsolatedContext();
  app.db
    .prepare("INSERT INTO users (id, nickname, birth_year, gender, region, district, created_at) VALUES ('x1', '임시', 1990, 'male', 'busan', 'busan-jung', '2026-11-01')")
    .run();
  const session = createSession(app, 'x1');
  resetDemo(app);
  assert.equal(findSession(app, session.id), null);
  assert.equal((app.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n, 0);
  app.db.close();
});
