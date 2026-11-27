// The pure matching engine: hard conditions (property test), score, choice, venue, time and teams.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CategoryId, DistrictId } from '../src/shared/domain.ts';
import { POLICY } from '../src/server/policy.ts';
import { SEED_VENUES, sampleTravelMinutes } from '../src/server/seed-places.ts';
import {
  diagnose,
  findBestGroup,
  hardViolations,
  runEngine,
  scoreGroup,
  splitTeams,
  type Candidate,
  type EngineContext,
  type GroupPlan,
  type Venue,
} from '../src/server/services/match-engine.ts';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-28T00:00:00Z');
const DAY1 = Date.parse('2026-12-01T01:00:00Z'); // 10:00 Asia/Seoul

function context(venues: readonly Venue[] = SEED_VENUES): EngineContext {
  const m = POLICY.matching;
  return {
    now: NOW,
    venues,
    travel: sampleTravelMinutes,
    meetingMinutes: m.meetingMinutes,
    weights: m.weights,
    candidateLimit: m.candidateLimit,
    travelScoreMinutes: m.travelScoreMinutes,
    ageScoreYears: m.ageScoreYears,
    limits: { sizeMin: m.limits.sizeMin, sizeMax: m.limits.sizeMax, travelMax: m.limits.travelMax },
  };
}

function cand(requestId: number, over: Partial<Candidate> = {}): Candidate {
  return {
    requestId,
    userId: `user${requestId}`,
    nickname: `사용자${requestId}`,
    category: 'futsal',
    offline: true,
    windows: [{ start: DAY1, end: DAY1 + 4 * HOUR }],
    age: 30,
    gender: 'female',
    skill: 2,
    manner: 3,
    ageMin: 20,
    ageMax: 49,
    ageRequired: false,
    genderMix: 'any',
    genderRequired: false,
    skillRequired: false,
    sizeMin: 4,
    sizeMax: 4,
    departure: 'busan-haeundae',
    maxTravelMinutes: 60,
    maxExtraCostKrw: 10_000,
    ...over,
  };
}

const online = (requestId: number, over: Partial<Candidate> = {}) =>
  cand(requestId, { category: 'online-study', offline: false, departure: null, maxTravelMinutes: null, maxExtraCostKrw: null, ...over });

/** Runs the engine with every escrow succeeding and returns the groups in formation order. */
function plan(pool: readonly Candidate[], ctx = context()): GroupPlan[] {
  const groups: GroupPlan[] = [];
  runEngine(pool, ctx, (p) => {
    groups.push(p);
    return { ok: true };
  });
  return groups;
}

const ids = (p: GroupPlan) => p.members.map((m) => m.requestId);

function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const POOL_DISTRICTS: DistrictId[] = ['busan-haeundae', 'busan-suyeong', 'busan-nam', 'busan-saha', 'busan-busanjin', 'ulsan-nam', 'gyeongnam-changwon'];
const POOL_CATEGORIES: CategoryId[] = ['futsal', 'futsal', 'boardgame', 'online-study'];

function randomPool(seed: number, size: number): Candidate[] {
  const random = prng(seed);
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T,>(list: readonly T[]): T => list[int(0, list.length - 1)] as T;
  return Array.from({ length: size }, (_, i) => {
    const category = pick(POOL_CATEGORIES);
    const isOnline = category === 'online-study';
    const windows = Array.from({ length: int(1, 2) }, () => {
      const start = DAY1 + int(0, 1) * 24 * HOUR + int(0, 4) * HOUR;
      return { start, end: start + int(2, 5) * HOUR };
    }).sort((a, b) => a.start - b.start);
    const merged: { start: number; end: number }[] = [];
    for (const w of windows) {
      const last = merged.at(-1);
      if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
      else merged.push(w);
    }
    const sizeMin = int(2, 4);
    const ageMin = int(18, 40);
    return cand(i + 1, {
      userId: `user${int(1, Math.ceil(size * 0.8))}`, // some users hold several requests
      category,
      offline: !isOnline,
      windows: merged,
      age: int(18, 60),
      gender: random() < 0.5 ? 'female' : 'male',
      skill: int(1, 4),
      manner: 1 + random() * 4,
      ageMin,
      ageMax: ageMin + int(5, 25),
      ageRequired: random() < 0.25,
      genderMix: pick(['any', 'same', 'mixed'] as const),
      genderRequired: random() < 0.25,
      skillRequired: random() < 0.25,
      sizeMin,
      sizeMax: sizeMin + int(0, 3),
      departure: isOnline ? null : pick(POOL_DISTRICTS),
      maxTravelMinutes: isOnline ? null : int(30, 120),
      maxExtraCostKrw: isOnline ? null : pick([0, 5_000, 8_000, 10_000, 40_000]),
    });
  });
}

// ---------- R3: hard conditions ----------

