// The matching engine (FR-05): a deterministic, explainable computation with no I/O.
// Hard conditions filter groups; a weighted score ranks the feasible ones. matching.ts loads the
// pool from the database and commits the groups this module plans.
import {
  categoryOf,
  type CategoryId,
  type DistrictId,
  type Gender,
  type GenderMix,
  type WaitingReason,
} from '../../shared/domain.ts';

export interface Interval {
  start: number;
  end: number;
}

/** A waiting request together with the owner's data the engine needs. */
export interface Candidate {
  /** Registration order. */
  requestId: number;
  userId: string;
  nickname: string;
  category: CategoryId;
  offline: boolean;
  /** Sorted, non-overlapping availability (ms since epoch). */
  windows: readonly Interval[];
  age: number;
  gender: Gender;
  /** Effective 숙련도. */
  skill: number;
  /** Effective manner rating. */
  manner: number;
  punctuality?: number;
  declaredSkill?: number;
  ageMin: number;
  ageMax: number;
  ageRequired: boolean;
  genderMix: GenderMix;
  genderRequired: boolean;
  skillRequired: boolean;
  sizeMin: number;
  sizeMax: number;
  /** Offline requests only (null for online). */
  departure: DistrictId | null;
  maxTravelMinutes: number | null;
  maxExtraCostKrw: number | null;
}

export interface Venue {
  id: string;
  name: string;
  category: CategoryId;
  district: DistrictId;
  costKrw: number;
}

export interface ScoreWeights {
  punctuality?: number;
  skill: number;
  manner: number;
  travel: number;
  age: number;
  time: number;
  gender: number;
}

export interface EngineContext {
  now: number;
  venues: readonly Venue[];
  travel(from: DistrictId, to: DistrictId): number;
  meetingMinutes: Readonly<Record<CategoryId, number>>;
  weights: ScoreWeights;
  candidateLimit: number;
  travelScoreMinutes: number;
  ageScoreYears: number;
  limits: { sizeMin: number; sizeMax: number; travelMax: number };
}

/** Condition dimensions the diagnosis relaxes one at a time to name the blocking one. */
export type Dimension = 'time' | 'hard' | 'travel' | 'cost';
type Relax = ReadonlySet<Dimension>;
const STRICT: Relax = new Set();

export interface GroupPlan {
  /** In registration order. */
  members: Candidate[];
  /** The common availability window the meeting sits in (null only in a time-relaxed diagnosis). */
  window: Interval | null;
  /** The meeting: from the latest window start inside the common overlap, for the category's duration. */
  slot: Interval | null;
  venue: Venue | null;
  /** 샘플 이동시간 of each member to the venue, aligned with `members` (offline). */
  travel: number[] | null;
  score: number;
}

const MINUTE = 60_000;
const EPSILON = 1e-9;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const durationMs = (ctx: EngineContext, category: CategoryId) => ctx.meetingMinutes[category] * MINUTE;

// ---------- Time ----------

/** Sorts and merges overlapping or touching intervals. */
export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [];
  for (const i of sorted) {
    const last = merged.at(-1);
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else merged.push({ ...i });
  }
  return merged;
}

function intersect(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a[i] as Interval;
    const y = b[j] as Interval;
    const start = Math.max(x.start, y.start);
    const end = Math.min(x.end, y.end);
    if (start < end) out.push({ start, end });
    if (x.end < y.end) i += 1;
    else j += 1;
  }
  return out;
}

/** Intervals that can still contain a meeting of `duration` starting no earlier than now. */
const viable = (intervals: readonly Interval[], duration: number, now: number) =>
  intervals.filter((i) => i.end - Math.max(i.start, now) >= duration);

/**
 * The earliest common window that starts in the future and fits the duration. The meeting starts
 * at that window's start — the latest window start among the members — and lasts `duration`.
 */
function slotIn(
  common: readonly Interval[],
  duration: number,
  now: number,
): { window: Interval; slot: Interval } | null {
  const window = common.find((i) => i.start >= now && i.end - i.start >= duration);
  return window ? { window, slot: { start: window.start, end: window.start + duration } } : null;
}

