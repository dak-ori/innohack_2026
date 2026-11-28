// Deterministic seed of a fresh database: 8 featured demo accounts and 56 generated virtual users.
// The same code and the same demo day always produce the same rows (no Math.random). Every user is
// signed up through `registerUser`, so each holds exactly the 가입 지급 recorded in the ledger.
// 교대 근무표 are dated from the demo day, which is why the seed reads the demo clock.
import type { DayWork, ProfileInput, ShiftEntry } from '../shared/api.ts';
import { districtOf, type DistrictId, type Gender, type SelectableCategoryId, type SkillLevel } from '../shared/domain.ts';
import { seoulWeekday } from '../shared/schedule.ts';
import { addDays, seoulDateKey } from '../shared/time.ts';
import type { AppContext } from './context.ts';
import { prng } from './prng.ts';
import { insertSeedPlaces } from './seed-places.ts';
import { registerUser } from './services/users.ts';

/** One shift of a rota; `end` at or before `start` ends on the next day. */
interface RotaShift {
  start: string;
  end: string;
  label: string;
}

/** A 교대 근무 pattern by weekday (0 = 일요일 … 6 = 토요일); a missing weekday is a day off. */
type Rota = Partial<Record<number, RotaShift>>;

export type SeedWork = { workType: 'day'; dayWork: DayWork | null } | { workType: 'shift'; rota: Rota };

export interface SeedUser {
  id: string;
  nickname: string;
  birthYear: number;
  gender: Gender;
  district: DistrictId;
  featured: boolean;
  intro: string;
  interests: { category: SelectableCategoryId; skill: SkillLevel }[];
  work: SeedWork;
}

const DAY: RotaShift = { start: '07:00', end: '15:00', label: '주간' };
const EVENING: RotaShift = { start: '15:00', end: '23:00', label: '오후' };
const NIGHT: RotaShift = { start: '23:00', end: '07:00', label: '야간' };

/** 3교대: 월·화 주간, 수·목 오후, 금·토 야간 (자정을 넘겨 다음 날 07:00까지), 일요일 휴무. */
const THREE_SHIFT_ROTA: Rota = { 1: DAY, 2: DAY, 3: EVENING, 4: EVENING, 5: NIGHT, 6: NIGHT };
/** 2교대: 월~수 주간 08:00–20:00, 목~토 야간 20:00–다음 날 08:00, 일요일 휴무. */
const TWO_SHIFT_ROTA: Rota = {
  1: { start: '08:00', end: '20:00', label: '주간' },
  2: { start: '08:00', end: '20:00', label: '주간' },
  3: { start: '08:00', end: '20:00', label: '주간' },
  4: { start: '20:00', end: '08:00', label: '야간' },
  5: { start: '20:00', end: '08:00', label: '야간' },
  6: { start: '20:00', end: '08:00', label: '야간' },
};

const weekdays = (start: string, end: string): SeedWork => ({ workType: 'day', dayWork: { weekdays: [1, 2, 3, 4, 5], start, end } });
const NO_WORK_TIME: SeedWork = { workType: 'day', dayWork: null };

/**
 * The login picker's demo accounts. They carry the product's demo cases:
 * - u01, u06, u07: three 서핑 초보 (숙련도 1–2) around 해운대·수영 with weekday office hours, free on
 *   Saturday morning — the 송정 토요일 오전 group.
 * - u02: the 교대근무자 (울산 산단 3교대); the Friday night shift runs past midnight into Saturday 07:00.
 * - u05: the 광역 이동 persona in 진주, more than 90 sample minutes from every 활동 포인트.
 * - u04, u08: 야구 직관 fans near 사직; u02 and u03 follow 문수 and 창원.
 */
