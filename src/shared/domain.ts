// Shared vocabulary used by the server, the client, the seed and scenarios.
// Identifiers are the exact ones fixed in the product constraints; labels are Korean UI text.

/**
 * Meeting types. `conditional` (조건 탐색형): the engine picks the date and the point from sea and
 * weather data. `fixed` (일정 고정형): the game fixes date and place. `legacy`: records created
 * before the marine-weather pivot; shown read-only and settled under their stored policy.
 */
export const MEETING_KINDS = [
  { id: 'conditional', label: '조건 탐색형' },
  { id: 'fixed', label: '일정 고정형' },
  { id: 'legacy', label: '이전 모임' },
] as const;

export type MeetingKind = (typeof MEETING_KINDS)[number]['id'];

/**
 * Every category a stored record can carry. Only `selectable` ones can be chosen for a new
 * request or a profile skill; the others exist so earlier records still display.
 * `format` and `teamSport` describe the legacy records; every new category is offline.
 */
export const CATEGORIES = [
  { id: 'fishing', label: '낚시', kind: 'conditional', selectable: true, marine: true, format: 'offline', teamSport: false },
  { id: 'surfing', label: '서핑', kind: 'conditional', selectable: true, marine: true, format: 'offline', teamSport: false },
  { id: 'sup', label: 'SUP', kind: 'conditional', selectable: true, marine: true, format: 'offline', teamSport: false },
  { id: 'scuba', label: '스쿠버', kind: 'conditional', selectable: true, marine: true, format: 'offline', teamSport: false },
  { id: 'baseball', label: '야구 직관', kind: 'fixed', selectable: true, marine: false, format: 'offline', teamSport: false },
  { id: 'futsal', label: '풋살', kind: 'legacy', selectable: false, marine: false, format: 'offline', teamSport: true },
  { id: 'running', label: '러닝', kind: 'legacy', selectable: false, marine: false, format: 'offline', teamSport: false },
  { id: 'boardgame', label: '보드게임', kind: 'legacy', selectable: false, marine: false, format: 'offline', teamSport: false },
  { id: 'online-study', label: '온라인 스터디', kind: 'legacy', selectable: false, marine: false, format: 'online', teamSport: false },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]['id'];
/** 조건 탐색형 종목: the sea and weather decide whether the activity is possible. */
export type MarineCategoryId = Extract<(typeof CATEGORIES)[number], { kind: 'conditional' }>['id'];
/** Categories a new request or a profile skill may use. */
export type SelectableCategoryId = Extract<(typeof CATEGORIES)[number], { selectable: true }>['id'];
/** Categories that exist only on records from before the pivot. */
export type LegacyCategoryId = Extract<(typeof CATEGORIES)[number], { kind: 'legacy' }>['id'];

export const SELECTABLE_CATEGORIES = CATEGORIES.filter((c) => c.selectable);
export const MARINE_CATEGORY_IDS: readonly MarineCategoryId[] = ['fishing', 'surfing', 'sup', 'scuba'];

/** 낚시 장소 특성: the place trait a fishing request can ask for and a fishing point carries. */
export const FISHING_TRAITS = [
  { id: 'rock', label: '갯바위' },
  { id: 'boat', label: '선상' },
] as const;

export type FishingTrait = (typeof FISHING_TRAITS)[number]['id'];

/** 야구 응원 구역 (일정 고정형). */
export const BASEBALL_ZONES = [
  { id: 'infield', label: '내야' },
  { id: 'outfield', label: '외야' },
  { id: 'cheer', label: '응원석' },
] as const;

export type BaseballZone = (typeof BASEBALL_ZONES)[number]['id'];

export const REGIONS = [
  { id: 'busan', label: '부산' },
  { id: 'ulsan', label: '울산' },
  { id: 'gyeongnam', label: '경남' },
] as const;

export type RegionId = (typeof REGIONS)[number]['id'];

