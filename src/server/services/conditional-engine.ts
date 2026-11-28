// The 조건 탐색형 matching engine (FR-05): it chooses the date, the point and the members together.
// Pure and deterministic: no database, no clock, no I/O. Everything it knows arrives in
// `EngineInput`; the matching job loads that input, runs the engine and stores each group as a
// proposal. The engine never relaxes a condition by itself: a request that cannot be grouped
// waits, and `diagnose` names why.
//
// Hard filters come first and can never be outweighed by a score:
//   same 종목 · the activity inside every member's 희망 기간 and 시간대, in the future and inside the
//   search bound · group size inside every member's 인원 range · for every member a travel
//   estimate with status `ok` within their 최대 편도 이동시간 (a missing or failed estimate is never
//   zero minutes) · the round trip [start − travel, end + travel) still ahead (nobody has to have
//   left already), clear of every work interval and of everything the member is already committed
//   to · not a candidate the member already declined or left unanswered · the 활동 가능 판정 of the
//   group's lowest 숙련도 tier `eligible` with at least the minimum 활동 가능 점수.
// 연령·성별·평점·평가로 보정된 숙련도 are not inputs: no field of `EngineInput` carries them.
//
// 종합 점수 = Σ weight × term, weights from the policy, every term 0–100:
//   조건 일치      mean over members of 100 × (preferences met ÷ preferences that apply). The
//                 preferences: the point lies in the member's 주 활동 권역 (always applies); it is
//                 the point they named (when they named one); it has the 낚시 장소 특성 they asked
//                 for (when they asked); and the 인원 they most want — the top of their own range —
//                 as (size − min) ÷ (max − min), or 1 when their min equals their max.
//   숙련도 밸런스  100 × (1 − spread ÷ widest spread): 100 when every declared 숙련도 is equal,
//                 0 at the widest spread the levels allow (three levels).
//   이동시간      mean over members of 100 × (1 − one-way minutes ÷ the member's own limit).
//   근무표 겹침    mean over members of 100 × min(free minutes before the round trip, free minutes
//                 after it, FULL_SLACK_MINUTES) ÷ FULL_SLACK_MINUTES: 100 with no work nearby,
//                 0 when the trip touches a shift.
//   활동 가능 점수 the assessment's score for the group's lowest 숙련도 tier.
// Member values are whole hundredths of a point and weights whole ten-thousandths, so every sum
// and comparison below is exact integer arithmetic: equal scores are equal, never almost equal.
//
// Ties: earlier start → smaller total travel minutes → earlier registration (ascending request
// ids, compared in order) → point id (string order).
//
// Grouping is greedy in registration order: each waiting request in turn takes the best group
// that contains it, and passes repeat until one forms nothing.
import type { WorkSchedule } from '../../shared/api.ts';
import {
  SKILL_LEVELS,
  skillTier,
  type DistrictId,
  type MarineCategoryId,
  type RegionId,
  type SkillLevel,
  type SkillTier,
  type WaitingReason,
} from '../../shared/domain.ts';
import type { ActivityAssessment, PlaceView, TravelEstimate } from '../../shared/marine.ts';
import type { ConditionalConditions, ConditionalMatchFacts, WaitingDiagnosis } from '../../shared/matching.ts';
import { workInterval, workIntervals, type Interval } from '../../shared/schedule.ts';
import { addDays, seoulDateKey, seoulInstant } from '../../shared/time.ts';

/** Free time on both sides of the round trip at which the 근무표 겹침 term is full (one rest period). */
export const FULL_SLACK_MINUTES = 480;
/** How far around the round trip the availability summary looks for the nearest work. */
export const AVAILABILITY_HORIZON_MINUTES = 1440;

const MINUTE = 60_000;
/** Term values are integers in hundredths of a point (0–10000). */
const POINT = 100;
const FULL_POINTS = 100 * POINT;
/** Weights are integers in ten-thousandths. */
const WEIGHT_UNIT = 10_000;
const WIDEST_SPREAD = Math.max(...SKILL_LEVELS) - Math.min(...SKILL_LEVELS);

/** One waiting 조건 탐색형 request with what the engine may know about its owner. */
export interface EngineRequest {
  /** `match_requests.id`: the registration order. */
  requestId: number;
  userId: string;
  nickname: string;
  conditions: ConditionalConditions;
  /** The owner's 근무표. Private: only the free time around a chosen activity leaves the engine. */
  work: WorkSchedule;
  /** The owner's 주 활동 권역. */
  region: RegionId;
  /** Candidates the owner declined or left unanswered; they are never proposed to them again. */
  declined: readonly { placeId: string; startsAt: number }[];
}

export type EnginePlace = Pick<PlaceView, 'id' | 'category' | 'region' | 'district' | 'trait'>;

/** The numbers the engine reads; `app.policy.matching` satisfies it. */
export interface EnginePolicy {
  searchDays: { max: number };
  slotMinutes: number;
  size: { min: number; max: number };
  activityMinutes: Record<MarineCategoryId, number>;
  travelMinutes: { max: number };
  weights: { condition: number; skillBalance: number; travel: number; schedule: number; activity: number };
  activityMinScore: number;
}

