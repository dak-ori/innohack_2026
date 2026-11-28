// 조건 탐색형 매칭 (t03): the pure engine on hand-built inputs, then group proposals and the
// 매칭 제한 on an isolated database. Expected values are literals worked out by hand from the
// documented rules (weights 25/15/15/15/30, the normalizations in conditional-engine.ts).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { DistrictId, SkillLevel } from '../src/shared/domain.ts';
import { isBeginnerFit } from '../src/shared/matching.ts';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { CURRENT_POLICY, meetingPolicy, type MeetingPolicy } from '../src/server/policy.ts';
import { prng } from '../src/server/prng.ts';
import {
  compareRank,
  diagnose,
  evaluateGroup,
  findGroup,
  groupEvaluator,
  runEngine,
  type EngineInput,
  type EngineRequest,
  type GroupPlan,
  type GroupRank,
} from '../src/server/services/conditional-engine.ts';
import { holdRestrictedRequests, matchingRestriction, resumeExpiredHolds } from '../src/server/services/eligibility.ts';
import { topup } from '../src/server/services/ledger.ts';
import {
  busyIntervals,
  conditionalProposal,
  createProposal,
  declinedCandidates,
  expireProposals,
  getProposal,
  listPendingProposals,
  listUserProposals,
  markConfirmed,
  meetingPlanOf,
  proposalView,
  recordAnswer,
  releaseProposal,
  type ProposalPlan,
} from '../src/server/services/proposals.ts';
import {
  audit,
  CALM,
  DADAEPO,
  fair,
  FRIDAY,
  GIJANG_BOAT,
  GIJANG_ROCK,
  GWANGALLI,
  hours,
  iso,
  JINHA,
  kst,
  NO_WORK,
  NOW,
  request,
  rough,
  SATURDAY,
  shifts,
  SONGJEONG,
  SUNDAY,
  WEEKDAYS,
  World,
} from './matching-fixtures.ts';

const MORNING = ['06:00', '07:00', '08:00', '09:00', '10:00'] as const;
const NONE = { free: 0, travelKnown: 0, inRange: 0, tripFree: 0, assessed: 0, eligible: 0 };

/** What a result says about one group, for comparisons. */
const brief = (group: GroupPlan) => ({
  place: group.placeId,
  start: group.startsAt,
  requests: group.members.map((m) => m.requestId),
});

/**
 * 시연 1: three 서핑 초보 (숙련도 1·2·2) ask for 토요일 오전, three each. 송정 09:00 has the fixed
 * reading 파고 0.8m · 풍속 2m/s · 강수 10% · 지수 80 (86점); the rest of the morning is flatter or
 * choppier, 다대포 and 진하 are farther.
 */
function demoWorld(firstId = 1): World {
  const world = new World();
  world.add(
    request(firstId, { nickname: '지수', conditions: { skill: 1, departure: 'busan-haeundae' } }),
    request(firstId + 1, { nickname: '민호', conditions: { skill: 2, departure: 'busan-suyeong' } }),
    request(firstId + 2, { nickname: '하나', conditions: { skill: 2, departure: 'busan-nam' } }),
  );
  world.travel('busan-haeundae', SONGJEONG, 15).travel('busan-haeundae', DADAEPO, 60).travel('busan-haeundae', JINHA, 50);
  world.travel('busan-suyeong', SONGJEONG, 30).travel('busan-suyeong', DADAEPO, 50).travel('busan-suyeong', JINHA, 60);
  world.travel('busan-nam', SONGJEONG, 45).travel('busan-nam', DADAEPO, 40).travel('busan-nam', JINHA, 70);
  world.sea(SONGJEONG, hours(SATURDAY, '06:00', '07:00', '08:00'), fair(68, { waveHeightM: 0.4, windSpeedMs: 2 }));
  world.sea(SONGJEONG, kst(SATURDAY, '09:00'), CALM);
  world.sea(SONGJEONG, kst(SATURDAY, '10:00'), fair(80, { waveHeightM: 0.9 }));
  world.sea(DADAEPO, hours(SATURDAY, ...MORNING), fair(75));
  world.sea(JINHA, hours(SATURDAY, ...MORNING), fair(70));
  return world;
}

/** Two requests that take exactly two people, free all week, both leaving from 해운대. */
function pair(world: World, over: Parameters<typeof request>[1] = {}): World {
  const conditions = { sizeMin: 2, sizeMax: 2, ...over.conditions };
  return world.add(request(1, { work: NO_WORK, ...over, conditions }), request(2, { work: NO_WORK, ...over, conditions }));
}

