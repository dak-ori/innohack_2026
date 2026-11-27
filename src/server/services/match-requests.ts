// Match requests (FR-04): the condition form with consent, the queue, withdrawal, waiting reasons
// with confirmed suggestions, and the user's view of their groups. Every function acts for one
// user on that user's own requests only.
import type {
  ConsentSnapshot,
  MatchConditions,
  MatchConditionsInput,
  MatchOptions,
  MatchRequestsResponse,
  MatchRequestView,
  MatchSuggestion,
  MeetingMemberView,
  MeetingView,
  WaitingInfo,
} from '../../shared/api.ts';
import {
  CATEGORIES,
  categoryOf,
  isCategoryId,
  isDistrictId,
  isGenderMix,
  isMatchFormat,
  isSkillLevel,
  type CategoryId,
  type MeetingStatus,
  type RequestStatus,
} from '../../shared/domain.ts';
import { ageBand, consentTerms, type ConsentPolicy } from '../../shared/match-text.ts';
import { addDays, formatSeoulRange, seoulDateKey, seoulInstant } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { forbidden, HttpError, notFound, validationError } from '../http/errors.ts';
import { POLICY } from '../policy.ts';
import { getBalances } from './ledger.ts';
import { diagnose, suggestChanges, type Candidate, type ConditionChange } from './match-engine.ts';
import { engineContext, loadWaitingPool, matchingPending, parseConditions, scheduleMatching } from './matching.ts';
import { findVenue } from './places.ts';
import { ageOf, getUser } from './users.ts';
import { reputation } from './reputation.ts';

const LIMITS = POLICY.matching.limits;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// ---------- Validation ----------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isIntIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;

