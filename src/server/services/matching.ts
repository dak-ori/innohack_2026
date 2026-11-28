// The matching run: waiting requests → group proposals. It runs as a job right after a
// registration (`scheduleMatching`) and when the operator asks for it; nothing else starts it.
//   조건 탐색형: the pure engine chooses date, point and members from the stored sea, weather and
//   travel data; each group becomes a proposal.
//   일정 고정형 (야구): waiting requests of the same game and 응원 구역 are grouped in registration
//   order; the game fixes the time and the 구장, and sea data never moves it.
// A run only reads `waiting` requests: a confirmed meeting is never touched. `createProposal`
// refuses a member who is no longer waiting, is restricted or is already committed at that time;
// a refused group is skipped, never an error. Nobody's tokens move here.
import {
  categoryLabel,
  districtOf,
  isBaseballZone,
  isDistrictId,
  isMarineCategory,
  isSkillLevel,
  type BaseballZone,
  type DistrictId,
  type SkillLevel,
} from '../../shared/domain.ts';
import type { ConditionalConditions, FixedConditions, WaitingView } from '../../shared/matching.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { listGames, sameGroupKey } from './baseball.ts';
import { diagnose, runEngine, type EngineInput, type EnginePlace, type EngineRequest } from './conditional-engine.ts';
import { matchingRestriction } from './eligibility.ts';
import { assessableStarts, assessActivity, ensureTravelEstimates, travelEstimate } from './marine-data.ts';
import { isSeoulDate, listPoints } from './match-conditions.ts';
import { notify } from './notifications.ts';
import { busyIntervals, conditionalProposal, createProposal, declinedCandidates, type ProposalOutcome, type ProposalPlan } from './proposals.ts';
import { getUser } from './users.ts';

/** Name of the matching job on `app.jobs` (`isPending` shows that a run is queued or running). */
export const MATCHING_JOB = 'matching';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0;

/** Stored 조건 탐색형 conditions the engine can read; a row that is not is left out of the run. */
function isConditional(value: unknown): value is ConditionalConditions {
  if (!isRecord(value) || value.kind !== 'conditional' || !isMarineCategory(value.category)) return false;
  const period = isRecord(value.period) ? value.period : {};
  return (
    isSeoulDate(period.from) &&
    isSeoulDate(period.to) &&
    period.from <= period.to &&
    isSkillLevel(value.skill) &&
    isCount(value.sizeMin) &&
    isCount(value.sizeMax) &&
    isDistrictId(value.departure) &&
    isCount(value.maxTravelMinutes)
  );
}

function isFixed(value: unknown): value is FixedConditions {
  return (
    isRecord(value) &&
    value.kind === 'fixed' &&
    typeof value.gameId === 'string' &&
    isBaseballZone(value.zone) &&
    isCount(value.sizeMin) &&
    isCount(value.sizeMax)
  );
}

interface Waiting<C> {
  requestId: number;
  userId: string;
  conditions: C;
}

/**
 * The waiting requests of one kind in registration order. Requests of a user under a 매칭 제한 are
 * left where they are: they cannot be proposed. A row whose stored conditions cannot be read is
 * reported and skipped, so one broken row does not stop the queue.
 */
function waitingRequests<C>(app: AppContext, kind: 'conditional' | 'fixed', readable: (value: unknown) => value is C): Waiting<C>[] {
  const rows = app.db
    .prepare("SELECT id, user_id AS userId, conditions FROM match_requests WHERE status = 'waiting' AND kind = ? ORDER BY id")
    .all(kind) as { id: number; userId: string; conditions: string }[];
  const restricted = new Map<string, boolean>();
  const waiting: Waiting<C>[] = [];
  for (const row of rows) {
    const conditions: unknown = JSON.parse(row.conditions);
    if (!readable(conditions)) {
      console.error(`매칭 요청 ${row.id}의 저장된 조건을 읽을 수 없어 이번 매칭에서 제외합니다.`);
      continue;
    }
    let blocked = restricted.get(row.userId);
    if (blocked === undefined) {
      blocked = matchingRestriction(app, row.userId) !== null;
      restricted.set(row.userId, blocked);
    }
    if (!blocked) waiting.push({ requestId: row.id, userId: row.userId, conditions });
  }
  return waiting;
}