/** Everything a run knows. Instants are epoch milliseconds. */
export interface EngineInput {
  now: number;
  /** The waiting requests. Registration order is `requestId`, not the position in this list. */
  requests: readonly EngineRequest[];
  /** The 활동 포인트 of every category. */
  places: readonly EnginePlace[];
  /** Start times `from ≤ start ≤ to` at which the whole activity can be assessed at the point. */
  assessableStarts(placeId: string, category: MarineCategoryId, from: number, to: number): readonly number[];
  assess(placeId: string, category: MarineCategoryId, tier: SkillTier, startsAt: number): ActivityAssessment;
  /** One-way travel from a 출발지 to a point. */
  travel(fromDistrict: DistrictId, placeId: string): TravelEstimate;
  /** What the user is already committed to (confirmed meetings, open proposals), round trips included. */
  busy(userId: string): readonly Interval[];
  policy: EnginePolicy;
}

export interface GroupMember {
  requestId: number;
  userId: string;
  nickname: string;
  /** Declared 숙련도. */
  skill: SkillLevel;
  travelMinutes: number;
  /** The estimate `travelMinutes` comes from (status `ok`). */
  travel: TravelEstimate;
}

/** One formed group: who, where, when and the computed facts behind it. */
export interface GroupPlan {
  category: MarineCategoryId;
  placeId: string;
  /** ISO 8601 UTC. */
  startsAt: string;
  endsAt: string;
  /** In registration order. */
  members: GroupMember[];
  facts: ConditionalMatchFacts;
}

/** What two groups are ordered by. The score is the exact fraction `numerator ÷ size`. */
export interface GroupRank {
  numerator: number;
  size: number;
  startsAt: number;
  travelMinutes: number;
  /** Ascending. */
  requestIds: number[];
  placeId: string;
}

export interface EngineResult {
  /** In the order they were formed. */
  groups: GroupPlan[];
  /** Requests still waiting, in registration order. */
  waiting: number[];
}

export type HardViolation =
  | 'unknown_request'
  | 'unknown_place'
  | 'category'
  | 'same_user'
  | 'size'
  | 'off_grid'
  | 'past'
  | 'period'
  | 'travel_missing'
  | 'travel_over'
  | 'declined'
  | 'work'
  | 'busy'
  | 'weather_unknown'
  | 'weather_blocked';

export type GroupEvaluation =
  | { ok: true; plan: GroupPlan; rank: GroupRank }
  | { ok: false; violations: HardViolation[] };

type MemberViolation = Extract<
  HardViolation,
  'past' | 'period' | 'travel_missing' | 'travel_over' | 'declined' | 'work' | 'busy'
>;

/**
 * A request with everything that does not depend on the candidate worked out once. The 근무표 is
 * expanded with `workIntervals` here, and candidates are tested against those intervals with the
 * half-open rule of `overlapsWork`: asking the schedule again for each of the thousands of
 * candidates of a run would re-read the whole 근무표 every time.
 */
interface Member {
  request: EngineRequest;
  category: MarineCategoryId;
  skill: SkillLevel;
  /** The request's 인원 range inside the policy's. */
  sizeMin: number;
  sizeMax: number;
  /** The request's 최대 편도 이동시간 inside the policy's. */
  travelLimit: number;
  /** 00:00 of the first day of the 희망 기간: the origin of the start-time grid. */
  periodStart: number;
  /** Where the whole activity must lie: the 희망 기간 cut to the 시간대 and to the search bound. */
  allowed: Interval[];
  /** Work intervals around the search bound, sorted by start. */
  work: Interval[];
}

/** A member at one candidate (point, start) that passed every per-member hard filter. */
interface Fit {
  member: Member;
  estimate: TravelEstimate;
  minutes: number;
  travelPoints: number;
  schedulePoints: number;
  freeFrom: number | null;
  freeUntil: number | null;
  /** Soft preferences other than the group size: how many apply and how many the point meets. */
  preferences: number;
  met: number;
}

interface Weights {
  condition: number;
  skillBalance: number;
  travel: number;
  schedule: number;
  activity: number;
}

interface Candidate {
  place: EnginePlace;
  start: number;
  /** Ascending request id. */
  fits: Fit[];
  assessment: ActivityAssessment;
  /** Sums of the members' term values and the two group terms, in hundredths of a point. */
  sums: { condition: number; travel: number; schedule: number };
  balance: number;
  activity: number;
  rank: GroupRank;
}

interface Run {
  input: EngineInput;
  slotMs: number;
  /** Activities must end by the end of the last day of the search bound. */
  horizonEnd: number;
  weights: Weights;
  requests: Map<number, EngineRequest>;
  /** Requests worked out so far (see `memberOf`). */
  members: Map<number, Member>;
  /** The queue of a run or a search: not yet grouped, in registration order. */
  waiting: Member[];
  placesOf: Map<string, EnginePlace[]>;
  placeById: Map<string, EnginePlace>;
  travel: Map<string, TravelEstimate>;
  assessments: Map<string, ActivityAssessment>;
  starts: Map<string, number[]>;
  assessable: Map<string, boolean>;
  busy: Map<string, Interval[]>;
  checks: Map<number, Map<string, Fit | MemberViolation>>;
}

