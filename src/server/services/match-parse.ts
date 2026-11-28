// 자연어 조건 정리 (FR-03): a sentence → a draft of the condition form. The AI only proposes values;
// every one is checked here against the server's own vocabulary and limits, and a value that does
// not pass is left empty — nothing is guessed, least of all a date. The draft is never stored: the
// user edits and confirms the form, and only that registration (match-requests.ts) changes state.
import {
  BASEBALL_ZONES,
  categoryOf,
  DISTRICTS,
  districtLabel,
  FISHING_TRAITS,
  isBaseballZone,
  isDistrictId,
  isFishingTrait,
  isMarineCategory,
  isSelectableCategory,
  isSkillLevel,
  SELECTABLE_CATEGORIES,
} from '../../shared/domain.ts';
import type { DraftField, MatchDraft, ParseResponse, ParseUnavailableReason } from '../../shared/matching.ts';
import { addDays, formatSeoulDateTime, seoulDateKey, TIME_ZONE } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { validationError } from '../http/errors.ts';
import type { AiFailure } from '../integrations/ai/contracts.ts';
import { PARSE_FIELDS } from '../integrations/ai/parse.ts';
import { listGames } from './baseball.ts';
import { fitsActivity, isSeoulDate, isTime, listPoints, TRAVEL_MINUTES_MIN } from './match-conditions.ts';
import { getUser } from './users.ts';

/** The longest sentence accepted. */
export const PARSE_TEXT_MAX = 300;

const UNAVAILABLE_MESSAGES: Record<ParseUnavailableReason, string> = {
  no_key: 'AI 조건 정리를 쓸 수 없습니다(API 키 미설정). 아래 양식에 조건을 직접 입력해 주세요.',
  timeout: 'AI 응답이 제한 시간 안에 오지 않았습니다. 아래 양식에 조건을 직접 입력해 주세요.',
  error: 'AI 조건 정리 중 오류가 났습니다. 아래 양식에 조건을 직접 입력해 주세요.',
  invalid_output: 'AI 응답을 조건으로 읽을 수 없었습니다. 아래 양식에 조건을 직접 입력해 주세요.',
};

const weekdayFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: TIME_ZONE, weekday: 'long' });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function unavailable(reason: ParseUnavailableReason): ParseResponse {
  return { status: 'unavailable', reason, message: UNAVAILABLE_MESSAGES[reason] };
}

function unavailableReason(failure: AiFailure): ParseUnavailableReason {
  if (failure === 'no_key' || failure === 'timeout') return failure;
  return failure === 'invalid_response' ? 'invalid_output' : 'error';
}

/** What the model may choose from. Only the sentence, today and this list are sent. */
function vocabulary(app: AppContext) {
  const { size, travelMinutes } = app.policy.matching;
  return {
    categories: SELECTABLE_CATEGORIES.map((c) => ({ id: c.id, label: c.label })),
    districts: DISTRICTS.map((d) => ({ id: d.id, label: districtLabel(d.id) })),
    skill: { min: 1, max: 4 },
    size: { min: size.min, max: size.max },
    maxTravelMinutes: { min: TRAVEL_MINUTES_MIN, max: travelMinutes.max },
    fishingTraits: FISHING_TRAITS.map((t) => ({ id: t.id, label: t.label })),
    points: listPoints(app).map((p) => ({ id: p.id, name: p.name, category: p.category })),
    zones: BASEBALL_ZONES.map((z) => ({ id: z.id, label: z.label })),
    games: listGames(app)
      .filter((g) => g.selectable)
      .map((g) => ({ id: g.id, match: `${g.homeTeam} vs ${g.awayTeam}`, startsAt: formatSeoulDateTime(g.startsAt), stadium: g.stadium.name })),
  };
}

const INTEGER_FIELDS: ReadonlySet<string> = new Set(['skill', 'sizeMin', 'sizeMax', 'maxTravelMinutes']);

/**
 * The model's answer as a draft, or null when it is not the agreed shape (every field present,
 * each a string, an integer or null). A value outside the vocabulary or the limits becomes null.
 */