// ---------- Hard conditions ----------

/** `x`'s 필수 conditions about another member `y`. */
function accepts(x: Candidate, y: Candidate): boolean {
  if (x.ageRequired && (y.age < x.ageMin || y.age > x.ageMax)) return false;
  if (x.genderRequired && x.genderMix === 'same' && y.gender !== x.gender) return false;
  if (x.skillRequired && Math.abs(y.skill - x.skill) > 1) return false;
  return true;
}

/** 혼성 균형: the numbers of women and men differ by at most one. */
function genderBalanced(members: readonly Candidate[]): boolean {
  const women = members.filter((m) => m.gender === 'female').length;
  return Math.abs(women - (members.length - women)) <= 1;
}

/** The fields of a request that decide which venues it can reach. */
export type VenueLimits = Pick<
  Candidate,
  'requestId' | 'category' | 'departure' | 'maxTravelMinutes' | 'maxExtraCostKrw'
>;

function offlineLimits(m: VenueLimits): { departure: DistrictId; maxTravel: number; maxCost: number } {
  if (m.departure === null || m.maxTravelMinutes === null || m.maxExtraCostKrw === null) {
    throw new Error(`offline request ${m.requestId} has no departure, travel range or cost cap`);
  }
  return { departure: m.departure, maxTravel: m.maxTravelMinutes, maxCost: m.maxExtraCostKrw };
}

export interface RankedVenue {
  venue: Venue;
  /** 샘플 이동시간 of each member, aligned with the members. */
  travel: number[];
  /** The longest of them. */
  worst: number;
}

/**
 * Every feasible sample venue (inside every member's travel range and cost cap), best first:
 * smallest worst-case member travel time, then lower cost, then name.
 */
export function rankVenues(
  members: readonly VenueLimits[],
  ctx: Pick<EngineContext, 'venues' | 'travel'>,
  relax: Relax = STRICT,
): RankedVenue[] {
  const limits = members.map(offlineLimits);
  const ranked: RankedVenue[] = [];
  for (const venue of ctx.venues) {
    if (venue.category !== members[0]?.category) continue;
    const travel = limits.map((l) => ctx.travel(l.departure, venue.district));
    if (!relax.has('travel') && limits.some((l, i) => (travel[i] as number) > l.maxTravel)) continue;
    if (!relax.has('cost') && limits.some((l) => venue.costKrw > l.maxCost)) continue;
    ranked.push({ venue, travel, worst: Math.max(...travel) });
  }
  return ranked.sort(
    (a, b) =>
      a.worst - b.worst ||
      a.venue.costKrw - b.venue.costKrw ||
      (a.venue.name < b.venue.name ? -1 : a.venue.name > b.venue.name ? 1 : 0),
  );
}

/** The best feasible venue (see `rankVenues`), or null when none lies inside every member's limits. */
function chooseVenue(
  members: readonly Candidate[],
  ctx: EngineContext,
  relax: Relax,
): { venue: Venue; travel: number[] } | null {
  const best = rankVenues(members, ctx, relax)[0];
  return best ? { venue: best.venue, travel: best.travel } : null;
}

// ---------- Score ----------

function ageFit(x: Candidate, y: Candidate, ctx: EngineContext): number {
  const distance = y.age < x.ageMin ? x.ageMin - y.age : y.age > x.ageMax ? y.age - x.ageMax : 0;
  return clamp01(1 - distance / ctx.ageScoreYears);
}

function genderFit(x: Candidate, members: readonly Candidate[]): number {
  if (x.genderMix === 'same') return members.every((m) => m.gender === x.gender) ? 1 : 0;
  if (x.genderMix === 'mixed') return genderBalanced(members) ? 1 : 0;
  return 1;
}

const mean = (values: readonly number[]) =>
  values.length === 0 ? 1 : values.reduce((a, b) => a + b, 0) / values.length;