const touches = (intervals: readonly Interval[], start: number, end: number): boolean =>
  intervals.some((i) => i.start < end && i.end > start);

const contains = (windows: readonly Interval[], start: number, end: number): boolean =>
  windows.some((w) => w.start <= start && end <= w.end);

const isBeginner = (member: Member): boolean => skillTier(member.skill) === 'beginner';

const takesSize = (member: Member, size: number): boolean => member.sizeMin <= size && size <= member.sizeMax;

function integerWeight(name: string, value: number): number {
  const scaled = Math.round(value * WEIGHT_UNIT);
  if (!Number.isFinite(value) || value < 0 || Math.abs(value * WEIGHT_UNIT - scaled) > 1e-6) {
    throw new Error(`matching weight ${name}=${value} is not a non-negative multiple of ${1 / WEIGHT_UNIT}`);
  }
  return scaled;
}

function seoulMidnight(dateKey: string, what: string): number {
  const instant = seoulInstant(dateKey, '00:00');
  if (!instant) throw new Error(`${what}: "${dateKey}" is not a date`);
  return instant.getTime();
}

function prepare(request: EngineRequest, policy: EnginePolicy, now: number, horizonEnd: number): Member {
  const c = request.conditions;
  const what = `match request ${request.requestId}`;
  const periodStart = seoulMidnight(c.period.from, what);
  const lastDay = seoulMidnight(c.period.to, what);
  if (lastDay < periodStart) throw new Error(`${what}: the 희망 기간 ends before it starts`);
  const from = periodStart;
  const to = Math.min(seoulMidnight(addDays(c.period.to, 1), what), horizonEnd);

  const allowed: Interval[] = [];
  if (c.timeBand === null) {
    if (to > from) allowed.push({ start: from, end: to });
  } else {
    // A 시간대 whose end is at or before its start runs into the next day, like a night shift;
    // days already over cannot hold a future start.
    const yesterday = addDays(seoulDateKey(new Date(now)), -1);
    const dayBefore = addDays(c.period.from, -1);
    const lastDate = seoulDateKey(new Date(to));
    for (
      let date = dayBefore > yesterday ? dayBefore : yesterday;
      date <= c.period.to && date <= lastDate;
      date = addDays(date, 1)
    ) {
      const band = workInterval(date, c.timeBand.start, c.timeBand.end);
      if (!band) throw new Error(`${what}: the 시간대 is not a time range`);
      const start = Math.max(band.start, from);
      const end = Math.min(band.end, to);
      if (end > start) allowed.push({ start, end });
    }
  }

  const reach = (policy.travelMinutes.max + AVAILABILITY_HORIZON_MINUTES) * MINUTE;
  return {
    request,
    category: c.category,
    skill: c.skill,
    sizeMin: Math.max(c.sizeMin, policy.size.min),
    sizeMax: Math.min(c.sizeMax, policy.size.max),
    travelLimit: Math.min(c.maxTravelMinutes, policy.travelMinutes.max),
    periodStart,
    allowed,
    work: workIntervals(request.work, now - reach, horizonEnd + reach),
  };
}

function createRun(input: EngineInput): Run {
  const { policy, now } = input;
  if (!(policy.slotMinutes > 0)) throw new Error(`matching slotMinutes=${policy.slotMinutes} must be positive`);
  const today = seoulDateKey(new Date(now));
  const horizonEnd = seoulMidnight(addDays(today, policy.searchDays.max + 1), 'search bound');

  const requests = new Map<number, EngineRequest>();
  for (const request of input.requests) {
    if (requests.has(request.requestId)) throw new Error(`match request ${request.requestId} is listed twice`);
    requests.set(request.requestId, request);
  }
  const placesOf = new Map<string, EnginePlace[]>();
  const placeById = new Map<string, EnginePlace>();
  for (const place of [...input.places].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (placeById.has(place.id)) throw new Error(`place ${place.id} is listed twice`);
    placeById.set(place.id, place);
    const list = placesOf.get(place.category);
    if (list) list.push(place);
    else placesOf.set(place.category, [place]);
  }
  return {
    input,
    slotMs: policy.slotMinutes * MINUTE,
    horizonEnd,
    weights: {
      condition: integerWeight('condition', policy.weights.condition),
      skillBalance: integerWeight('skillBalance', policy.weights.skillBalance),
      travel: integerWeight('travel', policy.weights.travel),
      schedule: integerWeight('schedule', policy.weights.schedule),
      activity: integerWeight('activity', policy.weights.activity),
    },
    requests,
    members: new Map(),
    waiting: [],
    placesOf,
    placeById,
    travel: new Map(),
    assessments: new Map(),
    starts: new Map(),
    assessable: new Map(),
    busy: new Map(),
    checks: new Map(),
  };
}

