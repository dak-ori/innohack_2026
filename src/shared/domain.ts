// Shared vocabulary used by the server, the client, the seed and scenarios.
// Identifiers are the exact ones fixed in the product constraints; labels are Korean UI text.

export const CATEGORIES = [
  { id: 'futsal', label: '풋살', format: 'offline', teamSport: true, marine: false },
  { id: 'running', label: '러닝', format: 'offline', teamSport: false, marine: false },
  { id: 'surfing', label: '서핑', format: 'offline', teamSport: false, marine: true },
  { id: 'boardgame', label: '보드게임', format: 'offline', teamSport: false, marine: false },
  { id: 'online-study', label: '온라인 스터디', format: 'online', teamSport: false, marine: false },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]['id'];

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

export const LOGIN_PROVIDERS = [
  { id: 'kakao', label: '카카오' },
  { id: 'naver', label: '네이버' },
  { id: 'google', label: '구글' },
] as const;

export type LoginProvider = (typeof LOGIN_PROVIDERS)[number]['id'];

/** Profile nickname length limits (characters). */
export const NICKNAME_MIN = 2;
export const NICKNAME_MAX = 12;

export const SKILL_LEVELS = [1, 2, 3, 4] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];

/** Token ledger entry types and their Korean wallet-history labels. */
export const LEDGER_ENTRY_TYPES = [
  { id: 'topup', label: '충전' },
  { id: 'refund', label: '환불' },
  { id: 'hold', label: '예치' },
  { id: 'release', label: '반환' },
  { id: 'forfeit', label: '몰수' },
  { id: 'reward', label: '보상' },
  { id: 'unallocated', label: '미배분' },
  { id: 'correction', label: '정정' },
] as const;

export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number]['id'];

/** Choices on the mock top-up payment sheet (모의 충전; nothing is charged). */
export const PAYMENT_METHODS = [
  { id: 'easy-pay', label: '간편결제' },
  { id: 'card', label: '신용·체크카드' },
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number]['id'];

/** Mock refund (모의 환불) states. */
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
export const isRegionId = (value: unknown): value is RegionId =>
  typeof value === 'string' && findById(REGIONS, value) !== undefined;
export const isDistrictId = (value: unknown): value is DistrictId =>
  typeof value === 'string' && findById(DISTRICTS, value) !== undefined;
export const isGender = (value: unknown): value is Gender =>
  typeof value === 'string' && findById(GENDERS, value) !== undefined;
export const isLoginProvider = (value: unknown): value is LoginProvider =>
  typeof value === 'string' && findById(LOGIN_PROVIDERS, value) !== undefined;
export const isPaymentMethod = (value: unknown): value is PaymentMethod =>
  typeof value === 'string' && findById(PAYMENT_METHODS, value) !== undefined;

export const categoryLabel = (id: CategoryId): string => mustFind(CATEGORIES, id).label;
export const regionLabel = (id: RegionId): string => mustFind(REGIONS, id).label;
export const genderLabel = (id: Gender): string => mustFind(GENDERS, id).label;
export const providerLabel = (id: LoginProvider): string => mustFind(LOGIN_PROVIDERS, id).label;
export const ledgerEntryTypeLabel = (id: LedgerEntryType): string => mustFind(LEDGER_ENTRY_TYPES, id).label;
export const paymentMethodLabel = (id: PaymentMethod): string => mustFind(PAYMENT_METHODS, id).label;
export const refundStatusLabel = (id: RefundStatus): string => mustFind(REFUND_STATUSES, id).label;
export const districtOf = (id: DistrictId): (typeof DISTRICTS)[number] => mustFind(DISTRICTS, id);

/** "부산 해운대구" */
export const districtLabel = (id: DistrictId): string => {
  const district = districtOf(id);
  return `${regionLabel(district.region)} ${district.label}`;
};

export const districtsOf = (region: RegionId) => DISTRICTS.filter((d) => d.region === region);