// Every 구·군 (경남은 시·군) of the three regions. Ids are region-qualified because
// names repeat across regions (부산 중구 / 울산 중구).
export const DISTRICTS = [
  { id: 'busan-jung', region: 'busan', label: '중구' },
  { id: 'busan-seo', region: 'busan', label: '서구' },
  { id: 'busan-dong', region: 'busan', label: '동구' },
  { id: 'busan-yeongdo', region: 'busan', label: '영도구' },
  { id: 'busan-busanjin', region: 'busan', label: '부산진구' },
  { id: 'busan-dongnae', region: 'busan', label: '동래구' },
  { id: 'busan-nam', region: 'busan', label: '남구' },
  { id: 'busan-buk', region: 'busan', label: '북구' },
  { id: 'busan-haeundae', region: 'busan', label: '해운대구' },
  { id: 'busan-saha', region: 'busan', label: '사하구' },
  { id: 'busan-geumjeong', region: 'busan', label: '금정구' },
  { id: 'busan-gangseo', region: 'busan', label: '강서구' },
  { id: 'busan-yeonje', region: 'busan', label: '연제구' },
  { id: 'busan-suyeong', region: 'busan', label: '수영구' },
  { id: 'busan-sasang', region: 'busan', label: '사상구' },
  { id: 'busan-gijang', region: 'busan', label: '기장군' },
  { id: 'ulsan-jung', region: 'ulsan', label: '중구' },
  { id: 'ulsan-nam', region: 'ulsan', label: '남구' },
  { id: 'ulsan-dong', region: 'ulsan', label: '동구' },
  { id: 'ulsan-buk', region: 'ulsan', label: '북구' },
  { id: 'ulsan-ulju', region: 'ulsan', label: '울주군' },
  { id: 'gyeongnam-changwon', region: 'gyeongnam', label: '창원시' },
  { id: 'gyeongnam-jinju', region: 'gyeongnam', label: '진주시' },
  { id: 'gyeongnam-tongyeong', region: 'gyeongnam', label: '통영시' },
  { id: 'gyeongnam-sacheon', region: 'gyeongnam', label: '사천시' },
  { id: 'gyeongnam-gimhae', region: 'gyeongnam', label: '김해시' },
  { id: 'gyeongnam-miryang', region: 'gyeongnam', label: '밀양시' },
  { id: 'gyeongnam-geoje', region: 'gyeongnam', label: '거제시' },
  { id: 'gyeongnam-yangsan', region: 'gyeongnam', label: '양산시' },
  { id: 'gyeongnam-uiryeong', region: 'gyeongnam', label: '의령군' },
  { id: 'gyeongnam-haman', region: 'gyeongnam', label: '함안군' },
  { id: 'gyeongnam-changnyeong', region: 'gyeongnam', label: '창녕군' },
  { id: 'gyeongnam-goseong', region: 'gyeongnam', label: '고성군' },
  { id: 'gyeongnam-namhae', region: 'gyeongnam', label: '남해군' },
  { id: 'gyeongnam-hadong', region: 'gyeongnam', label: '하동군' },
  { id: 'gyeongnam-sancheong', region: 'gyeongnam', label: '산청군' },
  { id: 'gyeongnam-hamyang', region: 'gyeongnam', label: '함양군' },
  { id: 'gyeongnam-geochang', region: 'gyeongnam', label: '거창군' },
  { id: 'gyeongnam-hapcheon', region: 'gyeongnam', label: '합천군' },
] as const satisfies readonly { id: string; region: RegionId; label: string }[];

export type DistrictId = (typeof DISTRICTS)[number]['id'];

export const GENDERS = [
  { id: 'female', label: '여성' },
  { id: 'male', label: '남성' },
] as const;

export type Gender = (typeof GENDERS)[number]['id'];

/** Mock social providers of sessions created before the pivot. New logins pick a demo account. */
export type LegacyLoginProvider = 'kakao' | 'naver' | 'google';