/** The request with everything candidate-independent worked out, once per run; undefined when it is not in the input. */
function memberOf(run: Run, requestId: number): Member | undefined {
  let member = run.members.get(requestId);
  if (!member) {
    const request = run.requests.get(requestId);
    if (!request) return undefined;
    member = prepare(request, run.input.policy, run.input.now, run.horizonEnd);
    run.members.set(requestId, member);
  }
  return member;
}

/** A run whose queue holds every request of the input, in registration order. */
function createQueue(input: EngineInput): Run {
  const run = createRun(input);
  run.waiting = [...run.requests.keys()].sort((a, b) => a - b).map((id) => queued(run, id));
  return run;
}

function queued(run: Run, requestId: number): Member {
  const member = memberOf(run, requestId);
  if (!member) throw new Error(`match request ${requestId} is not in the engine input`);
  return member;
}

const activityMs = (run: Run, category: MarineCategoryId): number => run.input.policy.activityMinutes[category] * MINUTE;

function travelOf(run: Run, member: Member, place: EnginePlace): TravelEstimate {
  const from = member.request.conditions.departure;
  const key = `${from}|${place.id}`;
  let estimate = run.travel.get(key);
  if (!estimate) {
    estimate = run.input.travel(from, place.id);
    run.travel.set(key, estimate);
  }
  return estimate;
}

function assessmentOf(run: Run, place: EnginePlace, category: MarineCategoryId, tier: SkillTier, start: number): ActivityAssessment {
  const key = `${place.id}|${tier}|${start}`;
  let assessment = run.assessments.get(key);
  if (!assessment) {
    assessment = run.input.assess(place.id, category, tier, start);
    run.assessments.set(key, assessment);
  }
  return assessment;
}

/** `eligible` already includes the minimum score; the engine holds the policy's number to it as well. */
const passes = (run: Run, assessment: ActivityAssessment): boolean =>
  assessment.verdict === 'eligible' && assessment.score !== null && assessment.score >= run.input.policy.activityMinScore;

function busyOf(run: Run, userId: string): Interval[] {
  let busy = run.busy.get(userId);
  if (!busy) {
    busy = [...run.input.busy(userId)];
    run.busy.set(userId, busy);
  }
  return busy;
}

/** The start times the data layer can assess at `place` inside [from, to], on the slot grid, ascending. */
function assessableStarts(run: Run, place: EnginePlace, category: MarineCategoryId, origin: number, from: number, to: number): number[] {
  const key = `${place.id}|${origin}|${from}|${to}`;
  let starts = run.starts.get(key);
  if (!starts) {
    const unique = new Set(run.input.assessableStarts(place.id, category, from, to));
    starts = [...unique]
      .filter((s) => s >= from && s <= to && s > run.input.now && (s - origin) % run.slotMs === 0)
      .sort((a, b) => a - b);
    run.starts.set(key, starts);
  }
  return starts;
}

/** Whether the data layer can assess the whole activity at `place` from exactly `start`. */
function isAssessable(run: Run, place: EnginePlace, category: MarineCategoryId, start: number): boolean {
  const key = `${place.id}|${start}`;
  let known = run.assessable.get(key);
  if (known === undefined) {
    known = run.input.assessableStarts(place.id, category, start, start).includes(start);
    run.assessable.set(key, known);
  }
  return known;
}

/**
 * Milliseconds between `at` and the nearest work on one side, or null with none inside the
 * horizon — `slackAround` of shared/schedule.ts on the intervals worked out once per request.
 */
function gap(work: readonly Interval[], at: number, side: 'before' | 'after'): number | null {
  let nearest: number | null = null;
  for (const interval of work) {
    const distance = side === 'before' ? at - interval.end : interval.start - at;
    if (distance >= 0 && (nearest === null || distance < nearest)) nearest = distance;
  }
  return nearest !== null && nearest < AVAILABILITY_HORIZON_MINUTES * MINUTE ? nearest : null;
}