/**
 * Group score in [0, 1]: weighted skill closeness, effective manner, worst-case travel (offline),
 * closeness to each member's preferred age range, length of the common window and 성별 구성 preference.
 */
export function scoreGroup(
  members: readonly Candidate[],
  window: Interval | null,
  travel: readonly number[] | null,
  ctx: EngineContext,
): number {
  const w = ctx.weights;
  const skills = members.map((m) => m.skill);
  const ageFits = members.flatMap((x) => members.filter((y) => y !== x).map((y) => ageFit(x, y, ctx)));
  const first = members[0] as Candidate;
  const duration = durationMs(ctx, first.category);
  const parts: [number, number][] = [
    [w.skill, clamp01(1 - (Math.max(...skills) - Math.min(...skills)) / 3)],
    [w.manner, clamp01((mean(members.map((m) => m.manner)) - 1) / 4)],
    [w.punctuality ?? 0, clamp01((mean(members.map((m) => m.punctuality ?? 3)) - 1) / 4)],
    [w.age, mean(ageFits)],
    [w.time, window ? clamp01((window.end - window.start) / (2 * duration)) : 0],
    [w.gender, mean(members.map((x) => genderFit(x, members)))],
  ];
  if (first.offline) parts.push([w.travel, travel ? clamp01(1 - Math.max(...travel) / ctx.travelScoreMinutes) : 0]);
  const total = parts.reduce((sum, [weight]) => sum + weight, 0);
  return parts.reduce((sum, [weight, value]) => sum + weight * value, 0) / total;
}

// ---------- Group search ----------

/** Pairwise compatibility on every dimension not relaxed, with the pair's score for ranking. */
function pairScore(a: Candidate, b: Candidate, ctx: EngineContext, relax: Relax): number | null {
  if (a.userId === b.userId || a.category !== b.category) return null;
  if (Math.max(a.sizeMin, b.sizeMin) > Math.min(a.sizeMax, b.sizeMax)) return null;
  let window: Interval | null = null;
  if (!relax.has('time')) {
    const slot = slotIn(intersect(a.windows, b.windows), durationMs(ctx, a.category), ctx.now);
    if (!slot) return null;
    window = slot.window;
  }
  if (!relax.has('hard') && !(accepts(a, b) && accepts(b, a))) return null;
  let travel: number[] | null = null;
  if (a.offline) {
    const venue = chooseVenue([a, b], ctx, relax);
    if (!venue) return null;
    travel = venue.travel;
  }
  return scoreGroup([a, b], window, travel, ctx);
}

function evaluate(
  chosen: readonly Candidate[],
  common: readonly Interval[] | null,
  ctx: EngineContext,
  relax: Relax,
): GroupPlan | null {
  const n = chosen.length;
  if (chosen.some((m) => n < m.sizeMin || n > m.sizeMax)) return null;
  if (!relax.has('hard') && chosen.some((m) => m.genderRequired && m.genderMix === 'mixed') && !genderBalanced(chosen))
    return null;
  const members = [...chosen].sort((a, b) => a.requestId - b.requestId);
  const first = members[0] as Candidate;
  let window: Interval | null = null;
  let slot: Interval | null = null;
  if (common) {
    const found = slotIn(common, durationMs(ctx, first.category), ctx.now);
    if (!found) return null;
    ({ window, slot } = found);
  }
  let venue: Venue | null = null;
  let travel: number[] | null = null;
  if (first.offline) {
    const chosenVenue = chooseVenue(members, ctx, relax);
    if (!chosenVenue) return null;
    ({ venue, travel } = chosenVenue);
  }
  return { members, window, slot, venue, travel, score: scoreGroup(members, window, travel, ctx) };
}