// TEMPORARY (removed by the t01 cutover): vocabulary of the mock social login and mock payment.
export const LOGIN_PROVIDERS = [
  { id: 'kakao', label: '카카오' },
  { id: 'naver', label: '네이버' },
  { id: 'google', label: '구글' },
] as const;
export type LoginProvider = (typeof LOGIN_PROVIDERS)[number]['id'];
export const PAYMENT_METHODS = [
  { id: 'easy-pay', label: '간편결제' },
  { id: 'card', label: '신용·체크카드' },
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]['id'];
export const isLoginProvider = (value: unknown): value is LoginProvider =>
  typeof value === 'string' && LOGIN_PROVIDERS.some((p) => p.id === value);
export const isPaymentMethod = (value: unknown): value is PaymentMethod =>
  typeof value === 'string' && PAYMENT_METHODS.some((p) => p.id === value);
export const providerLabel = (id: LoginProvider): string => LOGIN_PROVIDERS.find((p) => p.id === id)?.label ?? id;
export const paymentMethodLabel = (id: PaymentMethod): string => PAYMENT_METHODS.find((p) => p.id === id)?.label ?? id;

/** Profile nickname length limits (characters). */
export const NICKNAME_MIN = 2;
export const NICKNAME_MAX = 12;

export const SKILL_LEVELS = [1, 2, 3, 4] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];

/** 숙련도 1~2는 초보, 3~4는 그 외: the tier the demo weather limits are keyed by. */
export const SKILL_TIERS = [
  { id: 'beginner', label: '초보' },
  { id: 'other', label: '그 외' },
] as const;

export type SkillTier = (typeof SKILL_TIERS)[number]['id'];

export const skillTier = (level: number): SkillTier => (level <= 2 ? 'beginner' : 'other');

/** 근무 형태: 주간 (a weekly pattern) or 교대 (a dated shift table). */
export const WORK_TYPES = [
  { id: 'day', label: '주간' },
  { id: 'shift', label: '교대 근무' },
] as const;

export type WorkType = (typeof WORK_TYPES)[number]['id'];

/**
 * Token ledger entry types and their Korean wallet-history labels. Demo tokens only: `topup` is a
 * grant (가입 지급·관리자 재지급; before the pivot a mock charge) and `release` returns an escrow —
 * neither is money. `refund` exists only on records from before the pivot.
 */
export const LEDGER_ENTRY_TYPES = [
  { id: 'topup', label: '지급' },
  { id: 'refund', label: '이전 모의 환불' },
  { id: 'hold', label: '예치' },
  { id: 'release', label: '반환' },
  { id: 'forfeit', label: '몰수' },
  { id: 'reward', label: '보상' },
  { id: 'unallocated', label: '미배분' },
  { id: 'correction', label: '정정' },
] as const;

export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number]['id'];

/** Why demo tokens were granted. Grants without a kind are mock charges from before the pivot. */
export const TOKEN_GRANT_KINDS = [
  { id: 'signup', label: '가입 지급' },
  { id: 'admin', label: '관리자 재지급' },
] as const;

export type TokenGrantKind = (typeof TOKEN_GRANT_KINDS)[number]['id'];

/** States of mock refunds recorded before the pivot (no new refund can be requested). */
export const REFUND_STATUSES = [
  { id: 'requested', label: '요청됨' },
  { id: 'completed', label: '완료' },
  { id: 'failed', label: '실패' },
] as const;

export type RefundStatus = (typeof REFUND_STATUSES)[number]['id'];

function findById<T extends { id: string }>(list: readonly T[], id: string): T | undefined {
  return list.find((item) => item.id === id);
}

function mustFind<T extends { id: string }>(list: readonly T[], id: string): T {
  const item = findById(list, id);
  if (!item) throw new Error(`Unknown identifier: ${id}`);
  return item;
}

export const isCategoryId = (value: unknown): value is CategoryId =>
  typeof value === 'string' && findById(CATEGORIES, value) !== undefined;
export const isSelectableCategory = (value: unknown): value is SelectableCategoryId =>
  isCategoryId(value) && categoryOf(value).selectable;
export const isMarineCategory = (value: unknown): value is MarineCategoryId =>
  isCategoryId(value) && categoryOf(value).kind === 'conditional';