/** The per-member hard filters at one candidate, in a fixed order; the first one broken is returned. */
function checkMember(run: Run, member: Member, place: EnginePlace, start: number): Fit | MemberViolation {
  const end = start + activityMs(run, member.category);
  if (start <= run.input.now) return 'past';
  if (!contains(member.allowed, start, end)) return 'period';

  const estimate = travelOf(run, member, place);
  const minutes = estimate.minutes;
  // A missing or failed estimate is never zero minutes.
  if (estimate.status !== 'ok' || minutes === null || !Number.isFinite(minutes) || minutes < 0) return 'travel_missing';
  if (minutes > member.travelLimit) return 'travel_over';

  if (member.request.declined.some((d) => d.placeId === place.id && d.startsAt === start)) return 'declined';
  const leave = start - minutes * MINUTE;
  const back = end + minutes * MINUTE;
  // The member would have had to leave already.
  if (leave <= run.input.now) return 'past';
  if (touches(member.work, leave, back)) return 'work';
  if (touches(busyOf(run, member.request.userId), leave, back)) return 'busy';

  const before = gap(member.work, leave, 'before');
  const after = gap(member.work, back, 'after');
  const full = FULL_SLACK_MINUTES * MINUTE;
  const slack = Math.min(before ?? full, after ?? full, full);
  const c = member.request.conditions;
  let preferences = 1;
  let met = place.region === member.request.region ? 1 : 0;
  if (c.preferredPlaceId !== null) {
    preferences += 1;
    if (c.preferredPlaceId === place.id) met += 1;
  }
  if (c.fishingTrait !== null) {
    preferences += 1;
    if (c.fishingTrait === place.trait) met += 1;
  }
  return {
    member,
    estimate,
    minutes,
    travelPoints: member.travelLimit > 0 ? Math.round(FULL_POINTS * (1 - minutes / member.travelLimit)) : FULL_POINTS,
    schedulePoints: Math.round((FULL_POINTS * slack) / full),
    freeFrom: before === null ? null : leave - before,
    freeUntil: after === null ? null : back + after,
    preferences,
    met,
  };
}

function check(run: Run, member: Member, place: EnginePlace, start: number): Fit | MemberViolation {
  let cache = run.checks.get(member.request.requestId);
  if (!cache) {
    cache = new Map();
    run.checks.set(member.request.requestId, cache);
  }
  const key = `${place.id}|${start}`;
  let result = cache.get(key);
  if (result === undefined) {
    result = checkMember(run, member, place, start);
    cache.set(key, result);
  }
  return result;
}

/** 조건 일치 of one member in a group of `size`, in hundredths of a point. */
function conditionPoints(fit: Fit, size: number): number {
  const { sizeMin, sizeMax } = fit.member;
  const sizeFit = sizeMax === sizeMin ? 1 : (size - sizeMin) / (sizeMax - sizeMin);
  return Math.round((FULL_POINTS * (fit.met + sizeFit)) / (fit.preferences + 1));
}

/** The part of the score one member adds to a group of `size`, whoever else is in it. */
const memberValue = (weights: Weights, fit: Fit, size: number): number =>
  weights.condition * conditionPoints(fit, size) + weights.travel * fit.travelPoints + weights.schedule * fit.schedulePoints;

/**
 * Orders two groups: negative when `a` comes first. Higher score, then earlier start, smaller total
 * travel, earlier registration and finally the point id.
 */
export function compareRank(a: GroupRank, b: GroupRank): number {
  const score = b.numerator * a.size - a.numerator * b.size;
  if (score !== 0) return score;
  if (a.startsAt !== b.startsAt) return a.startsAt - b.startsAt;
  if (a.travelMinutes !== b.travelMinutes) return a.travelMinutes - b.travelMinutes;
  const shared = Math.min(a.requestIds.length, b.requestIds.length);
  for (let i = 0; i < shared; i += 1) {
    const difference = a.requestIds[i]! - b.requestIds[i]!;
    if (difference !== 0) return difference;
  }
  if (a.requestIds.length !== b.requestIds.length) return a.requestIds.length - b.requestIds.length;
  return a.placeId < b.placeId ? -1 : a.placeId > b.placeId ? 1 : 0;
}

function candidate(run: Run, place: EnginePlace, start: number, members: readonly Fit[], assessment: ActivityAssessment): Candidate {
  if (assessment.score === null) throw new Error('an eligible assessment has a score');
  const fits = [...members].sort((a, b) => a.member.request.requestId - b.member.request.requestId);
  const size = fits.length;
  const skills = fits.map((f) => f.member.skill);
  const spread = Math.max(...skills) - Math.min(...skills);
  const balance = WIDEST_SPREAD > 0 ? Math.round((FULL_POINTS * (WIDEST_SPREAD - spread)) / WIDEST_SPREAD) : FULL_POINTS;
  const activity = Math.round(assessment.score * POINT);
  const sums = { condition: 0, travel: 0, schedule: 0 };
  let travelMinutes = 0;
  for (const fit of fits) {
    sums.condition += conditionPoints(fit, size);
    sums.travel += fit.travelPoints;
    sums.schedule += fit.schedulePoints;
    travelMinutes += fit.minutes;
  }
  const w = run.weights;
  return {
    place,
    start,
    fits,
    assessment,
    sums,
    balance,
    activity,
    rank: {
      numerator:
        w.condition * sums.condition +
        w.travel * sums.travel +
        w.schedule * sums.schedule +
        size * (w.skillBalance * balance + w.activity * activity),
      size,
      startsAt: start,
      travelMinutes,
      requestIds: fits.map((f) => f.member.request.requestId),
      placeId: place.id,
    },
  };
}

