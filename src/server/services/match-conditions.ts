// The conditions a new match request may carry (FR-03): validation of what the confirmation form
// sends, the options the form starts from, and the conditions in words.
// 조건 탐색형 (낚시·서핑·SUP·스쿠버) is validated here; 일정 고정형 (야구) by baseball.ts.
import {
  baseballZoneLabel,
  categoryLabel,
  categoryOf,
  districtLabel,
  fishingTraitLabel,
  isCategoryId,
  isDistrictId,
  isFishingTrait,
  isMarineCategory,
  isSelectableCategory,
  isSkillLevel,
  SELECTABLE_CATEGORIES,
  workTypeLabel,
  type DistrictId,
  type FishingTrait,
  type MarineCategoryId,
  type SelectableCategoryId,
  type SkillLevel,
} from '../../shared/domain.ts';
import type { ConditionalConditions, MatchConditions, MatchOptions, PointOption } from '../../shared/matching.ts';
import { addDays, formatSeoulDateTime, formatSeoulDay, seoulDateKey, seoulInstant } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { validationError } from '../http/errors.ts';
import { listGames, validateFixedConditions } from './baseball.ts';
import { matchingRestriction } from './eligibility.ts';
import { getBalances } from './ledger.ts';
import { getUser } from './users.ts';

/**
 * The form's default 시간대: 낮 06:00–18:00, so nobody is matched at night unless they ask for it
 * (시간 무관 is an explicit choice on the form).
 */
export const DEFAULT_TIME_BAND = { start: '06:00', end: '18:00' } as const;
/** The smallest 최대 편도 이동시간 a request may set. */
export const TRAVEL_MINUTES_MIN = 10;

const SELECTABLE_LABELS = SELECTABLE_CATEGORIES.map((c) => c.label).join('·');
const TIME_KEY = /^([01]\d|2[0-3]):[0-5]\d$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const isTime = (value: unknown): value is string => typeof value === 'string' && TIME_KEY.test(value);
export const isSeoulDate = (value: unknown): value is string =>
  typeof value === 'string' && seoulInstant(value, '00:00') !== null;
const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** A 시간대 long enough for the activity; an end at or before the start runs into the next day. */
export function fitsActivity(app: AppContext, category: MarineCategoryId, start: string, end: string): boolean {
  return start !== end && (minutesOf(end) - minutesOf(start) + 1440) % 1440 >= app.policy.matching.activityMinutes[category];
}

/** The 활동 포인트 of every 조건 탐색형 category, by id. */
export function listPoints(app: AppContext): PointOption[] {
  return app.db
    .prepare("SELECT id, name, category, district, trait FROM venues WHERE kind = 'point' ORDER BY id")
    .all() as unknown as PointOption[];
}

/**
 * Validates untrusted conditions and returns them as stored. Field errors are Korean messages keyed
 * `category`, `period.from`, `period.to`, `timeBand`, `skill`, `size`, `departure`,
 * `maxTravelMinutes`, `fishingTrait`, `preferredPlaceId` (조건 탐색형) and `gameId`, `zone`, `size`
 * (야구). 근무 형태 is read from the owner's profile; the schedule itself is never copied.
 */
export function validateConditions(app: AppContext, userId: string, input: unknown): MatchConditions {
  const raw = isRecord(input) ? input : {};
  const category = raw.category;
  if (!isSelectableCategory(category)) {
    throw validationError({
      category: isCategoryId(category)
        ? `${categoryLabel(category)}은(는) 새로 신청할 수 없는 이전 종목입니다. ${SELECTABLE_LABELS} 중에서 선택해 주세요.`
        : `종목은 ${SELECTABLE_LABELS} 중에서 선택해 주세요.`,
    });
  }
  if (raw.kind !== undefined && raw.kind !== categoryOf(category).kind) {
    throw validationError({ category: '종목과 모임 유형이 서로 맞지 않습니다.' });
  }
  if (!isMarineCategory(category)) return validateFixedConditions(app, raw);

  const fields: Record<string, string> = {};
  const { searchDays, size, travelMinutes, activityMinutes } = app.policy.matching;
  const today = seoulDateKey(app.clock.now());
  const lastDate = addDays(today, searchDays.max);

  const period = isRecord(raw.period) ? raw.period : {};
  const { from, to } = period;
  if (!isSeoulDate(from)) fields['period.from'] = '희망 기간의 시작일을 선택해 주세요.';
  else if (from < today) fields['period.from'] = '희망 기간은 오늘부터 선택할 수 있습니다.';
  if (!isSeoulDate(to)) fields['period.to'] = '희망 기간의 종료일을 선택해 주세요.';
  else if (isSeoulDate(from) && to < from) fields['period.to'] = '종료일이 시작일보다 빠를 수 없습니다.';
  else if (to > lastDate) fields['period.to'] = `희망 기간은 오늘부터 ${searchDays.max}일 뒤(${lastDate})까지 선택할 수 있습니다.`;

  let timeBand: ConditionalConditions['timeBand'] = null;
  if (raw.timeBand !== null && raw.timeBand !== undefined) {
    const band = isRecord(raw.timeBand) ? raw.timeBand : {};
    const { start, end } = band;
    if (!isTime(start) || !isTime(end) || start === end) {
      fields.timeBand = '시간대의 시작·종료 시각을 HH:MM 형식으로 입력해 주세요. 시간 무관이면 비워 주세요.';
    } else if (!fitsActivity(app, category, start, end)) {
      fields.timeBand = `시간대는 활동 시간(${activityMinutes[category]}분) 이상이어야 합니다.`;
    } else {
      timeBand = { start, end };
    }
  }

  if (!isSkillLevel(raw.skill)) fields.skill = '숙련도는 1~4 중에서 선택해 주세요.';

  const inSize = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= size.min && value <= size.max;
  if (!inSize(raw.sizeMin) || !inSize(raw.sizeMax)) {
    fields.size = `인원은 ${size.min}명에서 ${size.max}명 사이의 정수로 입력해 주세요.`;
  } else if (raw.sizeMin > raw.sizeMax) {
    fields.size = '최소 인원이 최대 인원보다 클 수 없습니다.';
  }

  if (!isDistrictId(raw.departure)) fields.departure = '출발지로 쓸 구·군을 선택해 주세요.';

  const travel = raw.maxTravelMinutes;
  if (typeof travel !== 'number' || !Number.isInteger(travel) || travel < TRAVEL_MINUTES_MIN || travel > travelMinutes.max) {
    fields.maxTravelMinutes = `최대 편도 이동시간은 ${TRAVEL_MINUTES_MIN}분에서 ${travelMinutes.max}분 사이로 입력해 주세요.`;
  }

  const trait = raw.fishingTrait ?? null;
  if (trait !== null && category !== 'fishing') fields.fishingTrait = '낚시 장소 특성은 낚시에서만 선택할 수 있습니다.';
  else if (trait !== null && !isFishingTrait(trait)) fields.fishingTrait = '낚시 장소 특성은 갯바위·선상 중에서 선택해 주세요.';

  const placeId = raw.preferredPlaceId ?? null;
  if (placeId !== null && !listPoints(app).some((point) => point.id === placeId && point.category === category)) {
    fields.preferredPlaceId = `선택한 포인트는 ${categoryLabel(category)} 포인트가 아닙니다.`;
  }

  if (Object.keys(fields).length > 0) throw validationError(fields);
  return {
    kind: 'conditional',
    category,
    period: { from: from as string, to: to as string },
    timeBand,
    skill: raw.skill as SkillLevel,
    sizeMin: raw.sizeMin as number,
    sizeMax: raw.sizeMax as number,
    departure: raw.departure as DistrictId,
    maxTravelMinutes: travel as number,
    workType: getUser(app, userId).work.workType,
    fishingTrait: trait as FishingTrait | null,
    preferredPlaceId: placeId as string | null,
  };
}