const FEATURED: readonly SeedUser[] = [
  {
    id: 'u01', nickname: '바다타는지수', birthYear: 1997, gender: 'female', district: 'busan-haeundae', featured: true,
    intro: '해운대 직장인, 서핑은 아직 초보라 주말 오전에 함께 탈 사람을 찾아요',
    interests: [{ category: 'surfing', skill: 2 }, { category: 'sup', skill: 1 }],
    work: weekdays('09:00', '18:00'),
  },
  {
    id: 'u02', nickname: '교대근무민호', birthYear: 1993, gender: 'male', district: 'ulsan-nam', featured: true,
    intro: '울산 산단 3교대 근무, 근무표가 비는 날 갯바위 낚시와 문수야구장 직관',
    interests: [{ category: 'fishing', skill: 3 }, { category: 'baseball', skill: 2 }],
    work: { workType: 'shift', rota: THREE_SHIFT_ROTA },
  },
  {
    id: 'u03', nickname: '창원직관하나', birthYear: 1999, gender: 'female', district: 'gyeongnam-changwon', featured: true,
    intro: '창원으로 이직한 신입, 창원NC파크 직관 동행과 SUP 입문 모임을 찾는 중',
    interests: [{ category: 'sup', skill: 1 }, { category: 'baseball', skill: 2 }],
    work: weekdays('08:30', '17:30'),
  },
  {
    id: 'u04', nickname: '사직직관준서', birthYear: 2001, gender: 'male', district: 'busan-dongnae', featured: true,
    intro: '사직야구장 근처에 사는 대학생, 응원석 직관 메이트 구해요',
    interests: [{ category: 'fishing', skill: 1 }, { category: 'baseball', skill: 3 }],
    work: NO_WORK_TIME,
  },
  {
    id: 'u05', nickname: '진주에서서연', birthYear: 2003, gender: 'female', district: 'gyeongnam-jinju', featured: true,
    intro: '진주에서 바다까지 먼 길을 오가는 낚시·스쿠버 입문자',
    interests: [{ category: 'fishing', skill: 2 }, { category: 'scuba', skill: 1 }],
    work: weekdays('10:00', '17:00'),
  },
  {
    id: 'u06', nickname: '광안리파도', birthYear: 1988, gender: 'male', district: 'busan-suyeong', featured: true,
    intro: '광안리에서 SUP를 타다 서핑에 입문한 초보 서퍼',
    interests: [{ category: 'surfing', skill: 2 }, { category: 'sup', skill: 3 }],
    work: weekdays('08:30', '17:30'),
  },
  {
    id: 'u07', nickname: '송정입문유나', birthYear: 1995, gender: 'female', district: 'busan-haeundae', featured: true,
    intro: '송정에서 서핑 강습을 막 끝낸 왕초보',
    interests: [{ category: 'surfing', skill: 1 }],
    work: weekdays('10:00', '19:00'),
  },
  {
    id: 'u08', nickname: '사직응원도윤', birthYear: 1990, gender: 'male', district: 'busan-yeonje', featured: true,
    intro: '사직 홈경기는 빠지지 않는 야구팬, 가끔 기장 선상 낚시',
    interests: [{ category: 'fishing', skill: 2 }, { category: 'baseball', skill: 4 }],
    work: weekdays('09:00', '18:00'),
  },
];

const GENERATED_COUNT = 56;
const SEED_CATEGORIES: readonly SelectableCategoryId[] = ['fishing', 'surfing', 'sup', 'scuba', 'baseball'];
const ADJECTIVES = ['새벽', '주말', '퇴근길', '바닷가', '느긋한', '열정', '꾸준한', '즐거운'] as const;
const NAMES = ['민준', '서윤', '지호', '하은', '도현', '수아', '예준'] as const;
// Rotated so every region and a wide spread of 구·군 appear.
const DISTRICT_POOL: readonly DistrictId[] = [
  'busan-haeundae', 'busan-suyeong', 'busan-busanjin', 'busan-dongnae', 'busan-nam', 'busan-saha',
  'busan-geumjeong', 'busan-yeonje', 'busan-gijang', 'busan-sasang',
  'ulsan-nam', 'ulsan-jung', 'ulsan-dong', 'ulsan-buk', 'ulsan-ulju',
  'gyeongnam-changwon', 'gyeongnam-gimhae', 'gyeongnam-yangsan', 'gyeongnam-jinju', 'gyeongnam-geoje',
  'gyeongnam-tongyeong', 'gyeongnam-miryang',
];
// 근무 형태 of the generated users, by position: half keep office hours, a quarter work shifts.
const WORK_POOL: readonly SeedWork[] = [
  weekdays('09:00', '18:00'),
  { workType: 'shift', rota: THREE_SHIFT_ROTA },
  weekdays('08:00', '17:00'),
  NO_WORK_TIME,
  weekdays('10:00', '19:00'),
  { workType: 'shift', rota: TWO_SHIFT_ROTA },
  weekdays('09:00', '18:00'),
  NO_WORK_TIME,
];