describe('the 조건 탐색형 engine', () => {
  test('시연 1: three 초보 are grouped at 송정 on 토요일 오전 with all five terms and the whole 판정 (R1, R2, R5, R7)', () => {
    const input = demoWorld().input();
    const result = runEngine(input);
    assert.equal(result.groups.length, 1);
    assert.deepEqual(result.waiting, []);
    const group = result.groups[0]!;
    assert.equal(group.category, 'surfing');
    assert.equal(group.placeId, 'pt-surfing-songjeong');
    assert.equal(group.startsAt, '2026-12-05T00:00:00.000Z'); // 토요일 09:00
    assert.equal(group.endsAt, '2026-12-05T02:00:00.000Z'); // 서핑 120분
    assert.deepEqual(
      group.members.map((m) => [m.requestId, m.userId, m.nickname, m.skill, m.travelMinutes]),
      [
        [1, 'user1', '지수', 1, 15],
        [2, 'user2', '민호', 2, 30],
        [3, 'user3', '하나', 2, 45],
      ],
    );
    // 조건 일치 100 (부산 권역, 3명) · 밸런스 66.67 (한 단계 차이) · 이동 (83.33 + 66.67 + 50) ÷ 3 ·
    // 근무표 100 (토요일) · 활동 86 → 25 + 10 + 10 + 15 + 25.8.
    assert.deepEqual(group.facts.score, {
      condition: 100,
      skillBalance: 66.67,
      travel: 66.67,
      schedule: 100,
      activity: 86,
      total: 85.8,
    });
    assert.deepEqual(group.facts.skill, { min: 1, max: 2, spread: 1 });
    const fetchedAt = '2026-12-01T21:00:00.000Z';
    assert.deepEqual(group.facts.travel, [
      { nickname: '지수', minutes: 15, origin: 'fixed', provider: '시나리오 이동시간', fetchedAt },
      { nickname: '민호', minutes: 30, origin: 'fixed', provider: '시나리오 이동시간', fetchedAt },
      { nickname: '하나', minutes: 45, origin: 'fixed', provider: '시나리오 이동시간', fetchedAt },
    ]);
    // 근무표 가용 시간 요약: free since 금요일 18:00, no work within a day after — never the schedule itself.
    assert.deepEqual(group.facts.availability, [
      { nickname: '지수', freeFrom: '2026-12-04T09:00:00.000Z', freeUntil: null },
      { nickname: '민호', freeFrom: '2026-12-04T09:00:00.000Z', freeUntil: null },
      { nickname: '하나', freeFrom: '2026-12-04T09:00:00.000Z', freeUntil: null },
    ]);
    assert.equal(JSON.stringify(group.facts).includes('weekdays'), false);

    const assessment = group.facts.assessment;
    assert.equal(assessment.placeId, 'pt-surfing-songjeong');
    assert.equal(assessment.tier, 'beginner');
    assert.equal(assessment.verdict, 'eligible');
    assert.equal(assessment.score, 86);
    assert.equal(assessment.startsAt, '2026-12-05T00:00:00.000Z');
    assert.deepEqual(assessment.worst, { waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 });
    assert.deepEqual(
      assessment.sources.map((s) => [s.provider, s.origin, s.fetchedAt]),
      [['시나리오', 'fixed', fetchedAt]],
    );
    assert.equal(isBeginnerFit(group.facts), true);
    assert.deepEqual(audit(input, group), []);
    assert.equal(diagnose(1, input).reason, null);
  });

  test("'초보 적합' follows the whole 판정: 파고 0.8m with the wind over the 초보 limit is not chosen (R7)", () => {
    const windy = {
      ...CALM,
      windSpeedMs: 7,
      verdict: 'blocked' as const,
      score: 71,
      blocks: [{ code: 'wind_over' as const, label: '풍속이 초보 상한을 넘습니다', value: 7, limit: 6 }],
    };
    const world = demoWorld().sea(SONGJEONG, kst(SATURDAY, '09:00'), windy);
    const group = runEngine(world.input()).groups[0]!;
    // The 09:00 slot still reads 파고 0.8m, yet the group moves to 10:00 (파고 0.9m, every limit met).
    assert.deepEqual(brief(group), { place: SONGJEONG, start: '2026-12-05T01:00:00.000Z', requests: [1, 2, 3] });
    assert.equal(group.facts.assessment.worst.waveHeightM, 0.9);
    assert.equal(group.facts.score.total, 84);
    assert.equal(isBeginnerFit(group.facts), true);

    // 파고 0.8m everywhere but the wind over the limit everywhere: nobody is grouped.
    const calmLooking = new World().add(...demoWorld().requests);
    for (const district of ['busan-haeundae', 'busan-suyeong', 'busan-nam'] as const) calmLooking.travel(district, SONGJEONG, 30);
    calmLooking.sea(SONGJEONG, hours(SATURDAY, ...MORNING), windy);
    assert.deepEqual(runEngine(calmLooking.input()), { groups: [], waiting: [1, 2, 3] });
    assert.equal(diagnose(1, calmLooking.input()).reason, 'weather_unfit');
  });

  test('too few people: the request waits and nothing is relaxed (R1, R7)', () => {
    const world = demoWorld();
    world.requests = world.requests.slice(0, 2);
    const input = world.input();
    assert.deepEqual(runEngine(input), { groups: [], waiting: [1, 2] });
    assert.deepEqual(diagnose(1, input), { reason: 'not_enough_people', needed: 3, compatible: 2, candidates: NONE });
    // Each asked for exactly three; a pair is not formed on the engine's own initiative.
    assert.equal(findGroup(input, 1), null);
  });

  test('work schedules that never leave everyone free: the request waits with schedule_conflict (R1, R7)', () => {
    const world = demoWorld();
    world.requests[2] = request(3, {
      nickname: '하나',
      work: shifts([SATURDAY, '06:00', '14:00']),
      conditions: { skill: 2, departure: 'busan-nam' },
    });
    const input = world.input();
    assert.deepEqual(runEngine(input), { groups: [], waiting: [1, 2, 3] });
    assert.deepEqual(diagnose(1, input), { reason: 'schedule_conflict', needed: 3, compatible: 3, candidates: NONE });
  });

  test('a night shift across midnight blocks the round trip, not only the activity (R1, R7)', () => {
    const build = (bandEnd: string, ...more: string[]): EngineInput => {
      const world = new World();
      world.places = world.places.filter((p) => p.id === SONGJEONG);
      world.sea(SONGJEONG, hours(SATURDAY, ...more), fair(80));
      const conditions = { sizeMin: 2, sizeMax: 2, timeBand: { start: '06:00', end: bandEnd } };
      world.add(
        request(1, { work: NO_WORK, conditions }),
        // 금요일 22:00 – 토요일 07:00, one hour from 송정.
        request(2, { work: shifts([FRIDAY, '22:00', '07:00']), conditions: { ...conditions, departure: 'busan-saha' } }),
      );
      world.travel('busan-haeundae', SONGJEONG, 15).travel('busan-saha', SONGJEONG, 60);
      world.sea(SONGJEONG, hours(SATURDAY, '06:00', '07:00', '08:00'), fair(80));
      return world.input();
    };

    // 06:00–09:00: at 06:00 the shift is still on; at 07:00 the activity is clear of it, but the
    // drive there (06:00–07:00) is not.
    const tight = build('09:00');
    assert.deepEqual(runEngine(tight), { groups: [], waiting: [1, 2] });
    assert.deepEqual(diagnose(1, tight), {
      reason: 'schedule_conflict',
      needed: 2,
      compatible: 2,
      candidates: { free: 1, travelKnown: 1, inRange: 1, tripFree: 0, assessed: 0, eligible: 0 },
    });

    // One more hour of 시간대: leaving at 07:00, exactly when the shift ends, is allowed.
    const group = runEngine(build('10:00')).groups[0]!;
    assert.deepEqual(brief(group), { place: SONGJEONG, start: '2026-12-04T23:00:00.000Z', requests: [1, 2] }); // 토 08:00
    assert.deepEqual(group.facts.availability, [
      { nickname: '사용자1', freeFrom: null, freeUntil: null },
      { nickname: '사용자2', freeFrom: '2026-12-04T22:00:00.000Z', freeUntil: null }, // 토 07:00
    ]);
    // No rest between the shift and the trip: 근무표 겹침 is (100 + 0) ÷ 2.
    assert.equal(group.facts.score.schedule, 50);

    // With the same sea at 12:00 the group goes later, not at the earliest hour: leaving at 11:00
    // is four hours after the shift, half of the eight that count as full → (100 + 50) ÷ 2.
    const rested = runEngine(build('14:00', '12:00')).groups[0]!;
    assert.deepEqual(brief(rested), { place: SONGJEONG, start: '2026-12-05T03:00:00.000Z', requests: [1, 2] });
    assert.equal(rested.facts.score.schedule, 75);
    // 조건 100 · 밸런스 100 · 이동 (83.33 + 33.33) ÷ 2 · 근무표 75 · 활동 80 → 25 + 15 + 8.75 + 11.25 + 24.
    assert.equal(rested.facts.score.total, 84);
  });

  test('a member beyond their own travel limit: the request waits with out_of_travel_range (R1, R7)', () => {
    const build = (limit: number): EngineInput => {
      const world = demoWorld();
      world.requests[2] = request(3, {
        nickname: '하나',
        conditions: { skill: 2, departure: 'gyeongnam-geoje', maxTravelMinutes: limit },
      });
      world.travel('gyeongnam-geoje', SONGJEONG, 150).travel('gyeongnam-geoje', DADAEPO, 120).travel('gyeongnam-geoje', JINHA, 170);
      return world.input();
    };
    const input = build(90);
    assert.deepEqual(runEngine(input), { groups: [], waiting: [1, 2, 3] });
    // Five 오전 starts at three points: everyone is free and has an estimate, nobody's limit fits all.
    assert.deepEqual(diagnose(1, input), {
      reason: 'out_of_travel_range',
      needed: 3,
      compatible: 3,
      candidates: { free: 15, travelKnown: 15, inRange: 0, tripFree: 0, assessed: 0, eligible: 0 },
    });
    // Only the member's own decision to accept a longer trip changes that.
    const widened = runEngine(build(180));
    assert.deepEqual(widened.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2, 3] }]);
    assert.equal(widened.groups[0]!.members[2]!.travelMinutes, 150);
    // 이동 (83.33 + 66.67 + 16.67) ÷ 3 → 25 + 10 + 8.33 + 15 + 25.8.
    assert.equal(widened.groups[0]!.facts.score.travel, 55.56);
    assert.equal(widened.groups[0]!.facts.score.total, 84.13);
  });

  test('no forecast: nothing is recommended and the reason is no_weather_data (R1, R7)', () => {
    const world = demoWorld();
    for (const place of [SONGJEONG, DADAEPO, JINHA]) world.sea(place, hours(SATURDAY, ...MORNING), null);
    const input = world.input();
    assert.deepEqual(runEngine(input), { groups: [], waiting: [1, 2, 3] });
    assert.deepEqual(diagnose(1, input), {
      reason: 'no_weather_data',
      needed: 3,
      compatible: 3,
      candidates: { free: 15, travelKnown: 15, inRange: 15, tripFree: 15, assessed: 0, eligible: 0 },
    });
  });

  test('a forecast over the limits all morning: the reason is weather_unfit (R1)', () => {
    const world = demoWorld();
    for (const place of [SONGJEONG, DADAEPO, JINHA]) world.sea(place, hours(SATURDAY, ...MORNING), rough());
    const input = world.input();
    assert.deepEqual(runEngine(input), { groups: [], waiting: [1, 2, 3] });
    assert.deepEqual(diagnose(1, input), {
      reason: 'weather_unfit',
      needed: 3,
      compatible: 3,
      candidates: { free: 15, travelKnown: 15, inRange: 15, tripFree: 15, assessed: 15, eligible: 0 },
    });
  });

  test('a missing travel estimate is never zero minutes: the request waits with no_travel_data (R1, R7)', () => {
    const build = (entry: number | 'unavailable' | 'no_route'): EngineInput => {
      const world = demoWorld();
      for (const place of [SONGJEONG, DADAEPO, JINHA]) world.travel('busan-nam', place, entry);
      return world.input();
    };
    for (const missing of ['unavailable', 'no_route'] as const) {
      const input = build(missing);
      assert.deepEqual(runEngine(input), { groups: [], waiting: [1, 2, 3] });
      assert.deepEqual(diagnose(3, input), {
        reason: 'no_travel_data',
        needed: 3,
        compatible: 3,
        candidates: { free: 15, travelKnown: 0, inRange: 0, tripFree: 0, assessed: 0, eligible: 0 },
      });
    }
    // Had the gap been read as "0 minutes", this group would have formed.
    assert.equal(runEngine(build(0)).groups.length, 1);
  });

  describe('ties (R2)', () => {
    test('1. the earlier start', () => {
      const world = pair(new World());
      world.travel('busan-haeundae', SONGJEONG, 30);
      world.sea(SONGJEONG, hours(SATURDAY, '09:00', '10:00'), fair(80));
      world.sea(SONGJEONG, kst(SATURDAY, '08:30'), fair(95)); // not on the one-hour grid: never a candidate
      const groups = runEngine(world.input()).groups;
      assert.deepEqual(groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2] }]);
    });

    /** 송정: 45분 of 90 and 90분 of 180 (135분). 다대포: 30분 of 90 and 120분 of 180 (150분). 이동시간 is 50 at both. */
    const twoLimits = (): World => {
      const world = new World();
      world.places = world.places.filter((p) => p.id === SONGJEONG || p.id === DADAEPO);
      const conditions = { sizeMin: 2, sizeMax: 2 };
      world.add(
        request(1, { work: NO_WORK, conditions }),
        request(2, { work: NO_WORK, conditions: { ...conditions, departure: 'busan-saha', maxTravelMinutes: 180 } }),
      );
      world.travel('busan-haeundae', SONGJEONG, 45).travel('busan-haeundae', DADAEPO, 30);
      world.travel('busan-saha', SONGJEONG, 90).travel('busan-saha', DADAEPO, 120);
      return world;
    };

    test('2. then the smaller total travel, before the point id', () => {
      const world = twoLimits();
      world.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(80)).sea(DADAEPO, kst(SATURDAY, '09:00'), fair(80));
      const group = runEngine(world.input()).groups[0]!;
      assert.deepEqual(brief(group), { place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2] });
      assert.equal(group.facts.score.travel, 50);
      const other = evaluateGroup(world.input(), [1, 2], DADAEPO, kst(SATURDAY, '09:00'));
      assert.ok(other.ok);
      assert.deepEqual(other.plan.facts.score, group.facts.score); // the same score: only the tie-break decided
    });

    test('the earlier start outranks the smaller total travel', () => {
      const world = twoLimits();
      world.sea(DADAEPO, kst(SATURDAY, '09:00'), fair(80)).sea(SONGJEONG, kst(SATURDAY, '10:00'), fair(80));
      assert.deepEqual(runEngine(world.input()).groups.map(brief), [
        { place: DADAEPO, start: '2026-12-05T00:00:00.000Z', requests: [1, 2] },
      ]);
    });

    test('3. then the earlier registration', () => {
      const world = pair(new World()).add(request(3, { work: NO_WORK, conditions: { sizeMin: 2, sizeMax: 2 } }));
      world.travel('busan-haeundae', SONGJEONG, 30);
      world.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(80));
      const result = runEngine(world.input());
      assert.deepEqual(result.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2] }]);
      assert.deepEqual(result.waiting, [3]);
    });

    test('the smaller total travel outranks the earlier registration', () => {
      const world = new World();
      const conditions = { sizeMin: 2, sizeMax: 2 };
      world.add(
        request(1, { work: NO_WORK, conditions }),
        // 60분 of a 120분 limit and 45분 of a 90분 limit: the same 이동시간 50.
        request(2, { work: NO_WORK, conditions: { ...conditions, departure: 'busan-suyeong', maxTravelMinutes: 120 } }),
        request(3, { work: NO_WORK, conditions }),
      );
      world.travel('busan-haeundae', SONGJEONG, 45).travel('busan-suyeong', SONGJEONG, 60);
      world.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(80));
      const result = runEngine(world.input());
      assert.deepEqual(result.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 3] }]);
      assert.deepEqual(result.waiting, [2]);
    });

    test('the earlier registration outranks the point id', () => {
      const world = new World();
      const conditions = { sizeMin: 2, sizeMax: 2 };
      world.add(
        request(1, { work: NO_WORK, conditions }),
        request(2, { work: NO_WORK, conditions: { ...conditions, departure: 'busan-suyeong' } }), // reaches 송정 only
        request(3, { work: NO_WORK, conditions: { ...conditions, departure: 'busan-nam' } }), // reaches 다대포 only
      );
      world.travel('busan-haeundae', SONGJEONG, 45).travel('busan-haeundae', DADAEPO, 45);
      world.travel('busan-suyeong', SONGJEONG, 45).travel('busan-nam', DADAEPO, 45);
      world.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(80)).sea(DADAEPO, kst(SATURDAY, '09:00'), fair(80));
      const result = runEngine(world.input());
      assert.deepEqual(result.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2] }]);
      assert.deepEqual(result.waiting, [3]);
    });

    test('4. and last the point id', () => {
      const world = pair(new World());
      world.travel('busan-haeundae', SONGJEONG, 45).travel('busan-haeundae', DADAEPO, 45);
      world.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(80)).sea(DADAEPO, kst(SATURDAY, '09:00'), fair(80));
      assert.deepEqual(runEngine(world.input()).groups.map(brief), [
        { place: 'pt-surfing-dadaepo', start: '2026-12-05T00:00:00.000Z', requests: [1, 2] },
      ]);
    });
  });

  describe('the date and the point come from the score (R4)', () => {
    test('neither the earliest hour nor a fixed point: a worse sea moves the group to another day', () => {
      const build = (saturday: number): World => {
        const world = demoWorld();
        for (const r of world.requests) r.conditions.period = { from: SATURDAY, to: SUNDAY };
        world.sea(SONGJEONG, kst(SUNDAY, '09:00'), CALM).sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(saturday));
        return world;
      };
      // 토요일 06:00 is the earliest eligible hour, but 09:00 scores higher; 일요일 09:00 ties and is later.
      assert.deepEqual(runEngine(build(86).input()).groups.map(brief), [
        { place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2, 3] },
      ]);
      // The same people and conditions with a rougher 토요일 at 송정: the day changes.
      const moved = runEngine(build(62).input()).groups[0]!;
      assert.deepEqual(brief(moved), { place: SONGJEONG, start: '2026-12-06T00:00:00.000Z', requests: [1, 2, 3] });
      assert.equal(moved.facts.score.total, 85.8);
      // 일요일: nobody worked within a day before; work starts 월요일 09:00.
      assert.deepEqual(moved.facts.availability[0], { nickname: '지수', freeFrom: null, freeUntil: '2026-12-07T00:00:00.000Z' });
    });

    test('a worse sea at the nearest point moves the group to a farther one', () => {
      const world = demoWorld();
      world.sea(SONGJEONG, hours(SATURDAY, ...MORNING), fair(61));
      const group = runEngine(world.input()).groups[0]!;
      // 송정 (15·30·45분) would score 78.3; 다대포 (60·50·40분) scores 25 + 10 + 6.67 + 15 + 22.5.
      assert.deepEqual(brief(group), { place: DADAEPO, start: '2026-12-04T21:00:00.000Z', requests: [1, 2, 3] });
      assert.deepEqual(group.facts.score, {
        condition: 100,
        skillBalance: 66.67,
        travel: 44.44,
        schedule: 100,
        activity: 75,
        total: 79.17,
      });
      const nearest = evaluateGroup(world.input(), [1, 2, 3], SONGJEONG, kst(SATURDAY, '06:00'));
      assert.ok(nearest.ok);
      assert.equal(nearest.plan.facts.score.total, 78.3);
    });

    test('a candidate over the limit is never chosen, however good everything else is', () => {
      const build = (): World => {
        const world = new World();
        world.places = world.places.filter((p) => p.id === SONGJEONG || p.id === DADAEPO);
        for (const id of [1, 2, 3]) world.add(request(id, { conditions: { preferredPlaceId: SONGJEONG } }));
        world.travel('busan-haeundae', SONGJEONG, 0).travel('busan-haeundae', DADAEPO, 85);
        // 송정: everyone's named point, next door, equal 숙련도, a high score — and 파고 1.5m over the 초보 1.2m.
        world.sea(SONGJEONG, kst(SATURDAY, '09:00'), rough({ waveHeightM: 1.5, windSpeedMs: 3, score: 95 }));
        return world;
      };
      const withAlternative = build().sea(DADAEPO, kst(SATURDAY, '09:00'), fair(60));
      const group = runEngine(withAlternative.input()).groups[0]!;
      assert.deepEqual(brief(group), { place: DADAEPO, start: '2026-12-05T00:00:00.000Z', requests: [1, 2, 3] });
      // 조건 일치 (권역 ○ · 지정 포인트 × · 인원 ○) 66.67 · 밸런스 100 · 이동 5.56 · 근무표 100 · 활동 60.
      assert.deepEqual(group.facts.score, {
        condition: 66.67,
        skillBalance: 100,
        travel: 5.56,
        schedule: 100,
        activity: 60,
        total: 65.5,
      });
      const dangerous = evaluateGroup(withAlternative.input(), [1, 2, 3], SONGJEONG, kst(SATURDAY, '09:00'));
      assert.deepEqual(dangerous, { ok: false, violations: ['weather_blocked'] });

      const alone = build().input();
      assert.deepEqual(runEngine(alone), { groups: [], waiting: [1, 2, 3] });
      assert.equal(diagnose(1, alone).reason, 'weather_unfit');

      // A verdict of 통과 with a score under the policy's minimum is not accepted either.
      const underMinimum = build().sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(59)).input();
      assert.deepEqual(runEngine(underMinimum), { groups: [], waiting: [1, 2, 3] });
    });

    test('the weights are the policy’s: other weights choose another point for the same data', () => {
      const world = demoWorld();
      world.sea(SONGJEONG, hours(SATURDAY, ...MORNING), fair(61));
      assert.equal(runEngine(world.input()).groups[0]!.placeId, DADAEPO);
      world.policy = {
        ...CURRENT_POLICY.matching,
        weights: { condition: 0.25, skillBalance: 0.15, travel: 0.3, schedule: 0.15, activity: 0.15 },
      };
      const group = runEngine(world.input()).groups[0]!;
      // 25 + 10 + 0.3 × 66.67 + 15 + 0.15 × 61
      assert.deepEqual(brief(group), { place: SONGJEONG, start: '2026-12-04T21:00:00.000Z', requests: [1, 2, 3] });
      assert.equal(group.facts.score.total, 79.15);

      const even = demoWorld();
      even.policy = {
        ...CURRENT_POLICY.matching,
        weights: { condition: 0.2, skillBalance: 0.2, travel: 0.2, schedule: 0.2, activity: 0.2 },
      };
      assert.equal(runEngine(even.input()).groups[0]!.facts.score.total, 83.87);
    });
  });

  test('the 판정 of the lowest 숙련도 in the group decides (R1)', () => {
    const build = (sizeMin: number): EngineInput => {
      const world = new World();
      const skills: SkillLevel[] = [3, 4, 1];
      skills.forEach((skill, index) => world.add(request(index + 1, { conditions: { skill, sizeMin, sizeMax: 3 } })));
      world.travel('busan-haeundae', SONGJEONG, 20);
      // 파고 1.5m: over the 초보 limit (1.2m), inside the 그 외 limit (2.0m).
      world.sea(SONGJEONG, kst(SATURDAY, '09:00'), rough({ waveHeightM: 1.5, windSpeedMs: 4 }), 'beginner');
      world.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(82, { waveHeightM: 1.5, windSpeedMs: 4 }), 'other');
      return world.input();
    };
    const result = runEngine(build(2));
    assert.deepEqual(result.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2] }]);
    assert.deepEqual(result.waiting, [3]);
    assert.equal(result.groups[0]!.facts.assessment.tier, 'other');
    assert.equal(isBeginnerFit(result.groups[0]!.facts), false);
    assert.deepEqual(evaluateGroup(build(2), [1, 2, 3], SONGJEONG, kst(SATURDAY, '09:00')), {
      ok: false,
      violations: ['weather_blocked'],
    });
    // When all three must go together the 초보 limit applies to the group, and it waits.
    const together = build(3);
    assert.deepEqual(runEngine(together), { groups: [], waiting: [1, 2, 3] });
    assert.equal(diagnose(1, together).reason, 'weather_unfit');
  });

  test('a 초보 partner is taken when only the 초보 판정 passes (R1)', () => {
    const world = new World();
    const conditions = { sizeMin: 2, sizeMax: 2 };
    world.add(
      request(1, { work: NO_WORK, conditions: { ...conditions, skill: 3 } }),
      request(2, { work: NO_WORK, conditions: { ...conditions, skill: 3 } }), // as close as 1
      request(3, { work: NO_WORK, conditions: { ...conditions, skill: 1, departure: 'busan-nam' } }), // farther
    );
    world.travel('busan-haeundae', SONGJEONG, 15).travel('busan-nam', SONGJEONG, 45);
    // 파고 0.8m suits 초보 (86점); for 그 외 the same sea is too small and their 판정 stays under 60.
    world.sea(SONGJEONG, kst(SATURDAY, '09:00'), CALM, 'beginner');
    const low = { code: 'score_low' as const, label: '활동 가능 점수가 60점에 못 미칩니다', value: 55, limit: 60 };
    world.sea(SONGJEONG, kst(SATURDAY, '09:00'), { ...CALM, verdict: 'blocked', score: 55, blocks: [low] }, 'other');
    const result = runEngine(world.input());
    assert.deepEqual(result.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 3] }]);
    assert.deepEqual(result.waiting, [2]);
    // It is request 1's own best group: with the nearer 2 the 그 외 판정 would apply and fail.
    assert.deepEqual(findGroup(world.input(), 1), result.groups[0]);
    assert.deepEqual(evaluateGroup(world.input(), [1, 2], SONGJEONG, kst(SATURDAY, '09:00')), {
      ok: false,
      violations: ['weather_blocked'],
    });
    const facts = result.groups[0]!.facts;
    assert.equal(facts.assessment.tier, 'beginner');
    // 조건 100 · 밸런스 33.33 (두 단계 차이) · 이동 (83.33 + 50) ÷ 2 · 근무표 100 · 활동 86 → 25 + 5 + 10 + 15 + 25.8.
    assert.deepEqual(facts.score, { condition: 100, skillBalance: 33.33, travel: 66.67, schedule: 100, activity: 86, total: 80.8 });
  });

  test('숙련도 밸런스 can outweigh a shorter trip and an earlier registration (R2)', () => {
    const world = new World();
    const conditions = { sizeMin: 2, sizeMax: 2 };
    world.add(
      request(1, { work: NO_WORK, conditions: { ...conditions, skill: 2 } }),
      request(2, { work: NO_WORK, conditions: { ...conditions, skill: 4, departure: 'busan-suyeong' } }), // 40분
      request(3, { work: NO_WORK, conditions: { ...conditions, skill: 2, departure: 'busan-nam' } }), // 50분
    );
    world.travel('busan-haeundae', SONGJEONG, 30).travel('busan-suyeong', SONGJEONG, 40).travel('busan-nam', SONGJEONG, 50);
    world.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(80));
    const input = world.input();
    const result = runEngine(input);
    assert.deepEqual(result.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 3] }]);
    // 같은 숙련도: 25 + 15 + 0.15 × 55.56 + 15 + 24.
    assert.deepEqual(result.groups[0]!.facts.score, { condition: 100, skillBalance: 100, travel: 55.56, schedule: 100, activity: 80, total: 87.33 });
    const closer = evaluateGroup(input, [1, 2], SONGJEONG, kst(SATURDAY, '09:00'));
    assert.ok(closer.ok);
    // 두 단계 차이: 25 + 5 + 0.15 × 61.12 + 15 + 24.
    assert.deepEqual(closer.plan.facts.score, { condition: 100, skillBalance: 33.33, travel: 61.12, schedule: 100, activity: 80, total: 78.17 });
  });

  test('조건 일치 counts the preferences that apply: 주 활동 권역, the named point, the 인원 most wanted (R2)', () => {
    // 인원: three people who each take two or three are grouped as three (the top of their range).
    const trio = new World();
    for (const id of [1, 2, 3]) trio.add(request(id, { work: NO_WORK, conditions: { sizeMin: 2, sizeMax: 3 } }));
    trio.travel('busan-haeundae', SONGJEONG, 30);
    trio.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(80));
    const three = runEngine(trio.input()).groups[0]!;
    assert.deepEqual(brief(three), { place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2, 3] });
    assert.deepEqual(three.facts.score, { condition: 100, skillBalance: 100, travel: 66.67, schedule: 100, activity: 80, total: 89 });
    const two = evaluateGroup(trio.input(), [1, 2], SONGJEONG, kst(SATURDAY, '09:00'));
    assert.ok(two.ok);
    // As two: 권역 ○, 인원 at the bottom of the range → 50 → 12.5 + 15 + 10 + 15 + 24.
    assert.deepEqual(two.plan.facts.score, { condition: 50, skillBalance: 100, travel: 66.67, schedule: 100, activity: 80, total: 76.5 });

    // 권역: 진하 is in 울산. For three 부산 members 조건 일치 is (0 + 1) ÷ 2.
    const input = demoWorld().input();
    const jinha = evaluateGroup(input, [1, 2, 3], JINHA, kst(SATURDAY, '09:00'));
    assert.ok(jinha.ok);
    // 이동 (44.44 + 33.33 + 22.22) ÷ 3 → 12.5 + 10 + 5 + 15 + 21.
    assert.deepEqual(jinha.plan.facts.score, { condition: 50, skillBalance: 66.67, travel: 33.33, schedule: 100, activity: 70, total: 63.5 });
    const ulsan = demoWorld();
    ulsan.requests = ulsan.requests.map((r) => ({ ...r, region: 'ulsan' as const }));
    const home = evaluateGroup(ulsan.input(), [1, 2, 3], JINHA, kst(SATURDAY, '09:00'));
    assert.ok(home.ok);
    assert.equal(home.plan.facts.score.condition, 100);
    assert.equal(home.plan.facts.score.total, 76);

    // The named point: a preference that lowers the score elsewhere, never a filter.
    const named = demoWorld();
    named.requests[0]!.conditions.preferredPlaceId = DADAEPO;
    const elsewhere = runEngine(named.input()).groups[0]!;
    assert.equal(elsewhere.placeId, SONGJEONG);
    // 지수: 권역 ○ · 지정 포인트 × · 인원 ○ → 66.67; the others 100 → (66.67 + 100 + 100) ÷ 3.
    assert.equal(elsewhere.facts.score.condition, 88.89);
    assert.equal(elsewhere.facts.score.total, 83.02);
  });

  test('group size stays inside every member’s 인원 range (R1, R2)', () => {
    const world = new World();
    world.add(
      request(1, { work: NO_WORK, conditions: { sizeMin: 2, sizeMax: 3 } }),
      request(2, { work: NO_WORK, conditions: { sizeMin: 2, sizeMax: 2 } }),
      request(3, { work: NO_WORK, conditions: { sizeMin: 3, sizeMax: 3 } }),
    );
    world.travel('busan-haeundae', SONGJEONG, 30);
    world.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(80));
    const result = runEngine(world.input());
    // 2 takes at most two and 3 at least three: they can never share a group.
    assert.deepEqual(result.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2] }]);
    assert.deepEqual(result.waiting, [3]);
    assert.deepEqual(evaluateGroup(world.input(), [1, 2, 3], SONGJEONG, kst(SATURDAY, '09:00')), {
      ok: false,
      violations: ['size'],
    });
  });

  test('only future starts inside the 희망 기간 and the 14-day bound are explored (R2)', () => {
    // Today (수요일, now 09:00): 07:00 is over, 09:00 is now, 10:00 is the first future start.
    const today = pair(new World(), { conditions: { period: { from: '2026-12-02', to: '2026-12-02' }, timeBand: { start: '06:00', end: '14:00' } } });
    today.travel('busan-haeundae', SONGJEONG, 30);
    today.sea(SONGJEONG, hours('2026-12-02', '07:00', '09:00', '10:00', '11:00'), fair(80));
    assert.deepEqual(runEngine(today.input()).groups.map(brief), [
      { place: SONGJEONG, start: '2026-12-02T01:00:00.000Z', requests: [1, 2] },
    ]);
    assert.deepEqual(evaluateGroup(today.input(), [1, 2], SONGJEONG, NOW), { ok: false, violations: ['past'] });
    // From 90분 away the 10:00 start would have meant leaving at 08:30: the first reachable start is 11:00.
    today.travel('busan-haeundae', SONGJEONG, 90);
    assert.deepEqual(runEngine(today.input()).groups.map(brief), [
      { place: SONGJEONG, start: '2026-12-02T02:00:00.000Z', requests: [1, 2] },
    ]);
    assert.deepEqual(evaluateGroup(today.input(), [1, 2], SONGJEONG, kst('2026-12-02', '10:00')), { ok: false, violations: ['past'] });

    // A stored period longer than the bound: day 15 (12월 17일) is not explored, day 14 is.
    const far = pair(new World(), { conditions: { period: { from: '2026-12-02', to: '2026-12-25' } } });
    far.travel('busan-haeundae', SONGJEONG, 30);
    far.sea(SONGJEONG, kst('2026-12-17', '09:00'), fair(90));
    assert.deepEqual(runEngine(far.input()), { groups: [], waiting: [1, 2] });
    assert.equal(diagnose(1, far.input()).reason, 'no_weather_data');
    far.sea(SONGJEONG, kst('2026-12-16', '09:00'), fair(60));
    assert.deepEqual(runEngine(far.input()).groups.map(brief), [
      { place: SONGJEONG, start: '2026-12-16T00:00:00.000Z', requests: [1, 2] },
    ]);
  });

  test('낚시: 180분, the 장소 특성 preference, and a 시간대 across midnight inside the 희망 기간 (R1, R2)', () => {
    const world = new World();
    const conditions = {
      category: 'fishing' as const,
      period: { from: FRIDAY, to: SATURDAY },
      timeBand: { start: '22:00', end: '04:00' },
      sizeMin: 2,
      sizeMax: 2,
    };
    world.add(
      request(1, { work: NO_WORK, conditions: { ...conditions, fishingTrait: 'rock' } }),
      request(2, { work: NO_WORK, conditions }),
    );
    world.travel('busan-haeundae', GIJANG_ROCK, 40).travel('busan-haeundae', GIJANG_BOAT, 40);
    world.sea(GIJANG_ROCK, kst(FRIDAY, '22:00'), fair(80)).sea(GIJANG_BOAT, kst(FRIDAY, '22:00'), fair(80));
    world.sea(GIJANG_ROCK, kst(SATURDAY, '23:00'), fair(90)); // would end 일요일 02:00, after the 희망 기간
    const input = world.input();
    const group = runEngine(input).groups[0]!;
    assert.equal(group.placeId, 'pt-fishing-gijang-rock');
    assert.equal(group.startsAt, '2026-12-04T13:00:00.000Z'); // 금요일 22:00
    assert.equal(group.endsAt, '2026-12-04T16:00:00.000Z'); // 토요일 01:00
    // 조건 100 · 밸런스 100 · 이동 55.56 · 근무표 100 · 활동 80 → 25 + 15 + 8.33 + 15 + 24.
    assert.deepEqual(group.facts.score, { condition: 100, skillBalance: 100, travel: 55.56, schedule: 100, activity: 80, total: 87.33 });
    const boat = evaluateGroup(input, [1, 2], GIJANG_BOAT, kst(FRIDAY, '22:00'));
    assert.ok(boat.ok);
    assert.equal(boat.plan.facts.score.condition, 83.34); // 선상: (66.67 + 100) ÷ 2, one of 1's three preferences unmet
    assert.deepEqual(evaluateGroup(input, [1, 2], GIJANG_ROCK, kst(SATURDAY, '23:00')), { ok: false, violations: ['period'] });
  });

  test('requests are served in registration order (R2)', () => {
    const build = (first: string, second: string): EngineInput => {
      const world = new World();
      const conditions = { sizeMin: 2, sizeMax: 2 };
      world.add(
        request(1, { work: NO_WORK, conditions: { ...conditions, period: { from: first, to: first } } }),
        request(2, { work: NO_WORK, conditions: { ...conditions, period: { from: second, to: second } } }),
        request(3, { work: NO_WORK, conditions: { ...conditions, period: { from: SATURDAY, to: SUNDAY } } }),
      );
      world.travel('busan-haeundae', SONGJEONG, 30);
      world.sea(SONGJEONG, kst(SATURDAY, '09:00'), fair(80)).sea(SONGJEONG, kst(SUNDAY, '09:00'), fair(90));
      return world.input();
    };
    // 1 and 2 both need 3. Whoever registered first gets them, even when the later pairing scores higher.
    const saturdayFirst = runEngine(build(SATURDAY, SUNDAY));
    assert.deepEqual(saturdayFirst.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 3] }]);
    assert.deepEqual(saturdayFirst.waiting, [2]);
    const sundayFirst = runEngine(build(SUNDAY, SATURDAY));
    assert.deepEqual(sundayFirst.groups.map(brief), [{ place: SONGJEONG, start: '2026-12-06T00:00:00.000Z', requests: [1, 3] }]);
    assert.deepEqual(sundayFirst.waiting, [2]);
  });

  test('nobody is double-booked: existing commitments and groups formed in the same run block the round trip (R6)', () => {
    const weekend = (): World => {
      const world = demoWorld();
      for (const r of world.requests) r.conditions.period = { from: SATURDAY, to: SUNDAY };
      world.sea(SONGJEONG, kst(SUNDAY, '09:00'), fair(80));
      return world;
    };
    assert.equal(runEngine(weekend().input()).groups[0]!.startsAt, '2026-12-05T00:00:00.000Z');
    // 민호 is committed 토요일 08:00–12:00; with 30분 each way no 토요일 오전 start clears it.
    const committed = weekend().busy('user2', kst(SATURDAY, '08:00'), kst(SATURDAY, '12:00')).input();
    const moved = runEngine(committed).groups[0]!;
    assert.deepEqual(brief(moved), { place: SONGJEONG, start: '2026-12-06T00:00:00.000Z', requests: [1, 2, 3] });
    assert.deepEqual(audit(committed, moved), []);
    // 06:00–08:00 itself ends before the commitment; the drive back (until 08:30) does not.
    assert.deepEqual(evaluateGroup(committed, [1, 2, 3], SONGJEONG, kst(SATURDAY, '06:00')), { ok: false, violations: ['busy'] });

    // 지수 (user2, 서핑 request 2) also waits for SUP (request 5) with user6. Request 1, an earlier SUP
    // request that needs three, looks at both of them first and groups nobody. The best SUP hour
    // then collides with the 서핑 group formed in the same run (지수 is away 08:45–11:15), so the
    // SUP pair takes 13:00.
    const sup = { category: 'sup' as const, timeBand: { start: '06:00', end: '16:00' } };
    const both = (afternoon: boolean): EngineInput => {
      const world = demoWorld(2);
      world.add(
        request(1, { conditions: { ...sup, sizeMin: 3, sizeMax: 3 } }),
        request(5, { userId: 'user2', nickname: '지수', conditions: { ...sup, sizeMin: 2, sizeMax: 2 } }),
        request(6, { conditions: { ...sup, sizeMin: 2, sizeMax: 2 } }),
      );
      world.travel('busan-haeundae', GWANGALLI, 20);
      world.sea(GWANGALLI, kst(SATURDAY, '09:00'), fair(90));
      if (afternoon) world.sea(GWANGALLI, kst(SATURDAY, '13:00'), fair(70));
      return world.input();
    };
    const result = runEngine(both(true));
    assert.deepEqual(result.groups.map(brief), [
      { place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [2, 3, 4] },
      { place: GWANGALLI, start: '2026-12-05T04:00:00.000Z', requests: [5, 6] },
    ]);
    assert.deepEqual(result.waiting, [1]);
    assert.deepEqual(runEngine(both(false)), { groups: [result.groups[0]!], waiting: [1, 5, 6] });
    // On its own the SUP pair would have taken 09:00.
    assert.equal(findGroup(both(true), 5)!.startsAt, '2026-12-05T00:00:00.000Z');
  });

  test('a candidate its member declined is not proposed to them again (R6)', () => {
    const world = demoWorld();
    world.requests[1] = request(2, {
      nickname: '민호',
      declined: [{ placeId: SONGJEONG, startsAt: kst(SATURDAY, '09:00') }],
      conditions: { skill: 2, departure: 'busan-suyeong' },
    });
    const input = world.input();
    assert.deepEqual(runEngine(input).groups.map(brief), [
      { place: SONGJEONG, start: '2026-12-05T01:00:00.000Z', requests: [1, 2, 3] },
    ]);
    assert.deepEqual(evaluateGroup(input, [1, 2, 3], SONGJEONG, kst(SATURDAY, '09:00')), { ok: false, violations: ['declined'] });
  });

  test('evaluateGroup audits one concrete plan against every hard filter (R1, R5)', () => {
    const world = demoWorld().sea(SONGJEONG, kst(SATURDAY, '11:00'), fair(90));
    const input = world.input();
    const formed = runEngine(input).groups[0]!;
    assert.equal(formed.startsAt, '2026-12-05T00:00:00.000Z'); // 11:00 scores higher but ends after the 오전 band
    const same = evaluateGroup(input, [3, 1, 2], SONGJEONG, kst(SATURDAY, '09:00'));
    assert.ok(same.ok);
    assert.deepEqual(same.plan, formed);
    const violations = (ids: number[], place: string, time: string): string[] => {
      const result = evaluateGroup(input, ids, place, kst(SATURDAY, time));
      assert.equal(result.ok, false);
      return result.ok ? [] : result.violations;
    };
    assert.deepEqual(violations([1, 2], SONGJEONG, '09:00'), ['size']);
    assert.deepEqual(violations([1, 2, 99], SONGJEONG, '09:00'), ['unknown_request']);
    assert.deepEqual(violations([1, 2, 3], 'pt-nowhere', '09:00'), ['unknown_place']);
    assert.deepEqual(violations([1, 2, 3], GWANGALLI, '09:00'), ['category']);
    assert.deepEqual(violations([1, 2, 3], SONGJEONG, '11:00'), ['period']); // would end 13:00, after the 오전 band
    assert.deepEqual(violations([1, 2, 3], SONGJEONG, '08:30'), ['off_grid', 'weather_unknown']);
    world.requests[2]!.conditions.maxTravelMinutes = 40;
    assert.deepEqual(evaluateGroup(world.input(), [1, 2, 3], SONGJEONG, kst(SATURDAY, '09:00')), {
      ok: false,
      violations: ['travel_over'],
    });
  });

  test('the same input gives the same result; the order of lists other than registration changes nothing (R2)', () => {
    const world = demoWorld();
    world.add(
      request(4, { nickname: '도윤', conditions: { skill: 3, departure: 'busan-suyeong', sizeMin: 2, sizeMax: 4 } }),
      request(5, { nickname: '서연', conditions: { skill: 4, departure: 'busan-nam', sizeMin: 2, sizeMax: 4 } }),
    );
    const first = runEngine(world.input());
    assert.deepEqual(runEngine(world.input()), first);
    assert.deepEqual(first.groups.map(brief), [
      { place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [1, 2, 3] },
      { place: SONGJEONG, start: '2026-12-05T00:00:00.000Z', requests: [4, 5] },
    ]);

    const shuffled = demoWorld();
    shuffled.requests = [world.requests[4]!, world.requests[2]!, world.requests[0]!, world.requests[3]!, world.requests[1]!];
    shuffled.places = [...shuffled.places].reverse();
    assert.deepEqual(runEngine(shuffled.input()), first);
    for (const id of [1, 2, 3, 4, 5]) assert.deepEqual(diagnose(id, shuffled.input()), diagnose(id, world.input()));
  });

  test('ratings and penalties cannot reach the score: the engine input has no place for them (R3)', () => {
    const input = demoWorld().input();
    const expected = runEngine(input);
    // Whatever else is known about a person is not part of a request the engine reads.
    const decorated = {
      ...input,
      requests: input.requests.map((r, index) => ({ ...r, manner: 1 + index, punctuality: 5 - index, effectiveSkill: 4, age: 20 + index, gender: 'female' })),
    };
    assert.deepEqual(runEngine(decorated), expected);
    // Compile-time: a field added to the request or the input must be added here, in plain sight.
    const requestFields: Record<keyof EngineRequest, true> = {
      requestId: true,
      userId: true,
      nickname: true,
      conditions: true,
      work: true,
      region: true,
      declined: true,
    };
    const inputFields: Record<keyof EngineInput, true> = {
      now: true,
      requests: true,
      places: true,
      assessableStarts: true,
      assess: true,
      travel: true,
      busy: true,
      policy: true,
    };
    assert.deepEqual(Object.keys(request(1)).sort(), Object.keys(requestFields).sort());
    assert.deepEqual(Object.keys(input).sort(), Object.keys(inputFields).sort());
  });

  describe('against an exhaustive search on generated pools', () => {
    const DISTRICTS: DistrictId[] = ['busan-haeundae', 'busan-suyeong', 'busan-saha', 'ulsan-nam'];
    const POINTS = [SONGJEONG, DADAEPO, JINHA];
    const DAYS = [FRIDAY, SATURDAY, SUNDAY];
    const TIMES = ['06:00', '07:00', '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00'];

    function generate(seed: number): World {
      const random = prng(seed);
      const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
      const world = new World();
      for (const district of DISTRICTS) {
        for (const point of POINTS) world.travel(district, point, pick([10, 20, 30, 30, 45, 45, 60, 90, 120, 'unavailable'] as const));
      }
      for (const point of POINTS) {
        for (const day of DAYS) {
          for (const time of TIMES) {
            if (random() < 0.5) continue; // no forecast for this hour
            world.sea(point, kst(day, time), random() < 0.3 ? rough() : fair(pick([60, 70, 80, 80, 80])), 'beginner');
            world.sea(point, kst(day, time), random() < 0.3 ? rough() : fair(pick([60, 70, 80, 80, 80])), 'other');
          }
        }
      }
      const count = 5 + Math.floor(random() * 3);
      for (let id = 1; id <= count; id += 1) {
        const sizeMin = pick([2, 2, 3]);
        const from = pick(DAYS);
        world.add(
          request(id, {
            region: pick(['busan', 'ulsan', 'gyeongnam'] as const),
            work: pick([NO_WORK, NO_WORK, WEEKDAYS, shifts([SATURDAY, '06:00', '14:00']), shifts([FRIDAY, '22:00', '07:00'], [SATURDAY, '22:00', '06:00'])]),
            declined: random() < 0.2 ? [{ placeId: pick(POINTS), startsAt: kst(pick(DAYS), pick(TIMES)) }] : [],
            conditions: {
              skill: pick([1, 2, 3, 4] as const),
              sizeMin,
              sizeMax: sizeMin + pick([0, 1, 2]),
              departure: pick(DISTRICTS),
              maxTravelMinutes: pick([60, 90, 120, 180]),
              period: { from, to: pick([SUNDAY, ...DAYS.filter((day) => day >= from)]) },
              timeBand: pick([null, null, { start: '06:00', end: '12:00' }, { start: '09:00', end: '15:00' }, { start: '12:00', end: '18:00' }]),
              preferredPlaceId: pick([null, null, SONGJEONG, JINHA]),
            },
          }),
        );
      }
      if (random() < 0.5) world.busy('user2', kst(SATURDAY, '08:00'), kst(SATURDAY, '11:00'));
      return world;
    }

    /** Every subset of `ids` with at least one element. */
    function subsets(ids: readonly number[]): number[][] {
      const all: number[][] = [];
      for (let mask = 1; mask < 1 << ids.length; mask += 1) all.push(ids.filter((_, bit) => (mask & (1 << bit)) !== 0));
      return all;
    }

    /** The best group containing `anchor` found by trying every point, hour and set of partners. */
    function exhaustive(input: EngineInput, anchor: number): GroupPlan | null {
      let best: { rank: GroupRank; plan: GroupPlan } | null = null;
      const evaluate = groupEvaluator(input);
      const others = subsets(input.requests.map((r) => r.requestId).filter((id) => id !== anchor));
      for (const point of POINTS) {
        for (const day of DAYS) {
          for (const time of TIMES) {
            for (const partners of others) {
              const result = evaluate([anchor, ...partners], point, kst(day, time));
              if (result.ok && (!best || compareRank(result.rank, best.rank) < 0)) best = result;
            }
          }
        }
      }
      return best ? best.plan : null;
    }

    test('the search finds the same group, every formed group passes an independent audit, and diagnose agrees', () => {
      let formed = 0;
      let waited = 0;
      for (let seed = 1; seed <= 40; seed += 1) {
        const input = generate(seed).input();
        for (const anchor of [1, 2 + (seed % (input.requests.length - 1))]) {
          assert.deepEqual(findGroup(input, anchor), exhaustive(input, anchor), `seed ${seed}: best group of request ${anchor}`);
        }
        for (const r of input.requests) {
          const possible = findGroup(input, r.requestId) !== null;
          assert.equal(diagnose(r.requestId, input).reason === null, possible, `seed ${seed}: diagnosis of request ${r.requestId}`);
        }

        const result = runEngine(input);
        const grouped = result.groups.flatMap((g) => g.members.map((m) => m.requestId));
        assert.equal(new Set(grouped).size, grouped.length, `seed ${seed}: a request is in two groups`);
        assert.deepEqual([...grouped, ...result.waiting].sort((a, b) => a - b), input.requests.map((r) => r.requestId));
        for (const group of result.groups) assert.deepEqual(audit(input, group), [], `seed ${seed}: ${JSON.stringify(brief(group))}`);

        // What is left cannot form a group among itself: the run reached its fixed point.
        const left = { ...input, requests: input.requests.filter((r) => result.waiting.includes(r.requestId)) };
        assert.deepEqual(runEngine(left).groups, [], `seed ${seed}: the leftover still forms a group`);
        formed += result.groups.length;
        waited += result.waiting.length;
      }
      // The generated pools exercise both outcomes.
      assert.ok(formed >= 30, `only ${formed} groups formed`);
      assert.ok(waited >= 30, `only ${waited} requests waited`);
    });
  });
});