test('property: over random pools no formed group violates any member hard condition', () => {
  const ctx = context();
  let groups = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const pool = randomPool(seed, 20 + (seed % 20));
    for (const group of plan(pool, ctx)) {
      groups += 1;
      assert.deepEqual(hardViolations(group, ctx), [], `seed ${seed}: group ${ids(group).join(',')}`);
      assert.equal(new Set(group.members.map((m) => m.userId)).size, group.members.length, 'a user appears once per group');
    }
  }
  assert.ok(groups >= 30, `the property must exercise many groups (formed ${groups})`);
});

test('the audit oracle reports each kind of hard violation', () => {
  const ctx = context();
  const venue = SEED_VENUES.find((v) => v.id === 'v-futsal-haeundae') as Venue;
  const slot = { start: DAY1, end: DAY1 + 2 * HOUR };
  const members = [
    cand(1, { ageRequired: true, ageMin: 20, ageMax: 25 }),
    cand(2, { genderRequired: true, genderMix: 'same', gender: 'male' }),
    cand(3, { skillRequired: true, skill: 4 }),
    cand(4, { maxTravelMinutes: 10, maxExtraCostKrw: 1000 }),
  ];
  const found = hardViolations({ members, slot, venue }, ctx).join(' / ');
  for (const text of ['필수 연령대', '필수 동성만', '필수 숙련도', '이동 범위 초과', '추가 비용 한도 초과']) assert.match(found, new RegExp(text));
  assert.match(hardViolations({ members: members.slice(0, 2), slot: { start: DAY1 - HOUR, end: DAY1 + HOUR }, venue }, ctx).join(), /인원|가능 시간/);
});

test('필수 conditions exclude, 선호 conditions only lower the score', () => {
  const ctx = context();
  const strict = [cand(1, { ageRequired: true, ageMin: 20, ageMax: 29, age: 25 }), cand(2, { age: 40 }), cand(3, { age: 26 }), cand(4, { age: 27 }), cand(5, { age: 28 })];
  const group = findBestGroup(strict[0] as Candidate, strict, ctx);
  assert.deepEqual(group && ids(group), [1, 3, 4, 5]);
  const relaxed = strict.map((c) => ({ ...c, ageRequired: false }));
  assert.ok(findBestGroup(relaxed[1] as Candidate, relaxed, ctx), 'a preference never blocks');
});

// ---------- R4: score and choice ----------

test('score: closer skill, higher manner and shorter worst-case travel each score higher', () => {
  const ctx = context();
  const window = { start: DAY1, end: DAY1 + 4 * HOUR };
  const base = [cand(1), cand(2), cand(3), cand(4)];
  const travel = [15, 15, 15, 15];
  const score = (members: Candidate[], t = travel) => scoreGroup(members, window, t, ctx);
  const spread = [cand(1), cand(2), cand(3, { skill: 3 }), cand(4, { skill: 4 })];
  const closer = [cand(1), cand(2), cand(3, { skill: 3 }), cand(4, { skill: 3 })];
  assert.ok(score(closer) > score(spread));
  assert.ok(score(base) > score(closer));
  assert.ok(score(base.map((m) => ({ ...m, manner: 4.5 }))) > score(base));
  assert.ok(score(base, [15, 15, 15, 30]) > score(base, [15, 15, 15, 45]));
  assert.ok(score(base) <= 1 && score(spread) >= 0);
});

test('a user with no ratings counts with the new-user manner rating 3.0', () => {
  assert.equal(POLICY.newUserMannerRating, 3);
});

test('each request, in registration order, gets the highest-scoring feasible group containing it', () => {
  // Request 1 needs three partners; 2, 3 and 4 registered first but their skill is far from 1's.
  const pool = [cand(1, { skill: 1, sizeMin: 3, sizeMax: 3 }), ...[2, 3, 4].map((id) => cand(id, { skill: 4, sizeMin: 3, sizeMax: 3 })), cand(5, { skill: 1, sizeMin: 3, sizeMax: 3 }), cand(6, { skill: 2, sizeMin: 3, sizeMax: 3 })];
  const groups = plan(pool);
  assert.deepEqual(groups.map(ids), [
    [1, 5, 6],
    [2, 3, 4],
  ]);
});

test('ties go to the larger group, then to the earlier registrations', () => {
  const larger = plan([1, 2, 3, 4].map((id) => cand(id, { sizeMin: 3, sizeMax: 4 })));
  assert.deepEqual(larger.map(ids), [[1, 2, 3, 4]]);
  const earlier = plan([1, 2, 3, 4, 5].map((id) => cand(id)));
  assert.deepEqual(earlier.map(ids), [[1, 2, 3, 4]]);
});

test('the same pool always produces the same groups', () => {
  for (const seed of [7, 21, 42]) {
    const first = plan(randomPool(seed, 30));
    const second = plan(randomPool(seed, 30));
    assert.ok(first.length > 0, `seed ${seed} forms at least one group`);
    assert.deepEqual(second, first);
  }
});