/** Validates the condition form; field errors are Korean messages keyed by field (`windows.<i>` per window). */
export function validateConditions(
  app: AppContext,
  input: unknown,
  fields: Record<string, string> = {},
): MatchConditions {
  const raw = isRecord(input) ? input : {};
  const now = app.clock.now().getTime();

  const format = raw.format;
  if (!isMatchFormat(format)) fields.format = '온라인·오프라인 중 하나를 선택해 주세요.';
  const category = raw.category;
  const categoryOk = isCategoryId(category) && isMatchFormat(format) && categoryOf(category).format === format;
  if (!categoryOk) fields.category = '선택한 방식에 맞는 종목을 골라 주세요.';

  const windows: { start: string; end: string }[] = [];
  if (!Array.isArray(raw.windows) || raw.windows.length < 1 || raw.windows.length > LIMITS.windowsMax) {
    fields.windows = `가능한 시간대를 1~${LIMITS.windowsMax}개 입력해 주세요.`;
  } else {
    raw.windows.forEach((w: unknown, i) => {
      const item = isRecord(w) ? w : {};
      const start =
        typeof item.date === 'string' && typeof item.start === 'string' ? seoulInstant(item.date, item.start) : null;
      const end =
        typeof item.date === 'string' && typeof item.end === 'string' ? seoulInstant(item.date, item.end) : null;
      const key = `windows.${i}`;
      if (!start || !end) fields[key] = '날짜와 시간을 올바르게 입력해 주세요.';
      else if (end <= start) fields[key] = '끝 시각은 시작 시각보다 늦어야 합니다.';
      else if (start.getTime() < now) fields[key] = '이미 지난 시간은 선택할 수 없습니다.';
      else if (start.getTime() > now + LIMITS.daysAhead * DAY)
        fields[key] = `${LIMITS.daysAhead}일 이내의 날짜를 선택해 주세요.`;
      else if (categoryOk && end.getTime() - start.getTime() < POLICY.matching.meetingMinutes[category] * MINUTE) {
        fields[key] = `모임 시간(${POLICY.matching.meetingMinutes[category]}분)보다 길게 잡아 주세요.`;
      } else windows.push({ start: start.toISOString(), end: end.toISOString() });
    });
  }

  if (
    !isIntIn(raw.ageMin, LIMITS.ageMin, LIMITS.ageMax) ||
    !isIntIn(raw.ageMax, LIMITS.ageMin, LIMITS.ageMax) ||
    raw.ageMin > raw.ageMax
  ) {
    fields.ageRange = `연령대는 ${LIMITS.ageMin}~${LIMITS.ageMax}세 사이에서, 최소가 최대보다 크지 않게 입력해 주세요.`;
  }
  if (!isGenderMix(raw.genderMix)) fields.genderMix = '성별 구성을 선택해 주세요.';
  if (
    !isIntIn(raw.sizeMin, LIMITS.sizeMin, LIMITS.sizeMax) ||
    !isIntIn(raw.sizeMax, LIMITS.sizeMin, LIMITS.sizeMax) ||
    raw.sizeMin > raw.sizeMax
  ) {
    fields.size = `희망 인원은 ${LIMITS.sizeMin}~${LIMITS.sizeMax}명 사이에서, 최소가 최대보다 크지 않게 입력해 주세요.`;
  }
  if (!isSkillLevel(raw.skill)) fields.skill = '숙련도를 1~4 중에서 선택해 주세요.';
  for (const flag of ['ageRequired', 'genderRequired', 'skillRequired'] as const) {
    if (typeof raw[flag] !== 'boolean') fields[flag] = '필수·선호 중 하나를 선택해 주세요.';
  }

  const offline = format === 'offline';
  if (offline) {
    if (!isDistrictId(raw.departure)) fields.departure = '출발 구·군을 선택해 주세요.';
    if (!isIntIn(raw.maxTravelMinutes, 10, LIMITS.travelMax))
      fields.maxTravelMinutes = `이동 범위는 10~${LIMITS.travelMax}분 사이로 입력해 주세요.`;
    if (!isIntIn(raw.maxExtraCostKrw, 0, LIMITS.costMax))
      fields.maxExtraCostKrw = `추가 비용 한도는 0~${krw(LIMITS.costMax)} 사이로 입력해 주세요.`;
  }

  if (Object.keys(fields).length > 0) throw validationError(fields);
  return {
    format: format as MatchConditions['format'],
    category: category as CategoryId,
    windows: windows.sort((a, b) => a.start.localeCompare(b.start)),
    ageMin: raw.ageMin as number,
    ageMax: raw.ageMax as number,
    ageRequired: raw.ageRequired as boolean,
    genderMix: raw.genderMix as MatchConditions['genderMix'],
    genderRequired: raw.genderRequired as boolean,
    sizeMin: raw.sizeMin as number,
    sizeMax: raw.sizeMax as number,
    skill: raw.skill as MatchConditions['skill'],
    skillRequired: raw.skillRequired as boolean,
    departure: offline ? (raw.departure as MatchConditions['departure']) : null,
    maxTravelMinutes: offline ? (raw.maxTravelMinutes as number) : null,
    maxExtraCostKrw: offline ? (raw.maxExtraCostKrw as number) : null,
  };
}

// ---------- Defaults, options and consent ----------

/** The form's default values for each category, for this user (departure and 숙련도 from the profile). */
export function matchDefaults(app: AppContext, userId: string): Record<CategoryId, MatchConditionsInput> {
  const user = getUser(app, userId);
  const d = POLICY.matching.defaults;
  const date = addDays(seoulDateKey(app.clock.now()), d.dayOffset);
  const entries = CATEGORIES.map((c): [CategoryId, MatchConditionsInput] => {
    const offline = c.format === 'offline';
    return [
      c.id,
      {
        format: c.format,
        category: c.id,
        windows: [{ date, start: d.windowStart, end: d.windowEnd }],
        ageMin: d.ageMin,
        ageMax: d.ageMax,
        ageRequired: false,
        genderMix: 'any',
        genderRequired: false,
        sizeMin: d.sizeMin,
        sizeMax: d.sizeMax,
        skill: user.interests.find((i) => i.category === c.id)?.skill ?? d.skill,
        skillRequired: false,
        departure: offline ? user.district : null,
        maxTravelMinutes: offline ? d.maxTravelMinutes : null,
        maxExtraCostKrw: offline ? d.maxExtraCostKrw[c.id] : null,
      },
    ];
  });
  return Object.fromEntries(entries) as Record<CategoryId, MatchConditionsInput>;
}