/** What the condition form shows and starts from, for the logged-in user. */
export function matchOptions(app: AppContext, userId: string): MatchOptions {
  const user = getUser(app, userId);
  const { searchDays, size, travelMinutes, activityMinutes } = app.policy.matching;
  const today = seoulDateKey(app.clock.now());
  const skills: Partial<Record<SelectableCategoryId, SkillLevel>> = {};
  for (const interest of user.interests) {
    if (isSelectableCategory(interest.category)) skills[interest.category] = interest.skill;
  }
  return {
    today,
    escrowTokens: app.policy.tokens.escrow,
    available: getBalances(app, userId).available,
    restrictedUntil: matchingRestriction(app, userId)?.until ?? null,
    limits: {
      sizeMin: size.min,
      sizeMax: size.max,
      travelMin: TRAVEL_MINUTES_MIN,
      travelMax: travelMinutes.max,
      lastDate: addDays(today, searchDays.max),
    },
    defaults: {
      // 향후 7일: today through the seventh day ahead.
      period: { from: today, to: addDays(today, searchDays.default) },
      timeBand: { ...DEFAULT_TIME_BAND },
      size: size.default,
      baseballSize: size.baseballDefault,
      maxTravelMinutes: travelMinutes.default,
    },
    activityMinutes: { ...activityMinutes } as Record<MarineCategoryId, number>,
    points: listPoints(app),
    games: listGames(app),
    profile: { departure: user.departure, workType: user.work.workType, skills },
  };
}

const sizeText = (min: number, max: number): string => (min === max ? `${min}명` : `${min}~${max}명`);
const dayText = (date: string): string => {
  const instant = seoulInstant(date, '00:00');
  return instant ? formatSeoulDay(instant) : date;
};

/** The conditions in words: what the user confirms at registration and sees on the request. */
export function conditionSummary(app: AppContext, conditions: MatchConditions): string[] {
  if (conditions.kind === 'fixed') {
    const game = listGames(app).find((g) => g.id === conditions.gameId);
    return [
      game
        ? `${game.homeTeam} vs ${game.awayTeam} · ${formatSeoulDateTime(game.startsAt)} · ${game.stadium.name}${game.syntheticLabel ? ` (${game.syntheticLabel})` : ''}`
        : '경기 정보를 찾을 수 없습니다',
      `응원 구역 ${baseballZoneLabel(conditions.zone)} · ${sizeText(conditions.sizeMin, conditions.sizeMax)}`,
    ];
  }
  const { period, timeBand } = conditions;
  const days = period.from === period.to ? dayText(period.from) : `${dayText(period.from)} ~ ${dayText(period.to)}`;
  const lines = [
    `희망 기간 ${days} · ${timeBand ? `${timeBand.start}–${timeBand.end}` : '시간 무관'}`,
    `숙련도 ${conditions.skill} · ${sizeText(conditions.sizeMin, conditions.sizeMax)} · ${districtLabel(conditions.departure)} 출발, 편도 최대 ${conditions.maxTravelMinutes}분 · 근무 형태 ${workTypeLabel(conditions.workType)}`,
  ];
  const wishes: string[] = [];
  if (conditions.fishingTrait) wishes.push(`장소 특성 ${fishingTraitLabel(conditions.fishingTrait)}`);
  if (conditions.preferredPlaceId) {
    const point = listPoints(app).find((p) => p.id === conditions.preferredPlaceId);
    if (point) wishes.push(`희망 포인트 ${point.name}`);
  }
  if (wishes.length > 0) lines.push(wishes.join(' · '));
  return lines;
}