function toPlan(run: Run, chosen: Candidate): GroupPlan {
  const { fits, rank } = chosen;
  const size = rank.size;
  const category = fits[0]!.member.category;
  const skills = fits.map((f) => f.member.skill);
  const min = Math.min(...skills);
  const max = Math.max(...skills);
  const iso = (instant: number | null): string | null => (instant === null ? null : new Date(instant).toISOString());
  return {
    category,
    placeId: chosen.place.id,
    startsAt: new Date(chosen.start).toISOString(),
    endsAt: new Date(chosen.start + activityMs(run, category)).toISOString(),
    members: fits.map((f) => ({
      requestId: f.member.request.requestId,
      userId: f.member.request.userId,
      nickname: f.member.request.nickname,
      skill: f.member.skill,
      travelMinutes: f.minutes,
      travel: f.estimate,
    })),
    facts: {
      kind: 'conditional',
      // Reported to two decimals; the ranking itself uses the exact sums.
      score: {
        condition: Math.round(chosen.sums.condition / size) / POINT,
        skillBalance: chosen.balance / POINT,
        travel: Math.round(chosen.sums.travel / size) / POINT,
        schedule: Math.round(chosen.sums.schedule / size) / POINT,
        activity: chosen.activity / POINT,
        total: Math.round(rank.numerator / (size * WEIGHT_UNIT)) / POINT,
      },
      availability: fits.map((f) => ({
        nickname: f.member.request.nickname,
        freeFrom: iso(f.freeFrom),
        freeUntil: iso(f.freeUntil),
      })),
      travel: fits.map((f) => ({
        nickname: f.member.request.nickname,
        minutes: f.minutes,
        origin: f.estimate.origin,
        provider: f.estimate.provider,
        fetchedAt: f.estimate.fetchedAt,
      })),
      skill: { min, max, spread: max - min },
      assessment: chosen.assessment,
    },
  };
}

/** The start times `anchor` may take: inside its 희망 기간, in the future and inside the search bound. */
function searchWindow(run: Run, anchor: Member): { from: number; to: number } | null {
  const last = anchor.allowed.at(-1);
  if (!last) return null;
  const from = Math.max(anchor.periodStart, run.input.now);
  const to = last.end - activityMs(run, anchor.category);
  return to >= from ? { from, to } : null;
}

/** Waiting requests that could share a group with `anchor`: same 종목, one (the earliest) per other user. */
function partnersOf(run: Run, anchor: Member): Member[] {
  const users = new Set([anchor.request.userId]);
  const partners: Member[] = [];
  for (const member of run.waiting) {
    if (member.category !== anchor.category || users.has(member.request.userId)) continue;
    users.add(member.request.userId);
    partners.push(member);
  }
  return partners;
}

/**
 * The best group that contains `anchor`, over every (point, start) candidate of its 희망 기간.
 *
 * At one candidate and one group size, a member's value does not depend on who else is in the
 * group; only 숙련도 밸런스 and the tier of the 판정 do, and both are fixed by the range of 숙련도 in
 * the group. So for each range around the anchor's 숙련도 the best group is the anchor plus the
 * highest-valued partners inside the range (ties: shorter travel, then earlier registration —
 * the same order the final tie-break uses), once as they come and once with a 초보 member forced
 * in when none came, because the 초보 판정 can pass where the 그 외 판정 does not. Comparing those
 * groups finds the same group as comparing every subset.
 */
function search(run: Run, anchor: Member): Candidate | null {
  const window = searchWindow(run, anchor);
  if (!window) return null;
  const category = anchor.category;
  const partners = partnersOf(run, anchor);
  const anchorIsBeginner = isBeginner(anchor);
  let best: Candidate | null = null;

  for (const place of run.placesOf.get(category) ?? []) {
    for (const start of assessableStarts(run, place, category, anchor.periodStart, window.from, window.to)) {
      const own = check(run, anchor, place, start);
      if (typeof own === 'string') continue;
      // Without a passing 판정 for a tier the group could have, nobody needs to be looked at.
      const tiers: SkillTier[] = anchorIsBeginner ? ['beginner'] : ['beginner', 'other'];
      if (!tiers.some((tier) => passes(run, assessmentOf(run, place, category, tier, start)))) continue;
      const consider = (others: readonly Fit[]): void => {
        const group = [own, ...others];
        const tier: SkillTier = group.some((f) => isBeginner(f.member)) ? 'beginner' : 'other';
        const assessment = assessmentOf(run, place, category, tier, start);
        if (!passes(run, assessment)) return;
        const found = candidate(run, place, start, group, assessment);
        if (!best || compareRank(found.rank, best.rank) < 0) best = found;
      };

      const fits: Fit[] = [];
      for (const partner of partners) {
        const fit = check(run, partner, place, start);
        if (typeof fit !== 'string') fits.push(fit);
      }
      for (let size = anchor.sizeMin; size <= anchor.sizeMax; size += 1) {
        const valued = fits
          .filter((f) => takesSize(f.member, size))
          .map((fit) => ({ fit, value: memberValue(run.weights, fit, size) }))
          .sort(
            (a, b) =>
              b.value - a.value ||
              a.fit.minutes - b.fit.minutes ||
              a.fit.member.request.requestId - b.fit.member.request.requestId,
          )
          .map((v) => v.fit);
        if (valued.length < size - 1) continue;
        for (const lowest of SKILL_LEVELS) {
          if (lowest > anchor.skill) continue;
          for (const highest of SKILL_LEVELS) {
            if (highest < anchor.skill) continue;
            const inRange = valued.filter((f) => f.member.skill >= lowest && f.member.skill <= highest);
            if (inRange.length < size - 1) continue;
            const top = inRange.slice(0, size - 1);
            consider(top);
            if (anchorIsBeginner || top.some((f) => isBeginner(f.member))) continue;
            const beginner = inRange.find((f) => isBeginner(f.member));
            if (beginner) consider([...top.slice(0, size - 2), beginner]);
          }
        }
      }
    }
  }
  return best;
}

