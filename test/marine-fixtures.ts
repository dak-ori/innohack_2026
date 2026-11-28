// Test fixtures for the current product (policy version 2): demo accounts with their signup
// grant, waiting requests, and meetings confirmed through `confirmMeeting` — the same function the
// consent flow uses, so a fixture meeting has exactly the escrow, chat room, attendance rows and
// policy snapshot a real one has. Tests that need sea data call `collectMarineData(app)` first.
import assert from 'node:assert/strict';
import type { UserProfile } from '../src/shared/api.ts';
import type { BaseballZone, DistrictId, MarineCategoryId, SkillLevel } from '../src/shared/domain.ts';
import { skillTier } from '../src/shared/domain.ts';
import type { ConditionalConditions, ConditionalMatchFacts, FixedConditions, MatchConditions } from '../src/shared/matching.ts';
import { addDays, seoulDateKey } from '../src/shared/time.ts';
import type { AppContext } from '../src/server/context.ts';
import { getGame } from '../src/server/services/baseball.ts';
import { assessActivity, travelEstimate } from '../src/server/services/marine-data.ts';
import { confirmMeeting } from '../src/server/services/meetings.ts';
import { registerUser } from '../src/server/services/users.ts';

export const SONGJEONG = 'pt-surfing-songjeong';

export interface MarineUserOptions {
  district?: DistrictId;
  /** Declared 숙련도 of `category` (default 서핑 2, a 초보). */
  category?: MarineCategoryId | 'baseball';
  skill?: SkillLevel;
}

const regionOf = (district: DistrictId) => district.split('-')[0] as 'busan' | 'ulsan' | 'gyeongnam';

/** A new demo account: 100 tokens from the signup grant, no work schedule. */
export function marineUser(app: AppContext, nickname: string, options: MarineUserOptions = {}): UserProfile {
  const district = options.district ?? 'busan-haeundae';
  return registerUser(app, {
    nickname,
    birthYear: 1995,
    gender: 'female',
    region: regionOf(district),
    district,
    interests: [{ category: options.category ?? 'surfing', skill: options.skill ?? 2 }],
  });
}

/** 조건 탐색형 conditions for the next seven days from the demo clock; override what the test is about. */
export function surfingConditions(app: AppContext, over: Partial<ConditionalConditions> = {}): ConditionalConditions {
  const today = seoulDateKey(app.clock.now());
  return {
    kind: 'conditional',
    category: 'surfing',
    period: { from: addDays(today, 1), to: addDays(today, 7) },
    timeBand: null,
    skill: 2,
    sizeMin: 2,
    sizeMax: 4,
    departure: 'busan-haeundae',
    maxTravelMinutes: 90,
    workType: 'day',
    fishingTrait: null,
    preferredPlaceId: null,
    ...over,
  };
}

/** Inserts a request row in `status` (default `waiting`) and returns its id — its place in the order. */
export function insertMarineRequest(
  app: AppContext,
  userId: string,
  conditions: MatchConditions,
  status: 'waiting' | 'needs_charge' | 'on_hold' = 'waiting',
): number {
  const now = app.clock.now().toISOString();
  const row = app.db
    .prepare(
      `INSERT INTO match_requests (user_id, category, status, conditions, consent, created_at, updated_at, kind, source)
       VALUES (?, ?, ?, ?, '{}', ?, ?, ?, 'form') RETURNING id`,
    )
    .get(userId, conditions.category, status, JSON.stringify(conditions), now, now, conditions.kind) as { id: number };
  return row.id;
}

export interface FixtureMeeting {
  meetingId: string;
  users: UserProfile[];
  userIds: string[];
  requestIds: number[];
  startsAt: Date;
  endsAt: Date;
  placeId: string;
}

export interface MarineMeetingOptions {
  /** One new account per nickname (each must be unique in the database). */
  nicknames: readonly string[];
  startsAt: Date;
  category?: MarineCategoryId;
  placeId?: string;
  skill?: SkillLevel;
}