/**
 * Everything the 조건 탐색형 engine knows right now: the waiting requests with their owners' 근무표
 * and 권역, the 활동 포인트, and the stored data (판정·이동시간·기존 일정). Reads only; `assess` may
 * store the assessment it computes.
 */
export function engineInput(app: AppContext): EngineInput {
  const requests: EngineRequest[] = waitingRequests(app, 'conditional', isConditional).map((waiting) => {
    const user = getUser(app, waiting.userId);
    return {
      requestId: waiting.requestId,
      userId: waiting.userId,
      nickname: user.nickname,
      conditions: waiting.conditions,
      work: user.work,
      region: user.region,
      declined: declinedCandidates(app, waiting.requestId),
    };
  });
  const places: EnginePlace[] = listPoints(app).map((point) => ({
    id: point.id,
    category: point.category,
    region: districtOf(point.district).region,
    district: point.district,
    trait: point.trait,
  }));
  return {
    now: app.clock.now().getTime(),
    requests,
    places,
    // The engine asks for from ≤ start ≤ to; the data layer answers for [from, to).
    assessableStarts: (placeId, category, from, to) =>
      assessableStarts(app, { placeId, category, from: new Date(from), to: new Date(to + 1) }).map((start) => start.getTime()),
    assess: (placeId, category, tier, startsAt) => assessActivity(app, { placeId, category, tier, startsAt: new Date(startsAt) }),
    travel: (fromDistrict, placeId) => travelEstimate(app, fromDistrict, placeId),
    busy: (userId) => busyIntervals(app, userId),
    policy: app.policy.matching,
  };
}

/** Why a waiting 조건 탐색형 request still waits; null when the run would not read it (see `waitingRequests`). */
export function waitingDiagnosis(input: EngineInput, requestId: number): WaitingView | null {
  if (!input.requests.some((request) => request.requestId === requestId)) return null;
  const { reason, needed, compatible } = diagnose(requestId, input);
  return { reason, needed, compatible };
}

/** Why a waiting 야구 request still waits: too few people for the same game and 구역. */
export function fixedWaiting(app: AppContext, requestId: number): WaitingView | null {
  const waiting = waitingRequests(app, 'fixed', isFixed);
  const own = waiting.find((w) => w.requestId === requestId);
  if (!own) return null;
  const key = sameGroupKey(own.conditions);
  const compatible = waiting.filter(
    (w) =>
      sameGroupKey(w.conditions) === key &&
      w.conditions.sizeMin <= own.conditions.sizeMax &&
      own.conditions.sizeMin <= w.conditions.sizeMax,
  ).length;
  return { reason: compatible >= own.conditions.sizeMin ? null : 'not_enough_people', needed: own.conditions.sizeMin, compatible };
}

/**
 * Stores the plan as a proposal and tells every member once, in one transaction. A refusal writes
 * nothing and is returned as it is.
 */
function propose(app: AppContext, plan: ProposalPlan): ProposalOutcome {
  return transaction(app.db, () => {
    const outcome = createProposal(app, plan);
    if (!outcome.ok) return outcome;
    const place = app.db.prepare('SELECT name FROM venues WHERE id = ?').get(plan.placeId) as { name: string } | undefined;
    if (!place) throw new Error(`place ${plan.placeId} does not exist`);
    for (const member of plan.members) {
      notify(app, member.userId, {
        type: 'proposal_created',
        title: '모임 제안이 도착했습니다',
        body: `${categoryLabel(plan.category)} ${plan.members.length}명 · ${formatSeoulDateTime(plan.startsAt)} · ${place.name}. 내용을 확인하고 동의하면 데모 토큰 ${app.policy.tokens.escrow}개가 예치됩니다.`,
        link: '/match',
      });
    }
    return outcome;
  });
}

/**
 * The earliest request that can be grouped, with the earliest registrations that fit: the largest
 * size the anchor accepts that every member accepts too. One request per user.
 */