/** Takes the group's members out of the queue and blocks their round trips for the rest of the run. */
function commit(run: Run, chosen: Candidate): void {
  const end = chosen.start + activityMs(run, chosen.fits[0]!.member.category);
  const grouped = new Set(chosen.rank.requestIds);
  run.waiting = run.waiting.filter((m) => !grouped.has(m.request.requestId));
  for (const fit of chosen.fits) {
    const userId = fit.member.request.userId;
    busyOf(run, userId).push({ start: chosen.start - fit.minutes * MINUTE, end: end + fit.minutes * MINUTE });
    // The user's other requests were checked against the old commitments.
    for (const member of run.waiting) {
      if (member.request.userId === userId) run.checks.delete(member.request.requestId);
    }
  }
}

/**
 * Forms groups greedily: in registration order every waiting request takes the best group that
 * contains it; passes repeat until one forms nothing. Nobody is placed in two groups, and a user
 * with several requests is never given overlapping round trips.
 */
export function runEngine(input: EngineInput): EngineResult {
  const run = createQueue(input);
  const groups: GroupPlan[] = [];
  for (let formed = true; formed; ) {
    formed = false;
    for (const anchor of [...run.waiting]) {
      if (!run.waiting.includes(anchor)) continue;
      const best = search(run, anchor);
      if (!best) continue;
      groups.push(toPlan(run, best));
      commit(run, best);
      formed = true;
    }
  }
  return { groups, waiting: run.waiting.map((m) => m.request.requestId) };
}

/** The best group the request could take right now, or null. Changes nothing. */
export function findGroup(input: EngineInput, requestId: number): GroupPlan | null {
  const run = createQueue(input);
  const best = search(run, queued(run, requestId));
  return best ? toPlan(run, best) : null;
}

/**
 * Checks concrete groups — these requests at this point and start — against every hard filter and,
 * when one passes, scores it. All plans given to one evaluator are judged on the same input: the
 * audit of stored plans against fresh data (before a deposit, after a data refresh).
 */
export function groupEvaluator(input: EngineInput): (requestIds: readonly number[], placeId: string, startsAt: number) => GroupEvaluation {
  const run = createRun(input);
  return (requestIds, placeId, startsAt) => evaluate(run, requestIds, placeId, startsAt);
}

/** `groupEvaluator` for a single plan. */
export const evaluateGroup = (input: EngineInput, requestIds: readonly number[], placeId: string, startsAt: number): GroupEvaluation =>
  groupEvaluator(input)(requestIds, placeId, startsAt);

function evaluate(run: Run, requestIds: readonly number[], placeId: string, startsAt: number): GroupEvaluation {
  const violations = new Set<HardViolation>();
  const fail = (): GroupEvaluation => ({ ok: false, violations: [...violations] });

  // A plan that does not even name one set of people at one point of their 종목 is not checked further.
  const members: Member[] = [];
  for (const id of requestIds) {
    const member = memberOf(run, id);
    if (member) members.push(member);
    else violations.add('unknown_request');
  }
  const place = run.placeById.get(placeId);
  if (!place) violations.add('unknown_place');
  const first = members[0];
  if (!first) violations.add('size');
  if (!place || !first || violations.size > 0) return fail();
  const category = first.category;
  if (members.some((m) => m.category !== category) || place.category !== category) violations.add('category');
  if (new Set(members.map((m) => m.request.userId)).size !== members.length) violations.add('same_user');
  if (violations.size > 0) return fail();

  const size = members.length;
  const { policy } = run.input;
  if (size < policy.size.min || size > policy.size.max || members.some((m) => !takesSize(m, size))) violations.add('size');
  if ((startsAt - first.periodStart) % run.slotMs !== 0) violations.add('off_grid');
  const fits: Fit[] = [];
  for (const member of members) {
    const result = check(run, member, place, startsAt);
    if (typeof result === 'string') violations.add(result);
    else fits.push(result);
  }
  const tier: SkillTier = members.some(isBeginner) ? 'beginner' : 'other';
  const assessment = assessmentOf(run, place, category, tier, startsAt);
  if (!isAssessable(run, place, category, startsAt) || assessment.verdict === 'unknown') {
    violations.add('weather_unknown');
  } else if (!passes(run, assessment)) {
    violations.add('weather_blocked');
  }
  if (violations.size > 0) return fail();

  const chosen = candidate(run, place, startsAt, fits, assessment);
  return { ok: true, plan: toPlan(run, chosen), rank: chosen.rank };
}