/** Higher score; then the larger group; then the earlier registrations. */
function better(plan: GroupPlan, best: GroupPlan | null): boolean {
  if (!best) return true;
  if (Math.abs(plan.score - best.score) > EPSILON) return plan.score > best.score;
  if (plan.members.length !== best.members.length) return plan.members.length > best.members.length;
  for (let i = 0; i < plan.members.length; i += 1) {
    const diff = (plan.members[i] as Candidate).requestId - (best.members[i] as Candidate).requestId;
    if (diff !== 0) return diff < 0;
  }
  return false;
}

/**
 * The highest-scoring feasible group containing `anchor`, drawn from `pool` (other waiting requests
 * of any category; only compatible ones are used). The search is bounded to the anchor's
 * `candidateLimit` best-scoring compatible partners.
 */
export function findBestGroup(
  anchor: Candidate,
  pool: readonly Candidate[],
  ctx: EngineContext,
  relax: Relax = STRICT,
): GroupPlan | null {
  const memo = new Map<string, number | null>();
  const pair = (a: Candidate, b: Candidate): number | null => {
    const key = a.requestId < b.requestId ? `${a.requestId}:${b.requestId}` : `${b.requestId}:${a.requestId}`;
    if (!memo.has(key)) memo.set(key, pairScore(a, b, ctx, relax));
    return memo.get(key) ?? null;
  };
  const ranked = pool
    .filter((c) => c.requestId !== anchor.requestId)
    .map((c) => ({ c, score: pair(anchor, c) }))
    .filter((x): x is { c: Candidate; score: number } => x.score !== null)
    .sort((x, y) => y.score - x.score || x.c.requestId - y.c.requestId)
    .slice(0, ctx.candidateLimit)
    .map((x) => x.c);

  const duration = durationMs(ctx, anchor.category);
  const chosen: Candidate[] = [anchor];
  let best: GroupPlan | null = null;
  const visit = (from: number, common: readonly Interval[] | null, minSize: number, maxSize: number): void => {
    if (chosen.length >= 2 && chosen.length >= minSize) {
      const plan = evaluate(chosen, common, ctx, relax);
      if (plan && better(plan, best)) best = plan;
    }
    if (chosen.length >= maxSize) return;
    for (let i = from; i < ranked.length; i += 1) {
      const c = ranked[i] as Candidate;
      const nextMin = Math.max(minSize, c.sizeMin);
      const nextMax = Math.min(maxSize, c.sizeMax);
      if (nextMin > nextMax || chosen.length + 1 + (ranked.length - i - 1) < nextMin) continue;
      if (!chosen.every((m, k) => k === 0 || pair(m, c) !== null)) continue;
      let next: Interval[] | null = null;
      if (common) {
        next = viable(intersect(common, c.windows), duration, ctx.now);
        if (next.length === 0) continue;
      }
      chosen.push(c);
      visit(i + 1, next, nextMin, nextMax);
      chosen.pop();
    }
  };
  visit(0, relax.has('time') ? null : viable(anchor.windows, duration, ctx.now), anchor.sizeMin, anchor.sizeMax);
  return best;
}

/** What committing a plan did: nothing failed, or these members' escrow could not be held. */
export type CommitResult = { ok: true } | { ok: false; failedUserIds: readonly string[] };

/**
 * Processes waiting requests in registration order; for each, forms the best group containing it.
 * When a group's escrow fails, its short members leave the pool and the same request is tried
 * again with the rest. Passes repeat until one forms nothing, so afterwards no remaining request
 * can form a group with the remaining pool.
 */
export function runEngine(
  pool: readonly Candidate[],
  ctx: EngineContext,
  commit: (plan: GroupPlan) => CommitResult,
): void {
  const waiting = new Map([...pool].sort((a, b) => a.requestId - b.requestId).map((c) => [c.requestId, c]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const anchor of [...waiting.values()]) {
      while (waiting.has(anchor.requestId)) {
        const plan = findBestGroup(anchor, [...waiting.values()], ctx);
        if (!plan) break;
        changed = true;
        const result = commit(plan);
        const leaving = result.ok ? plan.members : plan.members.filter((m) => result.failedUserIds.includes(m.userId));
        if (leaving.length === 0) throw new Error('a failed escrow must name at least one member of the group');
        for (const m of leaving) waiting.delete(m.requestId);
      }
    }
  }
}