const consentPolicy = (category: CategoryId): ConsentPolicy => ({
  escrowTokens: POLICY.escrowTokens,
  tokenPriceKrw: POLICY.tokenPriceKrw,
  freeCancellationHours: POLICY.freeCancellationHours,
  noShowPenaltyPoints: POLICY.noShowPenaltyPoints,
  meetingMinutes: POLICY.matching.meetingMinutes[category],
});

export function matchOptions(app: AppContext, userId: string): MatchOptions {
  return {
    escrowTokens: POLICY.escrowTokens,
    tokenPriceKrw: POLICY.tokenPriceKrw,
    freeCancellationHours: POLICY.freeCancellationHours,
    noShowPenaltyPoints: POLICY.noShowPenaltyPoints,
    meetingMinutes: POLICY.matching.meetingMinutes,
    limits: {
      sizeMin: LIMITS.sizeMin,
      sizeMax: LIMITS.sizeMax,
      ageMin: LIMITS.ageMin,
      ageMax: LIMITS.ageMax,
      travelMax: LIMITS.travelMax,
      costMax: LIMITS.costMax,
      windowsMax: LIMITS.windowsMax,
    },
    today: seoulDateKey(app.clock.now()),
    defaults: matchDefaults(app, userId),
    available: getBalances(app, userId).available,
  };
}

/** The consent snapshot stored with a request: the summary lines as shown, the escrow amount and the time. */
export function consentSnapshot(app: AppContext, conditions: MatchConditions): ConsentSnapshot {
  return {
    consentedAt: app.clock.now().toISOString(),
    escrowTokens: POLICY.escrowTokens,
    terms: consentTerms(conditions, consentPolicy(conditions.category)),
  };
}

// ---------- Lifecycle ----------

interface StoredRequest {
  id: number;
  user_id: string;
  category: CategoryId;
  status: RequestStatus;
  conditions: string;
  consent: string;
  meeting_id: string | null;
  created_at: string;
}

const REQUEST_COLUMNS = 'id, user_id, category, status, conditions, consent, meeting_id, created_at';

/** Inserts a waiting request; the new id is its place in the registration order. Does not start a run. */
export function insertRequest(
  app: AppContext,
  userId: string,
  conditions: MatchConditions,
  consent: ConsentSnapshot,
): number {
  const now = app.clock.now().toISOString();
  const row = app.db
    .prepare(
      `INSERT INTO match_requests (user_id, category, status, conditions, consent, created_at, updated_at)
       VALUES (?, ?, 'waiting', ?, ?, ?, ?) RETURNING id`,
    )
    .get(userId, conditions.category, JSON.stringify(conditions), JSON.stringify(consent), now, now) as { id: number };
  return row.id;
}

function ensureEscrowBalance(app: AppContext, userId: string): void {
  const { available } = getBalances(app, userId);
  if (available < POLICY.escrowTokens) {
    throw new HttpError(
      422,
      'insufficient_balance',
      `사용 가능한 토큰이 ${available}토큰이라 예치금 ${POLICY.escrowTokens}토큰을 낼 수 없습니다. 지갑에서 충전한 뒤 다시 시도해 주세요.`,
    );
  }
}

/**
 * Joins the queue: validates the conditions and the consent, refuses when the available balance is
 * below the escrow amount, stores the consent snapshot and starts a matching run in the background.
 * Returns at once with the request `waiting`.
 */