export const isFishingTrait = (value: unknown): value is FishingTrait =>
  typeof value === 'string' && findById(FISHING_TRAITS, value) !== undefined;
export const isBaseballZone = (value: unknown): value is BaseballZone =>
  typeof value === 'string' && findById(BASEBALL_ZONES, value) !== undefined;
export const isRegionId = (value: unknown): value is RegionId =>
  typeof value === 'string' && findById(REGIONS, value) !== undefined;
export const isDistrictId = (value: unknown): value is DistrictId =>
  typeof value === 'string' && findById(DISTRICTS, value) !== undefined;
export const isGender = (value: unknown): value is Gender =>
  typeof value === 'string' && findById(GENDERS, value) !== undefined;
export const isWorkType = (value: unknown): value is WorkType =>
  typeof value === 'string' && findById(WORK_TYPES, value) !== undefined;

export const categoryLabel = (id: CategoryId): string => mustFind(CATEGORIES, id).label;
export const meetingKindLabel = (id: MeetingKind): string => mustFind(MEETING_KINDS, id).label;
export const fishingTraitLabel = (id: FishingTrait): string => mustFind(FISHING_TRAITS, id).label;
export const baseballZoneLabel = (id: BaseballZone): string => mustFind(BASEBALL_ZONES, id).label;
export const regionLabel = (id: RegionId): string => mustFind(REGIONS, id).label;
export const genderLabel = (id: Gender): string => mustFind(GENDERS, id).label;
export const skillTierLabel = (id: SkillTier): string => mustFind(SKILL_TIERS, id).label;
export const workTypeLabel = (id: WorkType): string => mustFind(WORK_TYPES, id).label;
export const ledgerEntryTypeLabel = (id: LedgerEntryType): string => mustFind(LEDGER_ENTRY_TYPES, id).label;
export const tokenGrantKindLabel = (id: TokenGrantKind): string => mustFind(TOKEN_GRANT_KINDS, id).label;
export const refundStatusLabel = (id: RefundStatus): string => mustFind(REFUND_STATUSES, id).label;
export const districtOf = (id: DistrictId): (typeof DISTRICTS)[number] => mustFind(DISTRICTS, id);

/** "부산 해운대구" */
export const districtLabel = (id: DistrictId): string => {
  const district = districtOf(id);
  return `${regionLabel(district.region)} ${district.label}`;
};

export const districtsOf = (region: RegionId) => DISTRICTS.filter((d) => d.region === region);

// ---------- Matching ----------

/** Format and 성별 구성 of requests stored before the pivot; shown read-only, never matched on. */
export const MATCH_FORMATS = [
  { id: 'offline', label: '오프라인' },
  { id: 'online', label: '온라인' },
] as const;

export type MatchFormat = (typeof MATCH_FORMATS)[number]['id'];

export const GENDER_MIXES = [
  { id: 'any', label: '무관' },
  { id: 'same', label: '동성만' },
  { id: 'mixed', label: '혼성 균형' },
] as const;

export type GenderMix = (typeof GENDER_MIXES)[number]['id'];

/**
 * A request waits (`waiting`), sits in a group proposal until every member answers (`proposed`),
 * belongs to a confirmed meeting (`matched`), lacks the escrow (`needs_charge`, resumed by its
 * owner after a 관리자 재지급), is parked by a 매칭 제한 with its order kept (`on_hold`) or was
 * withdrawn.
 */
export const REQUEST_STATUSES = [
  { id: 'waiting', label: '대기 중' },
  { id: 'proposed', label: '제안 확인 중' },
  { id: 'matched', label: '매칭 완료' },
  { id: 'needs_charge', label: '데모 토큰 부족' },
  { id: 'on_hold', label: '매칭 제한으로 보류' },
  { id: 'withdrawn', label: '대기 취소' },
] as const;

export type RequestStatus = (typeof REQUEST_STATUSES)[number]['id'];