// ---------- Proposals and eligibility on an isolated database ----------

const NOW_ISO = '2026-11-28T00:00:00.000Z'; // the isolated context's frozen clock: 토요일 09:00
const NEXT_SATURDAY = '2026-12-05';
const V2: MeetingPolicy = meetingPolicy(CURRENT_POLICY);

function openApp(): AppContext {
  const app = createIsolatedContext();
  const insert = app.db.prepare(
    `INSERT INTO venues (id, name, category, district, lat, lng, cost_krw, kind, meeting_point, source)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'point', ?, '테스트')
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, district = excluded.district, meeting_point = excluded.meeting_point`,
  );
  insert.run(SONGJEONG, '송정해수욕장', 'surfing', 'busan-haeundae', 35.1786, 129.1997, '송정해수욕장 중앙 광장');
  insert.run(GWANGALLI, '광안리해수욕장', 'sup', 'busan-suyeong', 35.1532, 129.1187, '광안리해수욕장 만남의 광장');
  return app;
}

async function closeApp(app: AppContext): Promise<void> {
  await app.jobs.idle();
  app.db.close();
}

function addUser(app: AppContext, id: string, nickname: string): string {
  app.db
    .prepare(
      `INSERT INTO users (id, nickname, birth_year, gender, region, district, created_at)
       VALUES (?, ?, 1995, 'female', 'busan', 'busan-haeundae', ?)`,
    )
    .run(id, nickname, NOW_ISO);
  return id;
}