// ---------- Teams ----------

export interface TeamSplit {
  /** Team (1 or 2) of each member, aligned with the input. */
  teams: (1 | 2)[];
  sums: [number, number];
  diff: number;
}

/** Splits a team-sport group into two halves with the smallest difference in summed effective skill. */
export function splitTeams(members: readonly Candidate[]): TeamSplit {
  const n = members.length;
  const half = Math.floor(n / 2);
  const total = members.reduce((sum, m) => sum + m.skill, 0);
  let best: { mask: number; sum: number; diff: number } | null = null;
  for (let mask = 0; mask < 1 << n; mask += 1) {
    let count = 0;
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      if (mask & (1 << i)) {
        count += 1;
        sum += (members[i] as Candidate).skill;
      }
    }
    if (count !== n - half) continue; // team 1 takes the larger half when the group is odd
    const diff = Math.abs(sum - (total - sum));
    if (!best || diff < best.diff) best = { mask, sum, diff };
  }
  if (!best) throw new Error('a team split needs at least two members');
  const { mask, sum, diff } = best;
  return { teams: members.map((_, i) => (mask & (1 << i) ? 1 : 2)), sums: [sum, total - sum], diff };
}

export const isTeamSport = (category: CategoryId): boolean => categoryOf(category).teamSport;

// ---------- Hard-condition audit ----------

/**
 * Independently re-checks a formed group against every member's hard conditions and returns a
 * description of each violation (empty when none). Used by tests and scenarios as the oracle.
 */
export function hardViolations(
  group: { members: readonly Candidate[]; slot: Interval | null; venue: Venue | null },
  ctx: Pick<EngineContext, 'travel' | 'meetingMinutes'>,
): string[] {
  const { members, slot, venue } = group;
  const out: string[] = [];
  const n = members.length;
  const first = members[0];
  if (!first) return ['빈 그룹'];
  if (new Set(members.map((m) => m.userId)).size !== n) out.push('같은 사용자가 두 번 포함됨');
  for (const m of members) {
    const who = m.userId;
    const others = members.filter((o) => o !== m);
    if (m.category !== first.category || m.offline !== first.offline) out.push(`${who}: 종목·방식 불일치`);
    if (n < m.sizeMin || n > m.sizeMax) out.push(`${who}: 인원 ${n}명이 희망 인원 밖`);
    const duration = ctx.meetingMinutes[m.category] * MINUTE;
    if (
      !slot ||
      slot.end - slot.start !== duration ||
      !m.windows.some((w) => w.start <= slot.start && slot.end <= w.end)
    ) {
      out.push(`${who}: 모임 시간이 가능 시간 밖`);
    }
    if (m.offline) {
      const limits = offlineLimits(m);
      if (!venue || venue.category !== m.category) out.push(`${who}: 시설 없음`);
      else {
        if (ctx.travel(limits.departure, venue.district) > limits.maxTravel) out.push(`${who}: 이동 범위 초과`);
        if (venue.costKrw > limits.maxCost) out.push(`${who}: 추가 비용 한도 초과`);
      }
    } else if (venue) out.push(`${who}: 온라인 모임에 시설이 있음`);
    if (m.ageRequired && others.some((o) => o.age < m.ageMin || o.age > m.ageMax)) out.push(`${who}: 필수 연령대 위반`);
    if (m.genderRequired && m.genderMix === 'same' && others.some((o) => o.gender !== m.gender))
      out.push(`${who}: 필수 동성만 위반`);
    if (m.genderRequired && m.genderMix === 'mixed' && !genderBalanced(members))
      out.push(`${who}: 필수 혼성 균형 위반`);
    if (m.skillRequired && others.some((o) => Math.abs(o.skill - m.skill) > 1)) out.push(`${who}: 필수 숙련도 위반`);
  }
  return out;
}

// ---------- Waiting diagnosis and suggestions ----------

