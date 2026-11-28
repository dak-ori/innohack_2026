// Hand-built inputs for the 조건 탐색형 engine tests: a small world of requests, points, fixed sea
// readings and travel times, served through the same narrow functions the data layer will provide.
// Nothing here computes a verdict or a score: every reading carries the verdict the data layer
// would have given, written out by hand.
import type { WorkSchedule } from '../src/shared/api.ts';
import type { DistrictId, MarineCategoryId, RegionId, SkillTier } from '../src/shared/domain.ts';
import type { ActivityAssessment, ActivityBlock, MarineMetric, TravelEstimate } from '../src/shared/marine.ts';
import type { ConditionalConditions } from '../src/shared/matching.ts';
import { overlapsWork, slackAround, type Interval } from '../src/shared/schedule.ts';
import { addDays, seoulDateKey, seoulTimeKey } from '../src/shared/time.ts';
import { CURRENT_POLICY } from '../src/server/policy.ts';
import {
  AVAILABILITY_HORIZON_MINUTES,
  type EngineInput,
  type EnginePlace,
  type EnginePolicy,
  type EngineRequest,
  type GroupPlan,
} from '../src/server/services/conditional-engine.ts';

const MINUTE = 60_000;

/** The instant of a Seoul date and time. */
export const kst = (date: string, time: string): number => Date.parse(`${date}T${time}:00+09:00`);
export const iso = (instant: number): string => new Date(instant).toISOString();

/** 수요일 09:00 (Asia/Seoul): "now" of the engine tests. */
export const NOW = kst('2026-12-02', '09:00');
export const FRIDAY = '2026-12-04';
export const SATURDAY = '2026-12-05';
export const SUNDAY = '2026-12-06';

export const SONGJEONG = 'pt-surfing-songjeong';
export const DADAEPO = 'pt-surfing-dadaepo';
export const JINHA = 'pt-surfing-jinha';
export const GWANGALLI = 'pt-sup-gwangalli';
export const GIJANG_ROCK = 'pt-fishing-gijang-rock';
export const GIJANG_BOAT = 'pt-fishing-gijang-boat';

export const PLACES: readonly EnginePlace[] = [
  { id: SONGJEONG, category: 'surfing', region: 'busan', district: 'busan-haeundae', trait: null },
  { id: DADAEPO, category: 'surfing', region: 'busan', district: 'busan-saha', trait: null },
  { id: JINHA, category: 'surfing', region: 'ulsan', district: 'ulsan-ulju', trait: null },
  { id: GWANGALLI, category: 'sup', region: 'busan', district: 'busan-suyeong', trait: null },
  { id: GIJANG_ROCK, category: 'fishing', region: 'busan', district: 'busan-gijang', trait: 'rock' },
  { id: GIJANG_BOAT, category: 'fishing', region: 'busan', district: 'busan-gijang', trait: 'boat' },
];