function firstGameGroup(queue: readonly Waiting<FixedConditions>[], limit: { min: number; max: number }): Waiting<FixedConditions>[] | null {
  for (const anchor of queue) {
    const top = Math.min(anchor.conditions.sizeMax, limit.max);
    for (let size = top; size >= Math.max(anchor.conditions.sizeMin, limit.min); size -= 1) {
      const users = new Set([anchor.userId]);
      const group = [anchor];
      for (const other of queue) {
        if (group.length === size) break;
        if (users.has(other.userId) || other.conditions.sizeMin > size || other.conditions.sizeMax < size) continue;
        users.add(other.userId);
        group.push(other);
      }
      if (group.length === size) return group.sort((a, b) => a.requestId - b.requestId);
    }
  }
  return null;
}

/** 야구: the declared 숙련도 of the profile, or the lowest level — it plays no part in a 직관 group. */
function baseballSkill(app: AppContext, userId: string): SkillLevel {
  return getUser(app, userId).interests.find((interest) => interest.category === 'baseball')?.skill ?? 1;
}

/** 일정 고정형: one proposal per group of the same game and 구역, at the game's own time and 구장. */
function matchGames(app: AppContext): number[] {
  const queues = new Map<string, Waiting<FixedConditions>[]>();
  for (const waiting of waitingRequests(app, 'fixed', isFixed)) {
    const key = sameGroupKey(waiting.conditions);
    const queue = queues.get(key);
    if (queue) queue.push(waiting);
    else queues.set(key, [waiting]);
  }
  const games = new Map(listGames(app).map((game) => [game.id, game]));
  const created: number[] = [];
  for (const queue of queues.values()) {
    const { gameId, zone } = (queue[0] as Waiting<FixedConditions>).conditions;
    const game = games.get(gameId);
    // A game that was rained out or has started forms nothing.
    if (!game?.selectable) continue;
    let remaining = queue;
    for (let group = firstGameGroup(remaining, app.policy.matching.size); group; group = firstGameGroup(remaining, app.policy.matching.size)) {
      const outcome = propose(app, gamePlan(app, group, game, zone));
      const taken = outcome.ok ? new Set(group.map((member) => member.requestId)) : new Set([outcome.requestId]);
      if (outcome.ok) created.push(outcome.proposalId);
      remaining = remaining.filter((waiting) => !taken.has(waiting.requestId));
    }
  }
  return created;
}

function gamePlan(
  app: AppContext,
  group: readonly Waiting<FixedConditions>[],
  game: { id: string; startsAt: string; endsAt: string; stadium: { id: string } },
  zone: BaseballZone,
): ProposalPlan {
  return {
    kind: 'fixed',
    category: 'baseball',
    placeId: game.stadium.id,
    startsAt: game.startsAt,
    endsAt: game.endsAt,
    members: group.map((member) => ({
      userId: member.userId,
      requestId: member.requestId,
      skill: baseballSkill(app, member.userId),
      travelMinutes: null,
    })),
    facts: { kind: 'fixed', gameId: game.id, zone },
    gameId: game.id,
    zone,
  };
}

/**
 * One matching run. Returns the ids of the proposals it created. The travel times the waiting
 * requests need are fetched first (the only asynchronous step); grouping and storing then happen
 * without a pause, so two runs can never work on the same state at once.
 */
export async function runMatching(app: AppContext): Promise<number[]> {
  const generation = app.generation;
  const points = listPoints(app);
  const pairs: { fromDistrict: DistrictId; placeId: string }[] = [];
  for (const waiting of waitingRequests(app, 'conditional', isConditional)) {
    for (const point of points) {
      if (point.category === waiting.conditions.category) pairs.push({ fromDistrict: waiting.conditions.departure, placeId: point.id });
    }
  }
  await ensureTravelEstimates(app, pairs);
  // A demo reset arrived meanwhile: the requests this run read no longer exist.
  if (app.generation !== generation) return [];

  const created: number[] = [];
  for (const group of runEngine(engineInput(app)).groups) {
    const outcome = propose(app, conditionalProposal(group));
    if (outcome.ok) created.push(outcome.proposalId);
  }
  created.push(...matchGames(app));
  return created;
}

/** Queues one matching run; a run already waiting to start absorbs the new one. The caller does not wait. */
export function scheduleMatching(app: AppContext): void {
  app.jobs.enqueue(
    MATCHING_JOB,
    async () => {
      await runMatching(app);
    },
    { coalesce: true },
  );
}