function readDraft(app: AppContext, value: unknown, today: string): MatchDraft | null {
  if (!isRecord(value) || Object.keys(value).length !== PARSE_FIELDS.length) return null;
  for (const field of PARSE_FIELDS) {
    const v = value[field];
    if (v === null) continue;
    if (INTEGER_FIELDS.has(field) ? !Number.isInteger(v) : typeof v !== 'string') return null;
  }
  const { size, travelMinutes, searchDays } = app.policy.matching;
  const category = isSelectableCategory(value.category) ? value.category : null;
  const marine = category === null || isMarineCategory(category);
  const baseball = category === 'baseball';

  let from = marine && isSeoulDate(value.periodFrom) && value.periodFrom >= today ? value.periodFrom : null;
  let to =
    marine && isSeoulDate(value.periodTo) && value.periodTo >= today && value.periodTo <= addDays(today, searchDays.max)
      ? value.periodTo
      : null;
  if (from !== null && to !== null && from > to) [from, to] = [null, null];

  const start = value.timeStart;
  const end = value.timeEnd;
  const timeBand =
    marine && isTime(start) && isTime(end) && start !== end && (category === null || fitsActivity(app, category, start, end))
      ? { start, end }
      : null;

  const inSize = (v: unknown): number | null =>
    typeof v === 'number' && v >= size.min && v <= size.max ? v : null;
  let sizeMin = inSize(value.sizeMin);
  let sizeMax = inSize(value.sizeMax);
  if (sizeMin !== null && sizeMax !== null && sizeMin > sizeMax) [sizeMin, sizeMax] = [null, null];

  const travel = value.maxTravelMinutes;
  const placeId = value.preferredPlaceId;
  const gameId = value.gameId;
  return {
    kind: category === null ? null : categoryOf(category).kind === 'fixed' ? 'fixed' : 'conditional',
    category,
    period: { from, to },
    timeBand,
    skill: marine && isSkillLevel(value.skill) ? value.skill : null,
    sizeMin,
    sizeMax,
    departure: marine && isDistrictId(value.departure) ? value.departure : null,
    maxTravelMinutes:
      marine && typeof travel === 'number' && travel >= TRAVEL_MINUTES_MIN && travel <= travelMinutes.max ? travel : null,
    fishingTrait: category === 'fishing' && isFishingTrait(value.fishingTrait) ? value.fishingTrait : null,
    preferredPlaceId:
      category !== null && marine && listPoints(app).some((p) => p.id === placeId && p.category === category)
        ? (placeId as string)
        : null,
    gameId: baseball && listGames(app).some((g) => g.id === gameId && g.selectable) ? (gameId as string) : null,
    zone: baseball && isBaseballZone(value.zone) ? value.zone : null,
  };
}

/** What the user still has to enter before the form can be registered. */
function missingFields(app: AppContext, userId: string, draft: MatchDraft): DraftField[] {
  if (draft.category === 'baseball') {
    return [...(draft.gameId === null ? ['gameId' as const] : []), ...(draft.zone === null ? ['zone' as const] : [])];
  }
  const missing: DraftField[] = [];
  if (draft.category === null) missing.push('category');
  if (draft.period.from === null || draft.period.to === null) missing.push('period');
  const profileSkill = getUser(app, userId).interests.some((i) => i.category === draft.category);
  if (draft.skill === null && !profileSkill) missing.push('skill');
  return missing;
}

/**
 * `POST /api/match/parse { text }`. Changes nothing. Without an AI provider or key, on a timeout,
 * an error or an answer of the wrong shape the answer is `unavailable` and the user enters the
 * conditions directly.
 */
export async function parseMatchText(app: AppContext, userId: string, input: unknown): Promise<ParseResponse> {
  const raw = isRecord(input) ? input : {};
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  if (text === '') throw validationError({ text: '원하는 모임을 문장으로 적어 주세요.' });
  if (text.length > PARSE_TEXT_MAX) throw validationError({ text: `문장은 ${PARSE_TEXT_MAX}자 이내로 적어 주세요.` });
  getUser(app, userId);
  if (!app.ai) return unavailable('no_key');

  const now = app.clock.now();
  const today = seoulDateKey(now);
  const outcome = await app.ai.parse(
    JSON.stringify({ sentence: text, today, weekday: weekdayFormat.format(now), vocabulary: vocabulary(app) }),
  );
  if (!outcome.ok) return unavailable(unavailableReason(outcome.reason));
  const draft = readDraft(app, outcome.value, today);
  if (!draft) return unavailable('invalid_output');
  return { status: 'parsed', draft, missing: missingFields(app, userId, draft), source: 'ai' };
}