function addRequest(app: AppContext, userId: string, category: 'surfing' | 'sup' = 'surfing'): number {
  const now = app.clock.now().toISOString();
  const row = app.db
    .prepare(
      `INSERT INTO match_requests (user_id, category, status, conditions, consent, created_at, updated_at, kind)
       VALUES (?, ?, 'waiting', '{}', '{}', ?, ?, 'conditional') RETURNING id`,
    )
    .get(userId, category, now, now) as { id: number };
  return row.id;
}

const statusOf = (app: AppContext, requestId: number): string =>
  (app.db.prepare('SELECT status FROM match_requests WHERE id = ?').get(requestId) as { status: string }).status;

const waitingIds = (app: AppContext, ids: readonly number[]): number[] =>
  (app.db.prepare("SELECT id FROM match_requests WHERE status = 'waiting' ORDER BY id").all() as { id: number }[])
    .map((row) => row.id)
    .filter((id) => ids.includes(id));

const proposalCount = (app: AppContext): number =>
  (app.db.prepare('SELECT COUNT(*) AS n FROM match_proposals').get() as { n: number }).n;

/** A confirmed meeting row with its members, as `confirmMeeting` leaves them (policy null: before the pivot). */
function addMeeting(
  app: AppContext,
  id: string,
  options: { policy?: MeetingPolicy | null; status?: string; start?: string; end?: string; members?: [userId: string, travel: number][] } = {},
): string {
  const policy = options.policy === undefined ? V2 : options.policy;
  app.db
    .prepare(
      `INSERT INTO meetings (id, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, created_at, policy_version, policy, kind)
       VALUES (?, 'surfing', ?, ?, ?, ?, 10, '{}', ?, ?, ?, ?)`,
    )
    .run(
      id,
      options.status ?? 'confirmed',
      options.start ?? '2026-11-20T00:00:00.000Z',
      options.end ?? '2026-11-20T02:00:00.000Z',
      SONGJEONG,
      NOW_ISO,
      policy ? policy.version : 1,
      policy ? JSON.stringify(policy) : null,
      policy ? 'conditional' : 'legacy',
    );
  for (const [userId, travel] of options.members ?? []) {
    const requestId = addRequest(app, userId);
    app.db.prepare("UPDATE match_requests SET status = 'matched', meeting_id = ? WHERE id = ?").run(id, requestId);
    app.db
      .prepare('INSERT INTO meeting_members (meeting_id, user_id, request_id, skill, manner, travel_minutes) VALUES (?, ?, ?, 2, 3, ?)')
      .run(id, userId, requestId, travel);
  }
  return id;
}