/** 평일 09:00–18:00. */
export const WEEKDAYS: WorkSchedule = {
  workType: 'day',
  dayWork: { weekdays: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' },
  shifts: [],
};
export const NO_WORK: WorkSchedule = { workType: 'day', dayWork: null, shifts: [] };
export const shifts = (...entries: [date: string, start: string, end: string][]): WorkSchedule => ({
  workType: 'shift',
  dayWork: null,
  shifts: entries.map(([date, start, end]) => ({ date, start, end, label: '' })),
});

/** One fixed reading with the verdict and score the data layer gives it. */
export interface Reading {
  waveHeightM: number;
  windSpeedMs: number;
  precipProbPct: number;
  activityIndex: number | null;
  verdict: 'eligible' | 'blocked';
  score: number;
  blocks?: ActivityBlock[];
}

/** 기본 시연 자료: 파고 0.8m · 풍속 2m/s · 강수확률 10% · 활동 지수 80 → 초보 서핑 86점, 통과. */
export const CALM: Reading = {
  waveHeightM: 0.8,
  windSpeedMs: 2,
  precipProbPct: 10,
  activityIndex: 80,
  verdict: 'eligible',
  score: 86,
};

/** A passing reading with the given score. */
export const fair = (score: number, over: Partial<Reading> = {}): Reading => ({
  waveHeightM: 0.6,
  windSpeedMs: 3,
  precipProbPct: 20,
  activityIndex: 70,
  verdict: 'eligible',
  score,
  ...over,
});

/** A reading over a limit: blocked whatever its score. */
export const rough = (over: Partial<Reading> = {}): Reading => ({
  waveHeightM: 2.5,
  windSpeedMs: 10,
  precipProbPct: 20,
  activityIndex: 30,
  verdict: 'blocked',
  score: 20,
  blocks: [{ code: 'wave_over', label: '파고가 상한을 넘습니다', value: 2.5, limit: 1.2 }],
  ...over,
});

const FETCHED_AT = '2026-12-01T21:00:00.000Z';
const METRICS: MarineMetric[] = ['waveHeightM', 'windSpeedMs', 'precipProbPct', 'activityIndex'];

export interface RequestOptions {
  userId?: string;
  nickname?: string;
  region?: RegionId;
  work?: WorkSchedule;
  declined?: { placeId: string; startsAt: number }[];
  conditions?: Partial<ConditionalConditions>;
}

/** A waiting request: 서핑, 토요일 오전, 숙련도 2, 3명, 해운대 출발, 편도 90분, 평일 주간 근무 — unless overridden. */
export function request(requestId: number, options: RequestOptions = {}): EngineRequest {
  return {
    requestId,
    userId: options.userId ?? `user${requestId}`,
    nickname: options.nickname ?? `사용자${requestId}`,
    region: options.region ?? 'busan',
    work: options.work ?? WEEKDAYS,
    declined: options.declined ?? [],
    conditions: {
      kind: 'conditional',
      category: 'surfing',
      period: { from: SATURDAY, to: SATURDAY },
      timeBand: { start: '06:00', end: '12:00' },
      skill: 2,
      sizeMin: 3,
      sizeMax: 3,
      departure: 'busan-haeundae',
      maxTravelMinutes: 90,
      workType: 'day',
      fishingTrait: null,
      preferredPlaceId: null,
      ...options.conditions,
    },
  };
}

type TravelEntry = number | 'no_route' | 'unavailable';

/** A world the engine can be run on. Mutators return `this`; `input()` is a fresh EngineInput. */
export class World {
  now: number;
  requests: EngineRequest[] = [];
  places: EnginePlace[] = [...PLACES];
  policy: EnginePolicy = CURRENT_POLICY.matching;
  /** Point → start → the reading of each tier. */
  readonly #sea = new Map<string, Map<number, Partial<Record<SkillTier, Reading>>>>();
  readonly #travel = new Map<string, TravelEntry>();
  readonly #busy = new Map<string, Interval[]>();

  constructor(now: number = NOW) {
    this.now = now;
  }

  add(...requests: EngineRequest[]): this {
    this.requests.push(...requests);
    return this;
  }

  /** Sets the reading of a point at each start, for one tier or (by default) both. */
  sea(placeId: string, starts: number | readonly number[], reading: Reading | null, tier?: SkillTier): this {
    const point = this.#sea.get(placeId) ?? new Map<number, Partial<Record<SkillTier, Reading>>>();
    this.#sea.set(placeId, point);
    for (const start of typeof starts === 'number' ? [starts] : starts) {
      const tiers = { ...point.get(start) };
      for (const t of tier ? [tier] : (['beginner', 'other'] as const)) {
        if (reading) tiers[t] = reading;
        else delete tiers[t];
      }
      if (Object.keys(tiers).length > 0) point.set(start, tiers);
      else point.delete(start);
    }
    return this;
  }

  /** One-way travel from a 출발지 to a point; a pair never set has no estimate. */
  travel(from: DistrictId, placeId: string, entry: TravelEntry): this {
    this.#travel.set(`${from}|${placeId}`, entry);
    return this;
  }

  busy(userId: string, start: number, end: number): this {
    const list = this.#busy.get(userId) ?? [];
    list.push({ start, end });
    this.#busy.set(userId, list);
    return this;
  }

  input(): EngineInput {
    const { policy } = this;
    return {
      now: this.now,
      requests: this.requests,
      places: this.places,
      policy,
      assessableStarts: (placeId, _category, from, to) =>
        [...(this.#sea.get(placeId)?.keys() ?? [])].filter((start) => start >= from && start <= to).sort((a, b) => a - b),
      assess: (placeId, category, tier, startsAt) =>
        assessment(placeId, category, tier, startsAt, policy, this.#sea.get(placeId)?.get(startsAt)?.[tier]),
      travel: (fromDistrict, placeId) => estimate(fromDistrict, placeId, this.#travel.get(`${fromDistrict}|${placeId}`)),
      busy: (userId) => this.#busy.get(userId) ?? [],
    };
  }
}

function estimate(fromDistrict: DistrictId, placeId: string, entry: TravelEntry | undefined): TravelEstimate {
  if (typeof entry === 'number') {
    return {
      fromDistrict,
      placeId,
      status: 'ok',
      minutes: entry,
      origin: 'fixed',
      provider: '시나리오 이동시간',
      fetchedAt: FETCHED_AT,
      failure: null,
    };
  }
  return {
    fromDistrict,
    placeId,
    status: entry ?? 'unavailable',
    minutes: null,
    origin: 'fixed',
    provider: '시나리오 이동시간',
    fetchedAt: null,
    failure: entry === 'no_route' ? '경로 없음' : '이동시간 자료 없음',
  };
}

function assessment(
  placeId: string,
  category: MarineCategoryId,
  tier: SkillTier,
  startsAt: number,
  policy: EnginePolicy,
  reading: Reading | undefined,
): ActivityAssessment {
  const weather = CURRENT_POLICY.weather;
  const base = {
    placeId,
    category,
    tier,
    startsAt: iso(startsAt),
    endsAt: iso(startsAt + policy.activityMinutes[category] * MINUTE),
    limits: {
      ...weather.limits[category][tier],
      precipProbPct: weather.rainBlockPercent,
      minScore: policy.activityMinScore,
    },
    rulesVersion: weather.rulesVersion,
    assessedAt: FETCHED_AT,
  };
  if (!reading) {
    return {
      ...base,
      verdict: 'unknown',
      score: null,
      components: { wave: null, wind: null, rain: null, index: null },
      worst: { waveHeightM: null, windSpeedMs: null, precipProbPct: null, activityIndex: null },
      blocks: [],
      missing: [...METRICS],
      origin: 'fixed',
      sources: [],
    };
  }
  return {
    ...base,
    verdict: reading.verdict,
    score: reading.score,
    components: { wave: null, wind: null, rain: null, index: reading.activityIndex },
    worst: {
      waveHeightM: reading.waveHeightM,
      windSpeedMs: reading.windSpeedMs,
      precipProbPct: reading.precipProbPct,
      activityIndex: reading.activityIndex,
    },
    blocks: reading.blocks ?? [],
    missing: reading.activityIndex === null ? ['activityIndex'] : [],
    origin: 'fixed',
    sources: [
      {
        provider: '시나리오',
        dataset: '잔잔한 주',
        origin: 'fixed',
        fetchedAt: FETCHED_AT,
        validUntil: iso(startsAt + policy.activityMinutes[category] * MINUTE),
        failure: null,
      },
    ],
  };
}

/** The given times "HH:MM" of `date` as instants. */
export const hours = (date: string, ...times: string[]): number[] => times.map((time) => kst(date, time));

const overlap = (a: Interval, b: Interval): boolean => a.start < b.end && b.start < a.end;

/**
 * An audit of one formed group written straight from the rules, sharing no code with the engine:
 * it reads the conditions, calls the shared `overlapsWork` and `slackAround` and asks the input's
 * own data functions. Returns the broken rules (empty when the group is sound). 시간대 must not
 * cross midnight.
 */
export function audit(input: EngineInput, plan: GroupPlan): string[] {
  const problems: string[] = [];
  const { policy } = input;
  const start = Date.parse(plan.startsAt);
  const end = Date.parse(plan.endsAt);
  const size = plan.members.length;
  const place = input.places.find((p) => p.id === plan.placeId);
  if (!place || place.category !== plan.category) problems.push('place');
  if (end - start !== policy.activityMinutes[plan.category] * MINUTE) problems.push('duration');
  if (start <= input.now) problems.push('past');
  if (seoulDateKey(new Date(end - 1)) > addDays(seoulDateKey(new Date(input.now)), policy.searchDays.max)) problems.push('bound');
  if (new Date(start).getUTCMinutes() !== 0) problems.push('grid');
  if (size < policy.size.min || size > policy.size.max) problems.push('size');
  if (new Set(plan.members.map((m) => m.userId)).size !== size) problems.push('same user');

  let lowest = Infinity;
  for (const [index, member] of plan.members.entries()) {
    const request = input.requests.find((r) => r.requestId === member.requestId);
    if (!request || request.userId !== member.userId) {
      problems.push('member');
      continue;
    }
    const c = request.conditions;
    lowest = Math.min(lowest, c.skill);
    if (c.category !== plan.category) problems.push('category');
    if (member.skill !== c.skill) problems.push('declared skill');
    if (size < c.sizeMin || size > c.sizeMax) problems.push('member size');
    if (seoulDateKey(new Date(start)) < c.period.from || seoulDateKey(new Date(end - 1)) > c.period.to) problems.push('period');
    if (c.timeBand) {
      const sameDay = seoulDateKey(new Date(start)) === seoulDateKey(new Date(end));
      if (!sameDay || seoulTimeKey(new Date(start)) < c.timeBand.start || seoulTimeKey(new Date(end)) > c.timeBand.end) {
        problems.push('time band');
      }
    }
    const travel = input.travel(c.departure, plan.placeId);
    if (travel.status !== 'ok' || travel.minutes === null) {
      problems.push('travel estimate');
      continue;
    }
    if (travel.minutes > c.maxTravelMinutes || travel.minutes > policy.travelMinutes.max) problems.push('travel limit');
    if (travel.minutes !== member.travelMinutes) problems.push('travel minutes');
    const trip = { start: start - travel.minutes * MINUTE, end: end + travel.minutes * MINUTE };
    if (trip.start <= input.now) problems.push('already left');
    if (overlapsWork(request.work, trip.start, trip.end)) problems.push('work');
    // The availability summary is the free time the shared schedule reports around the round trip.
    const slack = slackAround(request.work, trip.start, trip.end, AVAILABILITY_HORIZON_MINUTES * MINUTE);
    const summary = plan.facts.availability[index];
    const freeFrom = slack.beforeMinutes === null ? null : iso(trip.start - slack.beforeMinutes * MINUTE);
    const freeUntil = slack.afterMinutes === null ? null : iso(trip.end + slack.afterMinutes * MINUTE);
    if (!summary || summary.freeFrom !== freeFrom || summary.freeUntil !== freeUntil) problems.push('availability');
    if (input.busy(member.userId).some((b) => overlap(b, trip))) problems.push('busy');
    if (request.declined.some((d) => d.placeId === plan.placeId && d.startsAt === start)) problems.push('declined');
  }
  const tier: SkillTier = lowest <= 2 ? 'beginner' : 'other';
  const assessed = input.assess(plan.placeId, plan.category, tier, start);
  if (!input.assessableStarts(plan.placeId, plan.category, start, start).includes(start)) problems.push('no forecast');
  if (assessed.verdict !== 'eligible' || assessed.score === null || assessed.score < policy.activityMinScore) {
    problems.push('weather');
  }
  if (plan.facts.assessment.tier !== tier) problems.push('tier');
  return problems;
}