export function registerRequest(app: AppContext, userId: string, input: unknown): MatchRequestView {
  getUser(app, userId);
  const fields: Record<string, string> = {};
  if (!isRecord(input) || input.consent !== true) fields.consent = '요약 내용을 확인하고 동의해 주세요.';
  const conditions = validateConditions(app, input, fields);
  ensureEscrowBalance(app, userId);
  const id = transaction(app.db, () => {
    const open = app.db
      .prepare(
        "SELECT 1 FROM match_requests WHERE user_id = ? AND category = ? AND status IN ('waiting', 'needs_charge')",
      )
      .get(userId, conditions.category);
    if (open) {
      throw new HttpError(
        409,
        'duplicate_request',
        '같은 종목으로 대기 중인 요청이 이미 있습니다. 기존 요청을 취소하거나 결과를 기다려 주세요.',
      );
    }
    return insertRequest(app, userId, conditions, consentSnapshot(app, conditions));
  });
  scheduleMatching(app);
  return getRequestView(app, userId, id);
}

function ownRequest(app: AppContext, userId: string, requestId: number): StoredRequest {
  const row = app.db.prepare(`SELECT ${REQUEST_COLUMNS} FROM match_requests WHERE id = ?`).get(requestId) as
    | StoredRequest
    | undefined;
  if (!row) throw notFound('매칭 요청을 찾을 수 없습니다.');
  if (row.user_id !== userId) throw forbidden('본인의 매칭 요청만 조회하거나 바꿀 수 있습니다.');
  return row;
}

const setStatus = (app: AppContext, requestId: number, status: RequestStatus) =>
  app.db
    .prepare('UPDATE match_requests SET status = ?, updated_at = ? WHERE id = ?')
    .run(status, app.clock.now().toISOString(), requestId);

/** Leaves the queue. Nothing was escrowed for a waiting request, so no token moves. */
export function withdrawRequest(app: AppContext, userId: string, requestId: number): MatchRequestView {
  const row = ownRequest(app, userId, requestId);
  if (row.status !== 'waiting' && row.status !== 'needs_charge') {
    throw new HttpError(409, 'not_waiting', '대기 중이거나 충전이 필요한 요청만 취소할 수 있습니다.');
  }
  setStatus(app, requestId, 'withdrawn');
  return getRequestView(app, userId, requestId);
}

/** After topping up, a `needs_charge` request rejoins the queue at its original place. */
export function resumeRequest(app: AppContext, userId: string, requestId: number): MatchRequestView {
  const row = ownRequest(app, userId, requestId);
  if (row.status !== 'needs_charge')
    throw new HttpError(409, 'not_needs_charge', '충전이 필요한 요청만 다시 대기열에 넣을 수 있습니다.');
  ensureEscrowBalance(app, userId);
  setStatus(app, requestId, 'waiting');
  scheduleMatching(app);
  return getRequestView(app, userId, requestId);
}

// ---------- Suggestions ----------