function addPenalty(app: AppContext, meetingId: string, userId: string, confirmedAt: string, status: 'active' | 'reversed' = 'active'): void {
  app.db
    .prepare('INSERT INTO penalties (meeting_id, user_id, reason, points, status, created_at, reversed_at) VALUES (?, ?, ?, 0.5, ?, ?, ?)')
    .run(meetingId, userId, 'no_show', status, confirmedAt, status === 'reversed' ? confirmedAt : null);
}

/** Three users with a waiting 서핑 request each, and the plan the engine forms for them. */
function demoGroup(app: AppContext): { users: string[]; requests: number[]; plan: ProposalPlan; group: GroupPlan } {
  const users = [addUser(app, 'ta', '지수'), addUser(app, 'tb', '민호'), addUser(app, 'tc', '하나')];
  const requests = users.map((userId) => addRequest(app, userId));
  const world = new World(app.clock.now().getTime());
  const departures: DistrictId[] = ['busan-haeundae', 'busan-suyeong', 'busan-nam'];
  const minutes = [15, 30, 45];
  users.forEach((userId, index) => {
    world.add(
      request(requests[index]!, {
        userId,
        nickname: ['지수', '민호', '하나'][index]!,
        conditions: { skill: index === 0 ? 1 : 2, departure: departures[index]!, period: { from: NEXT_SATURDAY, to: NEXT_SATURDAY } },
      }),
    );
    world.travel(departures[index]!, SONGJEONG, minutes[index]!);
  });
  world.sea(SONGJEONG, kst(NEXT_SATURDAY, '09:00'), CALM);
  const group = runEngine(world.input()).groups[0]!;
  return { users, requests, plan: conditionalProposal(group), group };
}