const REASON_BY_DIMENSION: Record<Dimension, WaitingReason> = {
  time: 'no_common_time',
  hard: 'hard_condition_mismatch',
  travel: 'out_of_travel_range',
  cost: 'no_venue_in_range',
};

export interface Diagnosis {
  /** Null when a group is possible now (the matching run has not happened yet). */
  reason: WaitingReason | null;
  /** Waiting users compatible with the request on every condition, including its owner. */
  compatible: number;
  needed: number;
}

/**
 * Why a waiting request has no group. The cohort is the other waiting requests of the category
 * whose size range and availability overlap the request's at all. Too small a cohort means
 * `not_enough_people`; otherwise the reason is the first condition that shrinks it below the
 * needed size: a long-enough common window, the 필수 conditions, the travel range, then a venue
 * inside every travel range and cost cap. When every pair fits but no whole group does, the
 * condition whose relaxation alone would form a group is named. Counts are per group size: a
 * person counts toward size k only when k is inside their own 희망 인원 too.
 */
export function diagnose(anchor: Candidate, pool: readonly Candidate[], ctx: EngineContext): Diagnosis {
  const others = pool.filter((c) => c.requestId !== anchor.requestId);
  /** The size the anchor accepts with the smallest shortfall (then the smaller size), with how many accept it. */
  const closest = (people: readonly Candidate[]): { compatible: number; needed: number } => {
    const shortfall = (s: { compatible: number; needed: number }) => Math.max(0, s.needed - s.compatible);
    const sizes = Array.from({ length: anchor.sizeMax - anchor.sizeMin + 1 }, (_, i) => anchor.sizeMin + i);
    return sizes
      .map((k) => ({ compatible: 1 + people.filter((p) => p.sizeMin <= k && k <= p.sizeMax).length, needed: k }))
      .reduce((best, s) => (shortfall(s) < shortfall(best) ? s : best));
  };
  const enough = (people: readonly Candidate[]) => {
    const { compatible, needed } = closest(people);
    return compatible >= needed;
  };
  const cohort = others.filter(
    (c) =>
      c.category === anchor.category &&
      c.userId !== anchor.userId &&
      Math.max(anchor.sizeMin, c.sizeMin) <= Math.min(anchor.sizeMax, c.sizeMax) &&
      intersect(anchor.windows, c.windows).some((i) => i.end > ctx.now),
  );
  const timed = cohort.filter((c) =>
    slotIn(intersect(anchor.windows, c.windows), durationMs(ctx, anchor.category), ctx.now),
  );
  const accepted = timed.filter((c) => accepts(anchor, c) && accepts(c, anchor));
  const reachable = anchor.offline
    ? accepted.filter((c) => chooseVenue([anchor, c], ctx, new Set(['cost'])))
    : accepted;
  const compatibleOthers = anchor.offline ? reachable.filter((c) => chooseVenue([anchor, c], ctx, STRICT)) : reachable;
  const result = (reason: WaitingReason | null): Diagnosis => ({ reason, ...closest(compatibleOthers) });

  if (findBestGroup(anchor, others, ctx)) return result(null);
  if (!enough(cohort)) return result('not_enough_people');
  if (!enough(timed)) return result('no_common_time');
  if (!enough(accepted)) return result('hard_condition_mismatch');
  if (!enough(reachable)) return result('out_of_travel_range');
  if (!enough(compatibleOthers)) return result('no_venue_in_range');
  const dimensions: Dimension[] = anchor.offline ? ['time', 'hard', 'travel', 'cost'] : ['time', 'hard'];
  for (const dimension of dimensions) {
    if (findBestGroup(anchor, cohort, ctx, new Set([dimension]))) return result(REASON_BY_DIMENSION[dimension]);
  }
  return result('not_enough_people');
}

