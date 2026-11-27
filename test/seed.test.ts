import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATEGORIES, DISTRICTS, REGIONS } from '../src/shared/domain.ts';
import { createIsolatedContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { createSession, findSession } from '../src/server/services/auth.ts';
import { resetDemo } from '../src/server/services/demo.ts';
import { listUsers, updateProfile } from '../src/server/services/users.ts';
import { SEED_USERS } from '../src/server/seed.ts';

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

test('the seed covers categories, regions, districts, demographics and skill levels', () => {
  const app = createIsolatedContext();
  const users = listUsers(app);
  assert.ok(users.length >= 60, `users=${users.length}`);
  assert.deepEqual(
    new Set(users.flatMap((u) => u.interests.map((i) => i.category))),
    new Set(CATEGORIES.map((c) => c.id)),
  );
  assert.deepEqual(new Set(users.map((u) => u.region)), new Set(REGIONS.map((r) => r.id)));
  assert.ok(new Set(users.map((u) => u.district)).size >= 12);
  assert.ok(users.filter((u) => u.featured).length >= 8);
  assert.deepEqual(new Set(users.map((u) => u.gender)), new Set(['female', 'male']));
  assert.ok(new Set(users.map((u) => u.birthYear)).size >= 15, 'birth years should vary');
  assert.deepEqual(new Set(users.flatMap((u) => u.interests.map((i) => i.skill))), new Set([1, 2, 3, 4]));
  assert.equal(new Set(users.map((u) => u.nickname)).size, users.length, 'nicknames are unique');
  for (const user of users) {
    const district = DISTRICTS.find((d) => d.id === user.district);
    assert.equal(district?.region, user.region, `${user.id} district belongs to its region`);
    assert.ok(user.interests.length >= 1);
  }
  for (const persona of users.filter((u) => u.featured)) assert.ok(persona.intro.length > 0);
  assert.equal(users.length, SEED_USERS.length);
  app.db.close();
});

test('reset restores exactly the seed state, keeps live sessions and returns to real time', () => {
  const app = createIsolatedContext();
  const seed = snapshotData(app.db);
  const session = createSession(app, 'u02', 'naver');

  updateProfile(app, 'u02', { nickname: '바뀐닉네임', birthYear: 1990, gender: 'male', region: 'busan', district: 'busan-jung' });
  app.db.prepare("DELETE FROM user_interests WHERE user_id = 'u03'").run();
  app.clock.advance(86_400_000);
  assert.notDeepEqual(snapshotData(app.db), seed);

  resetDemo(app);
  assert.deepEqual(snapshotData(app.db), seed);
  assert.equal(app.clock.offsetMs(), 0);
  assert.equal(findSession(app, session.id)?.userId, 'u02');
  app.db.close();
});

test('reset removes sessions of users that are not in the seed', () => {
  const app = createIsolatedContext();
  app.db
    .prepare("INSERT INTO users (id, nickname, birth_year, gender, region, district, created_at) VALUES ('x1', '임시', 1990, 'male', 'busan', 'busan-jung', '2026-11-01')")
    .run();
  const session = createSession(app, 'x1', null);
  resetDemo(app);
  assert.equal(findSession(app, session.id), null);
  assert.equal((app.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n, 0);
  app.db.close();
});