test('the candidate search is bounded and fast on a large pool', () => {
  const pool = Array.from({ length: 80 }, (_, i) => cand(i + 1, { sizeMin: 2, sizeMax: 10, skill: 1 + (i % 4) }));
  const started = performance.now();
  const groups = plan(pool);
  assert.ok(performance.now() - started < 3000);
  assert.ok(groups.every((g) => g.members.length <= POLICY.matching.candidateLimit + 1));
});

// ---------- R5: venue ----------

test('the venue is the feasible one with the smallest worst-case travel, then lower cost, then name', () => {
  const ctx = context();
  const group = findBestGroup(cand(1), [cand(1), cand(2), cand(3), cand(4)], ctx);
  assert.equal(group?.venue?.id, 'v-futsal-haeundae');
  assert.deepEqual(group?.travel, [15, 15, 15, 15]);

  const tie = (name: string, costKrw: number): Venue => ({ id: name, name, category: 'futsal', district: 'busan-haeundae', costKrw });
  const cheaper = findBestGroup(cand(1), [1, 2, 3, 4].map((id) => cand(id)), context([tie('나', 9000), tie('다', 7000), tie('가', 7000)]));
  assert.equal(cheaper?.venue?.name, '가');

  const mixed = [cand(1), cand(2, { departure: 'busan-saha' }), cand(3), cand(4)];
  const far = findBestGroup(mixed[0] as Candidate, mixed, ctx);
  const worst = Math.max(...(far?.travel ?? []));
  for (const v of SEED_VENUES.filter((x) => x.category === 'futsal' && x.costKrw <= 10_000)) {
    const vWorst = Math.max(...mixed.map((m) => sampleTravelMinutes(m.departure as DistrictId, v.district)));
    if (mixed.every((m) => sampleTravelMinutes(m.departure as DistrictId, v.district) <= 60)) assert.ok(worst <= vWorst);
  }
});

test('a group with no feasible venue is not formed; online groups have no venue', () => {
  const ctx = context();
  const poor = [1, 2, 3, 4].map((id) => cand(id, { maxExtraCostKrw: 1000 }));
  assert.equal(findBestGroup(poor[0] as Candidate, poor, ctx), null);
  assert.equal(plan(poor).length, 0);
  assert.equal(diagnose(poor[0] as Candidate, poor, ctx).reason, 'no_venue_in_range');

  const studies = [1, 2, 3, 4].map((id) => online(id));
  const group = findBestGroup(studies[0] as Candidate, studies, ctx);
  assert.equal(group?.venue, null);
  assert.equal(group?.travel, null);
});

// ---------- R6: time and teams ----------

test('the meeting starts at the latest window start inside the common overlap and lasts the category duration', () => {
  const at = (h: number) => DAY1 + h * HOUR;
  const pool = [
    cand(1, { windows: [{ start: at(0), end: at(4) }] }),
    cand(2, { windows: [{ start: at(1), end: at(5) }] }),
    cand(3, { windows: [{ start: at(1.5), end: at(6) }] }),
    cand(4, { windows: [{ start: at(-1), end: at(3.5) }] }),
  ];
  const group = findBestGroup(pool[0] as Candidate, pool, context());
  assert.deepEqual(group?.window, { start: at(1.5), end: at(3.5) });
  assert.deepEqual(group?.slot, { start: at(1.5), end: at(1.5) + POLICY.matching.meetingMinutes.futsal * 60_000 });

  const tooShort = pool.map((c, i) => (i === 3 ? { ...c, windows: [{ start: at(-1), end: at(3) }] } : c));
  assert.equal(findBestGroup(tooShort[0] as Candidate, tooShort, context()), null, '90 minutes of overlap cannot hold a 120-minute futsal meeting');
});

test('futsal teams split with the smallest possible difference in summed skill', () => {
  const split = (skills: number[]) => splitTeams(skills.map((skill, i) => cand(i + 1, { skill })));
  assert.deepEqual(split([2, 2, 3, 3]).diff, 0);
  assert.deepEqual(split([1, 2, 3, 4]).sums, [5, 5]);
  const uneven = split([1, 1, 1, 4]);
  assert.equal(uneven.diff, 3);
  const five = split([4, 3, 2, 2, 1]);
  assert.equal(five.teams.filter((t) => t === 1).length, 3);
  assert.equal(five.diff, 0);
  for (const skills of [[4, 4, 1, 1, 2, 2], [1, 3, 3, 4, 4, 4, 2, 1]]) {
    const result = split(skills);
    const total = skills.reduce((a, b) => a + b, 0);
    let best = Infinity;
    for (let mask = 0; mask < 1 << skills.length; mask += 1) {
      const team = skills.filter((_, i) => mask & (1 << i));
      if (team.length !== skills.length / 2) continue;
      const sum = team.reduce((a, b) => a + b, 0);
      best = Math.min(best, Math.abs(total - 2 * sum));
    }
    assert.equal(result.diff, best);
  }
});