/** Facts of a real engine group, for plans whose facts are only stored. */
const SAMPLE_FACTS = runEngine(demoWorld().input()).groups[0]!.facts;

/** A two-person plan at `placeId` between two Seoul times on the next Saturday. */
function planFor(
  members: [userId: string, requestId: number, travel: number][],
  from: string,
  to: string,
  placeId: string = SONGJEONG,
): ProposalPlan {
  return {
    kind: 'conditional',
    category: placeId === GWANGALLI ? 'sup' : 'surfing',
    placeId,
    startsAt: iso(kst(NEXT_SATURDAY, from)),
    endsAt: iso(kst(NEXT_SATURDAY, to)),
    members: members.map(([userId, requestId, travelMinutes]) => ({ userId, requestId, skill: 2, travelMinutes })),
    facts: SAMPLE_FACTS,
  };
}

describe('group proposals', () => {
  test('a group the engine formed becomes a pending proposal and its requests are proposed (R5, R6)', async () => {
    const app = openApp();
    const { users, requests, plan, group } = demoGroup(app);
    const outsider = addUser(app, 'tz', '도윤');
    const outcome = createProposal(app, plan);
    assert.ok(outcome.ok);
    assert.deepEqual(requests.map((id) => statusOf(app, id)), ['proposed', 'proposed', 'proposed']);

    const stored = getProposal(app, outcome.proposalId);
    assert.equal(stored.status, 'pending');
    assert.equal(stored.kind, 'conditional');
    assert.equal(stored.category, 'surfing');
    assert.equal(stored.placeId, 'pt-surfing-songjeong');
    assert.equal(stored.startsAt, '2026-12-05T00:00:00.000Z');
    assert.equal(stored.endsAt, '2026-12-05T02:00:00.000Z');
    assert.equal(stored.createdAt, '2026-11-28T00:00:00.000Z');
    assert.equal(stored.expiresAt, '2026-11-28T12:00:00.000Z'); // 12 hours to answer
    assert.equal(stored.meetingId, null);
    assert.deepEqual(
      stored.members.map((m) => [m.userId, m.requestId, m.skill, m.travelMinutes, m.answer, m.answeredAt]),
      [
        ['ta', requests[0], 1, 15, 'pending', null],
        ['tb', requests[1], 2, 30, 'pending', null],
        ['tc', requests[2], 2, 45, 'pending', null],
      ],
    );
    // The computed facts are stored as they were computed.
    assert.deepEqual(stored.facts, group.facts);
    assert.equal(stored.facts.kind === 'conditional' && stored.facts.score.total, 85.8);
    assert.deepEqual(listPendingProposals(app).map((p) => p.id), [outcome.proposalId]);

    const view = proposalView(app, users[1]!, outcome.proposalId);
    assert.deepEqual(view.place, { id: SONGJEONG, name: '송정해수욕장', district: 'busan-haeundae', meetingPoint: '송정해수욕장 중앙 광장' });
    assert.deepEqual(
      view.members.map((m) => [m.nickname, m.skill, m.travelMinutes, m.answer, m.isMe]),
      [
        ['지수', 1, 15, 'pending', false],
        ['민호', 2, 30, 'pending', true],
        ['하나', 2, 45, 'pending', false],
      ],
    );
    assert.equal(view.requestId, requests[1]);
    assert.equal(view.myAnswer, 'pending');
    assert.deepEqual(listUserProposals(app, users[0]!).map((p) => p.id), [outcome.proposalId]);
    // A proposal is visible to its members only.
    assert.deepEqual(listUserProposals(app, outsider), []);
    assert.throws(() => proposalView(app, outsider, outcome.proposalId), (e) => e instanceof HttpError && e.status === 403);
    assert.throws(() => getProposal(app, outcome.proposalId + 1), (e) => e instanceof HttpError && e.status === 404);

    // A plan that starts within the answer time must be answered before it starts.
    const late = [addUser(app, 'td', '서연'), addUser(app, 'te', '준서')];
    app.clock.set(new Date('2026-12-04T20:00:00.000Z'));
    const soon = createProposal(app, planFor(late.map((userId) => [userId, addRequest(app, userId), 20]), '09:00', '11:00'));
    assert.ok(soon.ok);
    assert.equal(getProposal(app, soon.proposalId).expiresAt, '2026-12-05T00:00:00.000Z');
    await closeApp(app);
  });

  test('two runs proposing the same people create one proposal (R6)', async () => {
    const app = openApp();
    const { requests, plan } = demoGroup(app);
    const first = createProposal(app, plan);
    const second = createProposal(app, plan);
    assert.ok(first.ok);
    assert.deepEqual(second, { ok: false, reason: 'request_not_waiting', userId: 'ta', requestId: requests[0] });
    assert.equal(proposalCount(app), 1);
    assert.deepEqual(requests.map((id) => statusOf(app, id)), ['proposed', 'proposed', 'proposed']);
    await closeApp(app);
  });

  test('overlapping plans for the same person: one is created, the other writes nothing (R6)', async () => {
    const app = openApp();
    const [a, b, c, d] = [addUser(app, 'ta', '지수'), addUser(app, 'tb', '민호'), addUser(app, 'tc', '하나'), addUser(app, 'td', '서연')];
    const surfing = addRequest(app, a);
    const sup = addRequest(app, a, 'sup'); // 지수 waits for two 종목
    const [rb, rc, rd] = [addRequest(app, b), addRequest(app, c, 'sup'), addRequest(app, d, 'sup')];

    // 서핑 09:00–11:00 with 15분 each way: 지수 is away 08:45–11:15.
    assert.ok(createProposal(app, planFor([[a, surfing, 15], [b, rb, 30]], '09:00', '11:00')).ok);
    assert.deepEqual(busyIntervals(app, a), [{ start: kst(NEXT_SATURDAY, '08:45'), end: kst(NEXT_SATURDAY, '11:15') }]);

    // SUP 10:00–12:00 overlaps the activity itself.
    assert.deepEqual(createProposal(app, planFor([[c, rc, 10], [a, sup, 20]], '10:00', '12:00', GWANGALLI)), {
      ok: false,
      reason: 'overlap',
      userId: a,
      requestId: sup,
    });
    // SUP 11:30–13:30 with 20분 each way starts the drive at 11:10: the round trips overlap.
    assert.equal(createProposal(app, planFor([[c, rc, 10], [a, sup, 20]], '11:30', '13:30', GWANGALLI)).ok, false);
    assert.equal(proposalCount(app), 1);
    assert.deepEqual([sup, rc].map((id) => statusOf(app, id)), ['waiting', 'waiting']); // nothing half-written

    // Leaving at 11:15, exactly when the first trip ends, does not overlap.
    const later = createProposal(app, planFor([[c, rc, 10], [a, sup, 20]], '11:35', '13:35', GWANGALLI));
    assert.ok(later.ok);
    assert.deepEqual(busyIntervals(app, a), [
      { start: kst(NEXT_SATURDAY, '08:45'), end: kst(NEXT_SATURDAY, '11:15') },
      { start: kst(NEXT_SATURDAY, '11:15'), end: kst(NEXT_SATURDAY, '13:55') },
    ]);
    assert.equal(proposalCount(app), 2);

    // A confirmed meeting blocks in the same way; once it is settled or cancelled it no longer does.
    addMeeting(app, 'mt1', { start: iso(kst(NEXT_SATURDAY, '15:00')), end: iso(kst(NEXT_SATURDAY, '17:00')), members: [[d, 30]] });
    assert.deepEqual(busyIntervals(app, d), [{ start: kst(NEXT_SATURDAY, '14:30'), end: kst(NEXT_SATURDAY, '17:30') }]);
    const e = addUser(app, 'te', '준서');
    const re = addRequest(app, e, 'sup');
    const evening = planFor([[d, rd, 10], [e, re, 10]], '17:00', '19:00', GWANGALLI);
    assert.deepEqual(createProposal(app, evening), { ok: false, reason: 'overlap', userId: d, requestId: rd });
    app.db.prepare("UPDATE meetings SET status = 'settled' WHERE id = 'mt1'").run();
    assert.deepEqual(busyIntervals(app, d), []);
    assert.ok(createProposal(app, evening).ok);
    await closeApp(app);
  });

  test('a released proposal returns its requests to the queue in their original order (R6)', async () => {
    const app = openApp();
    const { requests, plan } = demoGroup(app);
    const other = addRequest(app, addUser(app, 'tz', '도윤'));
    const all = [...requests, other];
    assert.deepEqual(waitingIds(app, all), all);

    const outcome = createProposal(app, plan);
    assert.ok(outcome.ok);
    assert.deepEqual(waitingIds(app, all), [other]);

    assert.equal(releaseProposal(app, outcome.proposalId, 'declined'), true);
    assert.deepEqual(waitingIds(app, all), all); // same ids, same order
    const released = getProposal(app, outcome.proposalId);
    assert.equal(released.status, 'declined');
    assert.equal(released.closedAt, '2026-11-28T00:00:00.000Z');
    assert.deepEqual(busyIntervals(app, 'ta'), []);

    // Releasing again changes nothing, whatever the reason given.
    assert.equal(releaseProposal(app, outcome.proposalId, 'expired'), false);
    assert.equal(getProposal(app, outcome.proposalId).status, 'declined');
    // The released members can be proposed again.
    assert.ok(createProposal(app, plan).ok);
    assert.equal(proposalCount(app), 2);
    await closeApp(app);
  });

  test('a proposal lapses at its answer time, not before (R6)', async () => {
    const app = openApp();
    const { requests, plan } = demoGroup(app);
    const outcome = createProposal(app, plan);
    assert.ok(outcome.ok);
    app.clock.set(new Date('2026-11-28T11:59:59.999Z'));
    assert.deepEqual(expireProposals(app), []);
    assert.equal(getProposal(app, outcome.proposalId).status, 'pending');
    app.clock.set(new Date('2026-11-28T12:00:00.000Z'));
    assert.throws(() => recordAnswer(app, outcome.proposalId, 'ta', 'accepted'), (e) => e instanceof HttpError && e.code === 'proposal_expired');
    assert.deepEqual(expireProposals(app), [outcome.proposalId]);
    assert.equal(getProposal(app, outcome.proposalId).status, 'expired');
    assert.deepEqual(requests.map((id) => statusOf(app, id)), ['waiting', 'waiting', 'waiting']);
    assert.deepEqual(expireProposals(app), []);
    // Nobody answered: the lapsed candidate is not proposed to any of them again.
    for (const id of requests) {
      assert.deepEqual(declinedCandidates(app, id), [{ placeId: SONGJEONG, startsAt: kst(NEXT_SATURDAY, '09:00') }]);
    }
    await closeApp(app);
  });

  test('answers are recorded once, by members only; a decline is remembered for the decliner only', async () => {
    const app = openApp();
    const { requests, plan } = demoGroup(app);
    const outsider = addUser(app, 'tz', '도윤');
    const outcome = createProposal(app, plan);
    assert.ok(outcome.ok);
    const id = outcome.proposalId;

    assert.throws(() => recordAnswer(app, id, outsider, 'accepted'), (e) => e instanceof HttpError && e.status === 403);
    app.clock.advance(60_000);
    const accepted = recordAnswer(app, id, 'ta', 'accepted');
    assert.deepEqual(
      accepted.members.map((m) => [m.userId, m.answer, m.answeredAt]),
      [
        ['ta', 'accepted', '2026-11-28T00:01:00.000Z'],
        ['tb', 'pending', null],
        ['tc', 'pending', null],
      ],
    );
    assert.deepEqual(recordAnswer(app, id, 'ta', 'accepted'), accepted); // repeating changes nothing
    assert.throws(() => recordAnswer(app, id, 'ta', 'declined'), (e) => e instanceof HttpError && e.code === 'already_answered');
    // Not everyone has accepted: it cannot be closed as confirmed.
    assert.throws(() => markConfirmed(app, id, 'm-none'), /before every member accepted/);

    recordAnswer(app, id, 'tb', 'declined');
    assert.deepEqual(busyIntervals(app, 'tb'), []); // the decliner is no longer held by it
    assert.equal(releaseProposal(app, id, 'declined'), true);
    assert.throws(() => recordAnswer(app, id, 'tc', 'accepted'), (e) => e instanceof HttpError && e.code === 'proposal_closed');
    assert.deepEqual(declinedCandidates(app, requests[0]!), []);
    assert.deepEqual(declinedCandidates(app, requests[1]!), [{ placeId: SONGJEONG, startsAt: kst(NEXT_SATURDAY, '09:00') }]);
    assert.deepEqual(declinedCandidates(app, requests[2]!), []);
    await closeApp(app);
  });

  test('an accepted proposal hands confirmMeeting its plan and is closed with the meeting', async () => {
    const app = openApp();
    const { requests, plan, group } = demoGroup(app);
    const outcome = createProposal(app, plan);
    assert.ok(outcome.ok);
    for (const userId of ['ta', 'tb', 'tc']) recordAnswer(app, outcome.proposalId, userId, 'accepted');
    const meetingPlan = meetingPlanOf(getProposal(app, outcome.proposalId));
    assert.deepEqual(meetingPlan, {
      kind: 'conditional',
      category: 'surfing',
      startsAt: new Date('2026-12-05T00:00:00.000Z'),
      endsAt: new Date('2026-12-05T02:00:00.000Z'),
      placeId: SONGJEONG,
      members: [
        { userId: 'ta', requestId: requests[0], skill: 1, travelMinutes: 15 },
        { userId: 'tb', requestId: requests[1], skill: 2, travelMinutes: 30 },
        { userId: 'tc', requestId: requests[2], skill: 2, travelMinutes: 45 },
      ],
      reasons: group.facts,
    });
    addMeeting(app, 'mt9', { start: plan.startsAt, end: plan.endsAt });
    markConfirmed(app, outcome.proposalId, 'mt9');
    const confirmed = getProposal(app, outcome.proposalId);
    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.meetingId, 'mt9');
    assert.deepEqual(listPendingProposals(app), []);
    assert.equal(releaseProposal(app, outcome.proposalId, 'expired'), false);
    await closeApp(app);
  });
});