function changeConditions(c: MatchConditions, change: ConditionChange): MatchConditions {
  switch (change.kind) {
    case 'time':
      return {
        ...c,
        windows: [
          { start: new Date(change.window.start).toISOString(), end: new Date(change.window.end).toISOString() },
        ],
      };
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

function describeChange(change: ConditionChange): { id: string; label: string } {
  switch (change.kind) {
    case 'time':
      return {
        id: `time:${change.window.start}-${change.window.end}`,
        label: `가능 시간을 ${formatSeoulRange(new Date(change.window.start), new Date(change.window.end))}(으)로 바꾸기`,
      };
    case 'size':
      return {
        id: `size:${change.sizeMin}-${change.sizeMax}`,
        label: `희망 인원을 ${change.sizeMin}~${change.sizeMax}명으로 바꾸기`,
      };
    case 'travel':
      return { id: `travel:${change.maxTravelMinutes}`, label: `이동 범위를 ${change.maxTravelMinutes}분으로 늘리기` };
    case 'cost':
      return {
        id: `cost:${change.maxExtraCostKrw}`,
        label: `추가 비용 한도를 1인 ${krw(change.maxExtraCostKrw)}으로 올리기`,
      };
    case 'age':
      return { id: 'age', label: '연령대를 필수에서 선호로 바꾸기' };
    case 'gender':
      return { id: 'gender', label: '성별 구성을 필수에서 선호로 바꾸기' };
    case 'skill':
      return { id: 'skill', label: '숙련도를 필수에서 선호로 바꾸기' };
  }
}

interface WaitingContext {
  pool: Candidate[];
  ctx: ReturnType<typeof engineContext>;
}

function waitingInfo(row: StoredRequest, w: WaitingContext): WaitingInfo {
  const anchor = w.pool.find((c) => c.requestId === row.id);
  if (!anchor) throw new Error(`waiting request ${row.id} is missing from the pool`);
  const diagnosis = diagnose(anchor, w.pool, w.ctx);
  const conditions = parseConditions(row.conditions);
  const suggestions: MatchSuggestion[] =
    diagnosis.reason === null
      ? []
      : suggestChanges(anchor, w.pool, w.ctx).map(({ change, groupSize }) => ({
          ...describeChange(change),
          kind: change.kind,
          groupSize,
          conditions: changeConditions(conditions, change),
        }));
  return { ...diagnosis, suggestions };
}

/**
 * Applies one of the request's current suggestions after the user confirmed it and agreed to the
 * updated summary; the request keeps its place in the registration order and a run starts.
 */
export function applySuggestion(app: AppContext, userId: string, requestId: number, input: unknown): MatchRequestView {
  const row = ownRequest(app, userId, requestId);
  const body = isRecord(input) ? input : {};
  if (row.status !== 'waiting') throw new HttpError(409, 'not_waiting', '대기 중인 요청만 조건을 바꿀 수 있습니다.');
  if (body.consent !== true) throw validationError({ consent: '바뀐 요약 내용을 확인하고 동의해 주세요.' });
  const info = waitingInfo(row, { pool: loadWaitingPool(app), ctx: engineContext(app) });
  const suggestion = info.suggestions.find((s) => s.id === body.suggestionId);
  if (!suggestion) {
    throw new HttpError(
      409,
      'suggestion_expired',
      '이 제안은 지금 대기열로는 더 이상 그룹을 만들 수 없습니다. 목록을 새로 확인해 주세요.',
    );
  }
  app.db
    .prepare('UPDATE match_requests SET conditions = ?, consent = ?, updated_at = ? WHERE id = ?')
    .run(
      JSON.stringify(suggestion.conditions),
      JSON.stringify(consentSnapshot(app, suggestion.conditions)),
      app.clock.now().toISOString(),
      requestId,
    );
  scheduleMatching(app);
  return getRequestView(app, userId, requestId);
}

// ---------- Views ----------

interface MeetingRow {
  id: string;
  status: MeetingStatus;
  category: CategoryId;
  starts_at: string;
  ends_at: string;
  venue_id: string | null;
  escrow_amount: number;
  reasons: string;
}

/** The group view for one of its members: nickname, 숙련도, manner and age band only — no birth year or contact. */
function meetingView(app: AppContext, meetingId: string, viewerId: string): MeetingView {
  const meeting = app.db
    .prepare(
      'SELECT id, status, category, starts_at, ends_at, venue_id, escrow_amount, reasons FROM meetings WHERE id = ?',
    )
    .get(meetingId) as MeetingRow | undefined;
  if (!meeting) throw notFound('모임을 찾을 수 없습니다.');
  const rows = app.db
    .prepare(
      `SELECT mm.user_id, u.nickname, u.birth_year, COALESCE(mm.effective_skill,mm.skill) AS skill, mm.manner, mm.travel_minutes, mm.team
       FROM meeting_members mm JOIN users u ON u.id = mm.user_id
       WHERE mm.meeting_id = ? ORDER BY mm.team, mm.request_id`,
    )
    .all(meetingId) as {
    user_id: string;
    nickname: string;
    birth_year: number;
    skill: number;
    manner: number;
    travel_minutes: number | null;
    team: 1 | 2 | null;
  }[];
  if (!rows.some((r) => r.user_id === viewerId)) throw forbidden('모임 멤버만 볼 수 있습니다.');
  const members: MeetingMemberView[] = rows.map((r) => {
    const publicRating = reputation(app, r.user_id);
    return {
      nickname: r.nickname,
      skill: r.skill,
      manner: publicRating.manner,
      punctuality: publicRating.punctuality,
      attended: publicRating.attended,
      noShow: publicRating.noShow,
      ageBand: ageBand(ageOf(app, r.birth_year)),
      travelMinutes: r.travel_minutes,
      team: r.team,
      isMe: r.user_id === viewerId,
    };
  });
  return {
    id: meeting.id,
    status: meeting.status,
    category: meeting.category,
    startsAt: meeting.starts_at,
    endsAt: meeting.ends_at,
    venue: meeting.venue_id ? findVenue(app, meeting.venue_id) : null,
    members,
    reasons: JSON.parse(meeting.reasons) as MeetingView['reasons'],
    escrow: {
      amount: meeting.escrow_amount,
      held:
        meeting.status === 'confirmed' &&
        !(
          app.db
            .prepare('SELECT returned FROM attendance WHERE meeting_id=? AND user_id=?')
            .get(meetingId, viewerId) as { returned: number } | undefined
        )?.returned,
    },
    aiSummary:
      (app.db.prepare('SELECT body,source,label,reason FROM meeting_summaries WHERE meeting_id=?').get(meetingId) as
        | NonNullable<MeetingView['aiSummary']>
        | undefined) ?? null,
  };
}

function escrowFailure(app: AppContext, row: StoredRequest): MatchRequestView['escrowFailure'] {
  if (row.status !== 'waiting' && row.status !== 'needs_charge') return null;
  const failed = app.db
    .prepare(
      `SELECT m.id, m.failure FROM meeting_members mm JOIN meetings m ON m.id = mm.meeting_id
       WHERE mm.request_id = ? AND m.status = 'escrow_failed' ORDER BY m.rowid DESC LIMIT 1`,
    )
    .get(row.id) as { id: string; failure: string } | undefined;
  if (!failed) return null;
  const mine = (JSON.parse(failed.failure) as { userId: string; missing: number }[]).find(
    (f) => f.userId === row.user_id,
  );
  return { meetingId: failed.id, mine: mine !== undefined, missing: mine?.missing ?? null };
}

function toView(app: AppContext, row: StoredRequest, waiting: () => WaitingContext): MatchRequestView {
  return {
    id: row.id,
    status: row.status,
    category: row.category,
    conditions: parseConditions(row.conditions),
    consent: JSON.parse(row.consent) as ConsentSnapshot,
    createdAt: row.created_at,
    waiting: row.status === 'waiting' ? waitingInfo(row, waiting()) : null,
    meeting: row.status === 'matched' && row.meeting_id ? meetingView(app, row.meeting_id, row.user_id) : null,
    escrowFailure: escrowFailure(app, row),
  };
}

/** Loads the pool once, only when a waiting request needs a diagnosis. */
function lazyWaitingContext(app: AppContext): () => WaitingContext {
  let loaded: WaitingContext | null = null;
  return () => (loaded ??= { pool: loadWaitingPool(app), ctx: engineContext(app) });
}

export function getRequestView(app: AppContext, userId: string, requestId: number): MatchRequestView {
  return toView(app, ownRequest(app, userId, requestId), lazyWaitingContext(app));
}

/** The user's own requests, newest first, with waiting reasons and suggestions computed on the current pool. */
export function listRequests(app: AppContext, userId: string): MatchRequestsResponse {
  getUser(app, userId);
  const rows = app.db
    .prepare(`SELECT ${REQUEST_COLUMNS} FROM match_requests WHERE user_id = ? ORDER BY id DESC`)
    .all(userId) as unknown as StoredRequest[];
  const waiting = lazyWaitingContext(app);
  return { requests: rows.map((row) => toView(app, row, waiting)), matchingPending: matchingPending(app) };
}
