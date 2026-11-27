// Deterministic seed: 8 featured demo personas and 56 generated virtual users.
// The same code always produces the same rows; no clock, no Math.random.
import {
  CATEGORIES,
  districtOf,
  type CategoryId,
  type DistrictId,
  type Gender,
  type SkillLevel,
} from '../shared/domain.ts';
import type { Interest } from '../shared/api.ts';
import { addDays, seoulDateKey } from '../shared/time.ts';
import type { AppContext } from './context.ts';
import type { Db } from './db.ts';
import { topup } from './services/ledger.ts';
import { consentSnapshot, insertRequest, matchDefaults, validateConditions } from './services/match-requests.ts';
import { insertSeedPlaces } from './seed-places.ts';

export interface SeedUser {
  id: string;
  nickname: string;
  birthYear: number;
  gender: Gender;
  district: DistrictId;
  featured: boolean;
  intro: string;
  interests: Interest[];
}

/** Fixed creation timestamp for seeded rows (seed data never reads the clock). */
export const SEED_CREATED_AT = '2026-11-01T00:00:00.000Z';

const FEATURED: readonly SeedUser[] = [
  {
    id: 'u01', nickname: '바다타는지수', birthYear: 1997, gender: 'female', district: 'busan-haeundae', featured: true,
    intro: '송정·해운대에서 주말마다 서핑하는 직장인',
    interests: [{ category: 'surfing', skill: 3 }, { category: 'running', skill: 2 }],
  },
  {
    id: 'u02', nickname: '야간풋살민호', birthYear: 1993, gender: 'male', district: 'ulsan-nam', featured: true,
    intro: '울산 산업단지 교대근무, 퇴근 후 야간 풋살',
    interests: [{ category: 'futsal', skill: 3 }, { category: 'running', skill: 2 }],
  },
  {
    id: 'u03', nickname: '창원러너하나', birthYear: 1999, gender: 'female', district: 'gyeongnam-changwon', featured: true,
    intro: '창원으로 이직한 신입, 저녁 러닝 크루를 찾는 중',
    interests: [{ category: 'running', skill: 2 }, { category: 'boardgame', skill: 1 }],
  },
  {
    id: 'u04', nickname: '보드게임준서', birthYear: 2001, gender: 'male', district: 'busan-geumjeong', featured: true,
    intro: '부산대 재학생, 보드게임 카페 단골',
    interests: [{ category: 'boardgame', skill: 4 }, { category: 'online-study', skill: 2 }],
  },
  {
    id: 'u05', nickname: '공부하는서연', birthYear: 2003, gender: 'female', district: 'gyeongnam-jinju', featured: true,
    intro: '진주 대학생, 온라인 자격증 스터디 참여',
    interests: [{ category: 'online-study', skill: 3 }, { category: 'boardgame', skill: 2 }],
  },
  {
    id: 'u06', nickname: '광안리달림이', birthYear: 1988, gender: 'male', district: 'busan-suyeong', featured: true,
    intro: '광안리 해변 새벽 러닝 10년차',
    interests: [{ category: 'running', skill: 4 }, { category: 'surfing', skill: 2 }],
  },
  {
    id: 'u07', nickname: '김해풋살유나', birthYear: 1995, gender: 'female', district: 'gyeongnam-gimhae', featured: true,
    intro: '김해에서 풋살 시작한 지 2년차',
    interests: [{ category: 'futsal', skill: 2 }, { category: 'online-study', skill: 1 }],
  },
  {
    id: 'u08', nickname: '태화강도윤', birthYear: 1990, gender: 'male', district: 'ulsan-jung', featured: true,
    intro: '태화강 따라 달리는 울산 토박이',
    interests: [{ category: 'running', skill: 3 }, { category: 'futsal', skill: 2 }],
  },
];

const GENERATED_COUNT = 56;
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

/** mulberry32: small deterministic PRNG so the seed is reproducible. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
    const primary = pick(CATEGORIES, i).id;
    const interests: Interest[] = [{ category: primary, skill: int(1, 4) as SkillLevel }];
    if (random() < 0.5) {
      const secondary: CategoryId = pick(CATEGORIES, i + int(1, 4)).id;
      interests.push({ category: secondary, skill: int(1, 4) as SkillLevel });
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
    });
  }
  return users;
}

export const SEED_USERS: readonly SeedUser[] = [...FEATURED, ...generateUsers()];

/** Inserts the seed rows (users, interests, sample places). The caller provides the transaction and an empty database. */
export function insertSeed(db: Db): void {
  const insertUser = db.prepare(
    `INSERT INTO users (id, nickname, birth_year, gender, region, district, featured, intro, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertInterest = db.prepare('INSERT INTO user_interests (user_id, category, skill) VALUES (?, ?, ?)');
  for (const user of SEED_USERS) {
    insertUser.run(
      user.id, user.nickname, user.birthYear, user.gender, districtOf(user.district).region, user.district,
      user.featured ? 1 : 0, user.intro, SEED_CREATED_AT,
    );
    for (const interest of user.interests) insertInterest.run(user.id, interest.category, interest.skill);
  }
  insertSeedPlaces(db);
}

/**
 * The seeded waiting pool. Each category has three virtual users near 부산 해운대 waiting with the
 * condition form's default values, so a featured persona there (u01 바다타는지수) who submits the
 * defaults completes a group of four in every category. u33 waits alone for 보드게임 the day after,
 * 19:00–22:00: submitting that combination yields `not_enough_people`.
 */
export const SEED_POOL: readonly { userId: string; category: CategoryId; window?: { dayOffset: number; start: string; end: string } }[] = [
  { userId: 'u09', category: 'futsal' },
  { userId: 'u47', category: 'futsal' },
  { userId: 'u54', category: 'futsal' },
  { userId: 'u60', category: 'running' },
  { userId: 'u32', category: 'running' },
  { userId: 'u25', category: 'running' },
  { userId: 'u16', category: 'surfing' },
  { userId: 'u61', category: 'surfing' },
  { userId: 'u31', category: 'surfing' },
  { userId: 'u17', category: 'boardgame' },
  { userId: 'u62', category: 'boardgame' },
  { userId: 'u23', category: 'boardgame' },
  { userId: 'u18', category: 'online-study' },
  { userId: 'u28', category: 'online-study' },
  { userId: 'u58', category: 'online-study' },
  { userId: 'u33', category: 'boardgame', window: { dayOffset: 2, start: '19:00', end: '22:00' } },
];

/** Tokens each pool user holds so their escrow succeeds when a group forms. */
export const SEED_POOL_TOKENS = 20;

/**
 * Registers the seeded waiting pool relative to the current demo day (the form's default date),
 * through the same request and ledger services the API uses. Called by the demo reset.
 */
export function insertSeedPool(app: AppContext): void {
  const today = seoulDateKey(app.clock.now());
  for (const entry of SEED_POOL) {
    const defaults = matchDefaults(app, entry.userId)[entry.category];
    const input = entry.window
      ? { ...defaults, windows: [{ date: addDays(today, entry.window.dayOffset), start: entry.window.start, end: entry.window.end }] }
      : defaults;
    const conditions = validateConditions(app, input);
    insertRequest(app, entry.userId, conditions, consentSnapshot(app, conditions));
  }
  for (const userId of new Set(SEED_POOL.map((e) => e.userId))) {
    topup(app, { userId, amount: SEED_POOL_TOKENS, idempotencyKey: `seed:${userId}:topup` });
  }
}