describe('매칭 제한 (참여 자격)', () => {
  const CONFIRMED_AT = '2026-11-28T01:15:00.000Z';
  const UNTIL = '2026-12-05T01:15:00.000Z'; // 7 days later

  test('lasts seven days from the no-show’s confirmation and ends at that instant (R3)', async () => {
    const app = openApp();
    const user = addUser(app, 'ta', '지수');
    assert.equal(matchingRestriction(app, user), null);
    addPenalty(app, addMeeting(app, 'mt1', { status: 'settled' }), user, CONFIRMED_AT);

    app.clock.set(new Date(CONFIRMED_AT));
    assert.deepEqual(matchingRestriction(app, user), { until: UNTIL });
    app.clock.set(new Date('2026-12-05T01:14:59.999Z'));
    assert.deepEqual(matchingRestriction(app, user), { until: UNTIL });
    app.clock.set(new Date(UNTIL));
    assert.equal(matchingRestriction(app, user), null);
    app.clock.set(new Date('2026-12-05T01:15:00.001Z'));
    assert.equal(matchingRestriction(app, user), null);
    assert.equal(matchingRestriction(app, addUser(app, 'tb', '민호')), null);
    await closeApp(app);
  });

  test('several no-shows run to the latest end; a reversed one and one from before the pivot restrict nothing (R3)', async () => {
    const app = openApp();
    const [a, b, c] = [addUser(app, 'ta', '지수'), addUser(app, 'tb', '민호'), addUser(app, 'tc', '하나')];
    addPenalty(app, addMeeting(app, 'mt1', { status: 'settled' }), a, CONFIRMED_AT);
    addPenalty(app, addMeeting(app, 'mt2', { status: 'settled' }), a, '2026-11-30T03:00:00.000Z');
    app.clock.set(new Date('2026-12-05T02:00:00.000Z')); // the first has ended, the second has not
    assert.deepEqual(matchingRestriction(app, a), { until: '2026-12-07T03:00:00.000Z' });
    // The later one is found wrong and reversed: only the first counts, and it has ended.
    app.db.prepare("UPDATE penalties SET status = 'reversed', reversed_at = ? WHERE meeting_id = 'mt2'").run('2026-12-05T02:00:00.000Z');
    assert.equal(matchingRestriction(app, a), null);

    app.clock.set(new Date(CONFIRMED_AT));
    addPenalty(app, addMeeting(app, 'mt3', { status: 'settled' }), b, CONFIRMED_AT, 'reversed');
    assert.equal(matchingRestriction(app, b), null);
    addPenalty(app, addMeeting(app, 'mt4', { policy: null, status: 'settled' }), c, CONFIRMED_AT);
    assert.equal(matchingRestriction(app, c), null);
    await closeApp(app);
  });

  test('the days are the meeting’s stored policy, and a token grant never lifts the restriction (R3)', async () => {
    const app = openApp();
    const user = addUser(app, 'ta', '지수');
    addPenalty(app, addMeeting(app, 'mt1', { policy: { ...V2, restrictionDays: 3 }, status: 'settled' }), user, CONFIRMED_AT);
    app.clock.set(new Date(CONFIRMED_AT));
    assert.deepEqual(matchingRestriction(app, user), { until: '2026-12-01T01:15:00.000Z' });

    topup(app, { userId: user, amount: 100, idempotencyKey: 'test:regrant:ta' });
    assert.deepEqual(matchingRestriction(app, user), { until: '2026-12-01T01:15:00.000Z' });
    await closeApp(app);
  });

  test('a restricted user is not put in a proposal (R3)', async () => {
    const app = openApp();
    const { requests, plan } = demoGroup(app);
    addPenalty(app, addMeeting(app, 'mt1', { status: 'settled' }), 'tb', CONFIRMED_AT);
    app.clock.set(new Date(CONFIRMED_AT));
    assert.deepEqual(createProposal(app, plan), { ok: false, reason: 'restricted', userId: 'tb', requestId: requests[1] });
    assert.equal(proposalCount(app), 0);
    assert.deepEqual(requests.map((id) => statusOf(app, id)), ['waiting', 'waiting', 'waiting']);
    // Days later it still holds; once the no-show is found wrong and reversed, the same plan is accepted.
    app.clock.set(new Date('2026-12-04T23:00:00.000Z'));
    assert.equal(createProposal(app, plan).ok, false);
    app.db.prepare("UPDATE penalties SET status = 'reversed', reversed_at = ? WHERE meeting_id = 'mt1'").run('2026-12-04T23:00:00.000Z');
    assert.ok(createProposal(app, plan).ok);
    await closeApp(app);
  });

  test('waiting requests are held in place and resume in their order; confirmed meetings stay (R3)', async () => {
    const app = openApp();
    const [a, b] = [addUser(app, 'ta', '지수'), addUser(app, 'tb', '민호')];
    // 지수 has a confirmed meeting next week and two waiting requests around 민호's.
    addMeeting(app, 'mt-next', { start: '2026-12-06T00:00:00.000Z', end: '2026-12-06T02:00:00.000Z', members: [[a, 20]] });
    const first = addRequest(app, a);
    const between = addRequest(app, b);
    const last = addRequest(app, a, 'sup');
    const all = [first, between, last];
    assert.deepEqual(holdRestrictedRequests(app), []); // nobody is restricted yet

    addPenalty(app, addMeeting(app, 'mt1', { status: 'settled' }), a, CONFIRMED_AT);
    app.clock.set(new Date(CONFIRMED_AT));
    assert.deepEqual(holdRestrictedRequests(app), [first, last]);
    assert.deepEqual(all.map((id) => statusOf(app, id)), ['on_hold', 'waiting', 'on_hold']);
    assert.deepEqual(holdRestrictedRequests(app), []);
    // Held requests are not waiting: they cannot be proposed.
    assert.deepEqual(createProposal(app, planFor([[a, first, 15], [b, between, 30]], '09:00', '11:00')), {
      ok: false,
      reason: 'request_not_waiting',
      userId: a,
      requestId: first,
    });
    // The meeting already confirmed is untouched.
    const meeting = app.db.prepare("SELECT status FROM meetings WHERE id = 'mt-next'").get() as { status: string };
    assert.equal(meeting.status, 'confirmed');
    assert.equal(busyIntervals(app, a).length, 1);

    app.clock.set(new Date('2026-12-05T01:14:59.999Z'));
    assert.deepEqual(resumeExpiredHolds(app), []);
    assert.deepEqual(waitingIds(app, all), [between]);
    app.clock.set(new Date(UNTIL));
    assert.deepEqual(resumeExpiredHolds(app), [first, last]);
    assert.deepEqual(waitingIds(app, all), [first, between, last]); // ids, and so the order, unchanged
    assert.deepEqual(resumeExpiredHolds(app), []);
    assert.deepEqual(holdRestrictedRequests(app), []);
    await closeApp(app);
  });
});