export const WAITING_REASONS = [
  { id: 'not_enough_people', label: '조건이 맞는 인원이 아직 부족합니다' },
  { id: 'schedule_conflict', label: '근무표와 희망 기간이 함께 맞는 시간이 없습니다' },
  { id: 'out_of_travel_range', label: '이동 한도 안에서 함께 갈 수 있는 포인트가 없습니다' },
  { id: 'no_weather_data', label: '유효한 해양·기상 자료가 없어 추천을 보류합니다' },
  { id: 'weather_unfit', label: '희망 기간에 시연용 적합도 기준을 충족하는 시간대가 없습니다' },
  { id: 'no_travel_data', label: '이동시간 자료가 없어 추천을 보류합니다' },
  // TEMPORARY (removed by the t01 cutover): reasons of the pre-pivot engine.
  { id: 'no_common_time', label: '함께 가능한 시간이 겹치지 않습니다' },
  { id: 'hard_condition_mismatch', label: '필수 조건(연령대·성별 구성·숙련도)이 맞지 않습니다' },
  { id: 'no_venue_in_range', label: '이동 범위와 비용 한도 안에 시설이 없습니다' },
] as const;

export type WaitingReason = (typeof WAITING_REASONS)[number]['id'];

export const MEETING_STATUSES = [
  { id: 'confirmed', label: '확정' },
  { id: 'escrow_failed', label: '예치 실패' },
  { id: 'settled', label: '정산 완료' },
  { id: 'cancelled', label: '취소됨' },
] as const;

export type MeetingStatus = (typeof MEETING_STATUSES)[number]['id'];

/** Why a meeting was cancelled. 기상 취소 and 경기 우천취소 never create a 노쇼, a 감점 or a 제한. */
export const CANCEL_CAUSES = [
  { id: 'weather', label: '기상 취소' },
  { id: 'official_rainout', label: '경기 우천취소' },
  { id: 'operator', label: '운영자 취소' },
  { id: 'members', label: '참여 취소로 인원 미달' },
] as const;

export type CancelCause = (typeof CANCEL_CAUSES)[number]['id'];

/**
 * 기상 확인 상태 of a confirmed 조건 탐색형 meeting. `check_needed` (유효 자료 없음) and `checking`
 * (판정 진행 중) hold the 노쇼 정산 until data returns or an operator decides.
 */
export const WEATHER_STATES = [
  { id: 'none', label: '기상 판정 대상 아님' },
  { id: 'ok', label: '시연용 적합도 기준 충족' },
  { id: 'check_needed', label: '기상 확인 필요' },
  { id: 'checking', label: '기상 판정 중' },
  { id: 'cancelled', label: '기상 취소' },
] as const;

export type WeatherState = (typeof WEATHER_STATES)[number]['id'];

export const isMatchFormat = (value: unknown): value is MatchFormat =>
  typeof value === 'string' && findById(MATCH_FORMATS, value) !== undefined;
export const isGenderMix = (value: unknown): value is GenderMix =>
  typeof value === 'string' && findById(GENDER_MIXES, value) !== undefined;
export const isSkillLevel = (value: unknown): value is SkillLevel =>
  typeof value === 'number' && (SKILL_LEVELS as readonly number[]).includes(value);

export const categoryOf = (id: CategoryId): (typeof CATEGORIES)[number] => mustFind(CATEGORIES, id);
export const formatLabel = (id: MatchFormat): string => mustFind(MATCH_FORMATS, id).label;
export const genderMixLabel = (id: GenderMix): string => mustFind(GENDER_MIXES, id).label;
export const requestStatusLabel = (id: RequestStatus): string => mustFind(REQUEST_STATUSES, id).label;
export const waitingReasonLabel = (id: WaitingReason): string => mustFind(WAITING_REASONS, id).label;
export const meetingStatusLabel = (id: MeetingStatus): string => mustFind(MEETING_STATUSES, id).label;
export const cancelCauseLabel = (id: CancelCause): string => mustFind(CANCEL_CAUSES, id).label;
export const weatherStateLabel = (id: WeatherState): string => mustFind(WEATHER_STATES, id).label;