/** A single-condition change to a request. `age`, `gender` and `skill` turn that 필수 into 선호. */
export type ConditionChange =
  | { kind: 'time'; window: Interval }
  | { kind: 'size'; sizeMin: number; sizeMax: number }
  | { kind: 'travel'; maxTravelMinutes: number }
  | { kind: 'cost'; maxExtraCostKrw: number }
  | { kind: 'age' | 'gender' | 'skill' };

export function applyChange(c: Candidate, change: ConditionChange): Candidate {
  switch (change.kind) {
    case 'time':
      return { ...c, windows: [change.window] };
    case 'size':
      return { ...c, sizeMin: change.sizeMin, sizeMax: change.sizeMax };
    case 'travel':
      return { ...c, maxTravelMinutes: change.maxTravelMinutes };
    case 'cost':
      return { ...c, maxExtraCostKrw: change.maxExtraCostKrw };
    case 'age':
      return { ...c, ageRequired: false };
    case 'gender':
      return { ...c, genderRequired: false };
    case 'skill':
      return { ...c, skillRequired: false };
  }
}

const TRAVEL_STEPS = [15, 30, 60, 90, 120];
const MAX_TIME_TRIES = 12;

/**
 * Single-condition changes that would form a group with the current pool, at most one per kind
 * (the smallest change of that kind). Nothing is applied here.
 */
export function suggestChanges(
  anchor: Candidate,
  pool: readonly Candidate[],
  ctx: EngineContext,
): { change: ConditionChange; groupSize: number }[] {
  const others = pool.filter((c) => c.requestId !== anchor.requestId);
  const out: { change: ConditionChange; groupSize: number }[] = [];
  const firstWorking = (changes: Iterable<ConditionChange>): void => {
    for (const change of changes) {
      const plan = findBestGroup(applyChange(anchor, change), others, ctx);
      if (plan) {
        out.push({ change, groupSize: plan.members.length });
        return;
      }
    }
  };

  const duration = durationMs(ctx, anchor.category);
  const seen = new Set(anchor.windows.map((w) => `${w.start}-${w.end}`));
  const windows: Interval[] = [];
  for (const c of others) {
    if (c.category !== anchor.category || c.userId === anchor.userId) continue;
    for (const w of c.windows) {
      const key = `${w.start}-${w.end}`;
      if (seen.has(key) || w.start < ctx.now || w.end - w.start < duration) continue;
      seen.add(key);
      windows.push(w);
    }
  }
  windows.sort((a, b) => a.start - b.start || a.end - b.end);
  firstWorking(windows.slice(0, MAX_TIME_TRIES).map((window) => ({ kind: 'time', window })));

  const smaller: ConditionChange[] = [];
  for (let k = anchor.sizeMin - 1; k >= ctx.limits.sizeMin; k -= 1)
    smaller.push({ kind: 'size', sizeMin: k, sizeMax: anchor.sizeMax });
  firstWorking(smaller);
  const larger: ConditionChange[] = [];
  for (let k = anchor.sizeMax + 1; k <= ctx.limits.sizeMax; k += 1)
    larger.push({ kind: 'size', sizeMin: anchor.sizeMin, sizeMax: k });
  firstWorking(larger);

  if (anchor.offline) {
    const { maxTravel, maxCost } = offlineLimits(anchor);
    firstWorking(
      TRAVEL_STEPS.map((step) => maxTravel + step)
        .filter((minutes) => minutes <= ctx.limits.travelMax)
        .map((maxTravelMinutes) => ({ kind: 'travel', maxTravelMinutes })),
    );
    const costs = [
      ...new Set(ctx.venues.filter((v) => v.category === anchor.category && v.costKrw > maxCost).map((v) => v.costKrw)),
    ];
    firstWorking(costs.sort((a, b) => a - b).map((maxExtraCostKrw) => ({ kind: 'cost', maxExtraCostKrw })));
  }

  if (anchor.ageRequired) firstWorking([{ kind: 'age' }]);
  if (anchor.genderRequired) firstWorking([{ kind: 'gender' }]);
  if (anchor.skillRequired) firstWorking([{ kind: 'skill' }]);
  return out;
}