function pick<T>(list: readonly T[], index: number): T {
  const item = list[index % list.length];
  if (item === undefined) throw new Error('pick() from an empty list');
  return item;
}

function generateUsers(): SeedUser[] {
  const random = prng(20261128);
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const users: SeedUser[] = [];
  for (let i = 0; i < GENERATED_COUNT; i += 1) {
    const primary = pick(SEED_CATEGORIES, i);
    const interests: SeedUser['interests'] = [{ category: primary, skill: int(1, 4) as SkillLevel }];
    if (random() < 0.5) {
      // An offset of 1–4 inside five categories never repeats the primary one.
      interests.push({ category: pick(SEED_CATEGORIES, i + int(1, 4)), skill: int(1, 4) as SkillLevel });
    }
    users.push({
      id: `u${String(FEATURED.length + i + 1).padStart(2, '0')}`,
      nickname: `${pick(ADJECTIVES, i)}${pick(NAMES, Math.floor(i / ADJECTIVES.length))}`,
      birthYear: int(1976, 2005),
      gender: random() < 0.5 ? 'female' : 'male',
      district: pick(DISTRICT_POOL, i * 3 + int(0, 2)),
      featured: false,
      intro: '',
      interests,
      work: pick(WORK_POOL, i),
    });
  }
  return users;
}

export const SEED_USERS: readonly SeedUser[] = [...FEATURED, ...generateUsers()];

/** A rota written out as a dated table: from the day before `today` through the 14 days matching can search. */
export const SEED_SHIFT_DAYS = { before: 1, after: 14 } as const;

function shiftTable(rota: Rota, today: string): ShiftEntry[] {
  const shifts: ShiftEntry[] = [];
  for (let offset = -SEED_SHIFT_DAYS.before; offset <= SEED_SHIFT_DAYS.after; offset += 1) {
    const date = addDays(today, offset);
    const shift = rota[seoulWeekday(date)];
    if (shift) shifts.push({ date, ...shift });
  }
  return shifts;
}

/** The profile a seeded user signs up with on the demo day `today` (Seoul date). */
export function seedProfile(user: SeedUser, today: string): ProfileInput {
  return {
    nickname: user.nickname,
    birthYear: user.birthYear,
    gender: user.gender,
    region: districtOf(user.district).region,
    district: user.district,
    departure: user.district,
    interests: user.interests,
    work:
      user.work.workType === 'shift'
        ? { workType: 'shift', dayWork: null, shifts: shiftTable(user.work.rota, today) }
        : { workType: 'day', dayWork: user.work.dayWork, shifts: [] },
  };
}

/**
 * Fills an empty database: signs up every seed user (account, profile, 근무표 and the one-time
 * 가입 지급) and inserts the reference places with the travel table. The caller provides the
 * transaction and has already put the demo clock where the demo day should be.
 */
export function insertSeed(app: AppContext): void {
  const today = seoulDateKey(app.clock.now());
  const markFeatured = app.db.prepare('UPDATE users SET featured = 1, intro = ? WHERE id = ?');
  for (const user of SEED_USERS) {
    const created = registerUser(app, seedProfile(user, today));
    if (created.id !== user.id) throw new Error(`seed user ${user.id} was created as ${created.id}`);
    if (user.featured) markFeatured.run(user.intro, user.id);
  }
  insertSeedPlaces(app.db);
}