/** Whether some group size the anchor accepts can be filled from `members` (the anchor included). */
const formable = (anchor: Member, members: readonly Member[]): boolean => {
  for (let size = anchor.sizeMin; size <= anchor.sizeMax; size += 1) {
    if (members.filter((m) => takesSize(m, size)).length >= size) return true;
  }
  return false;
};

/** Whether such a group can also hold a 초보 member (the anchor, or one of `members`). */
const formableWithBeginner = (anchor: Member, members: readonly Member[]): boolean => {
  for (let size = anchor.sizeMin; size <= anchor.sizeMax; size += 1) {
    const takers = members.filter((m) => takesSize(m, size));
    if (takers.length >= size && (isBeginner(anchor) || takers.some(isBeginner))) return true;
  }
  return false;
};

/**
 * How far a member gets at one candidate: 0 not free for the activity itself, 1 free, 2 with a
 * travel estimate, 3 within the travel limit, 4 with the round trip clear as well (every
 * per-member hard filter passed).
 */
function reach(run: Run, member: Member, place: EnginePlace, start: number): 0 | 1 | 2 | 3 | 4 {
  const end = start + activityMs(run, member.category);
  if (start <= run.input.now || !contains(member.allowed, start, end)) return 0;
  if (touches(member.work, start, end) || touches(busyOf(run, member.request.userId), start, end)) return 0;
  const result = check(run, member, place, start);
  if (typeof result !== 'string') return 4;
  return result === 'travel_missing' ? 1 : result === 'travel_over' ? 2 : 3;
}

/**
 * Names why a request still waits, as one reason with the counts behind it: the first check, in
 * the order people → free time → travel estimate → travel limit → round trip → 판정 자료 → 판정,
 * that no (start, point) candidate gets a whole group through. The reason is null exactly when
 * `findGroup` would form a group. Nothing is relaxed and nothing is changed.
 */
export function diagnose(requestId: number, input: EngineInput): WaitingDiagnosis {
  const run = createQueue(input);
  const anchor = queued(run, requestId);
  const category = anchor.category;
  const sizes = (m: Member): boolean => m.sizeMin <= anchor.sizeMax && anchor.sizeMin <= m.sizeMax;
  const pool = [anchor, ...partnersOf(run, anchor).filter(sizes)];
  const candidates = { free: 0, travelKnown: 0, inRange: 0, tripFree: 0, assessed: 0, eligible: 0 };
  const result = (reason: WaitingReason | null): WaitingDiagnosis => ({
    reason,
    needed: anchor.sizeMin,
    compatible: pool.length,
    candidates,
  });
  if (!formable(anchor, pool)) return result('not_enough_people');
  const places = run.placesOf.get(category) ?? [];
  if (places.length === 0) return result('out_of_travel_range');

  const window = searchWindow(run, anchor);
  const steps = ['free', 'travelKnown', 'inRange', 'tripFree'] as const;
  if (window) {
    const first = anchor.periodStart + Math.ceil((window.from - anchor.periodStart) / run.slotMs) * run.slotMs;
    for (const place of places) {
      const assessable = new Set(assessableStarts(run, place, category, anchor.periodStart, window.from, window.to));
      for (let start = first; start <= window.to; start += run.slotMs) {
        const reached = pool.map((m) => reach(run, m, place, start));
        let through: Member[] = [];
        let passed = 0;
        for (const [index, step] of steps.entries()) {
          const level = index + 1;
          through = pool.filter((_, i) => reached[i]! >= level);
          if (reached[0]! < level || !formable(anchor, through)) break;
          candidates[step] += 1;
          passed = level;
        }
        if (passed < steps.length) continue;

        const verdict = (tier: SkillTier, test: (a: ActivityAssessment) => boolean): boolean =>
          assessable.has(start) && test(assessmentOf(run, place, category, tier, start));
        const mixed = formableWithBeginner(anchor, through);
        const plain = !isBeginner(anchor) && formable(anchor, through.filter((m) => !isBeginner(m)));
        const known = (a: ActivityAssessment): boolean => a.verdict !== 'unknown';
        const eligible = (a: ActivityAssessment): boolean => passes(run, a);
        if ((mixed && verdict('beginner', known)) || (plain && verdict('other', known))) candidates.assessed += 1;
        if ((mixed && verdict('beginner', eligible)) || (plain && verdict('other', eligible))) candidates.eligible += 1;
      }
    }
  }
  if (candidates.free === 0) return result('schedule_conflict');
  if (candidates.travelKnown === 0) return result('no_travel_data');
  if (candidates.inRange === 0) return result('out_of_travel_range');
  if (candidates.tripFree === 0) return result('schedule_conflict');
  if (candidates.assessed === 0) return result('no_weather_data');
  if (candidates.eligible === 0) return result('weather_unfit');
  return result(null);
}