/**
 * A confirmed 조건 탐색형 meeting of new accounts: every member has 90 available and 10 in escrow.
 * The stored facts carry the real assessment and travel estimates of the data layer at this
 * moment (verdict `unknown` and no minutes when nothing was collected).
 */
export function confirmedMarineMeeting(app: AppContext, options: MarineMeetingOptions): FixtureMeeting {
  const category = options.category ?? 'surfing';
  const placeId = options.placeId ?? SONGJEONG;
  const skill = options.skill ?? 2;
  const endsAt = new Date(options.startsAt.getTime() + app.policy.matching.activityMinutes[category] * 60_000);
  const users = options.nicknames.map((nickname) => marineUser(app, nickname, { category, skill }));
  const conditions = surfingConditions(app, { category, skill });
  const requestIds = users.map((user) => insertMarineRequest(app, user.id, conditions));
  const travel = users.map((user) => ({ user, estimate: travelEstimate(app, user.departure, placeId) }));
  const facts: ConditionalMatchFacts = {
    kind: 'conditional',
    score: { condition: 100, skillBalance: 100, travel: 80, schedule: 100, activity: 80, total: 91 },
    availability: users.map((user) => ({ nickname: user.nickname, freeFrom: null, freeUntil: null })),
    travel: travel.map(({ user, estimate }) => ({
      nickname: user.nickname,
      minutes: estimate.minutes,
      origin: estimate.origin,
      provider: estimate.provider,
      fetchedAt: estimate.fetchedAt,
    })),
    skill: { min: skill, max: skill, spread: 0 },
    assessment: assessActivity(app, { placeId, category, tier: skillTier(skill), startsAt: options.startsAt }),
  };
  const outcome = confirmMeeting(app, {
    kind: 'conditional',
    category,
    startsAt: options.startsAt,
    endsAt,
    placeId,
    members: users.map((user, i) => ({
      userId: user.id,
      requestId: requestIds[i] as number,
      skill,
      travelMinutes: travel[i]?.estimate.minutes ?? null,
    })),
    reasons: facts,
  });
  assert.ok(outcome.ok, 'fixture meeting must confirm');
  return { meetingId: outcome.meetingId, users, userIds: users.map((u) => u.id), requestIds, startsAt: options.startsAt, endsAt, placeId };
}

/** A confirmed 일정 고정형 meeting for a game of the 합성 야구 일정 and one 응원 구역. */
export function confirmedGameMeeting(
  app: AppContext,
  options: { nicknames: readonly string[]; gameId: string; zone: BaseballZone },
): FixtureMeeting {
  const game = getGame(app, options.gameId);
  const users = options.nicknames.map((nickname) => marineUser(app, nickname, { category: 'baseball', district: 'busan-dongnae' }));
  const conditions: FixedConditions = {
    kind: 'fixed',
    category: 'baseball',
    gameId: options.gameId,
    zone: options.zone,
    sizeMin: 2,
    sizeMax: Math.max(2, users.length),
  };
  const requestIds = users.map((user) => insertMarineRequest(app, user.id, conditions));
  const startsAt = new Date(game.startsAt);
  const endsAt = new Date(game.endsAt);
  const outcome = confirmMeeting(app, {
    kind: 'fixed',
    category: 'baseball',
    startsAt,
    endsAt,
    placeId: game.stadium.id,
    members: users.map((user, i) => ({ userId: user.id, requestId: requestIds[i] as number, skill: 2, travelMinutes: null })),
    reasons: { kind: 'fixed', gameId: options.gameId, zone: options.zone },
    gameId: options.gameId,
    zone: options.zone,
  });
  assert.ok(outcome.ok, 'fixture meeting must confirm');
  return { meetingId: outcome.meetingId, users, userIds: users.map((u) => u.id), requestIds, startsAt, endsAt, placeId: game.stadium.id };
}
