// Users and profiles (FR-01). Authorization (self only) is enforced by the routes.
import {
  districtOf,
  isDistrictId,
  isGender,
  isRegionId,
  NICKNAME_MAX,
  NICKNAME_MIN,
  type CategoryId,
  type DistrictId,
  type Gender,
  type RegionId,
  type SkillLevel,
} from '../../shared/domain.ts';
import type { Interest, ProfileInput, UserProfile } from '../../shared/api.ts';
import { seoulYear } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { notFound, validationError } from '../http/errors.ts';

interface UserRow {
  id: string;
  nickname: string;
  birth_year: number;
  gender: Gender;
  region: RegionId;
  district: DistrictId;
  featured: number;
  intro: string;
}

interface InterestRow {
  user_id: string;
  category: CategoryId;
  skill: SkillLevel;
}

const USER_COLUMNS = 'id, nickname, birth_year, gender, region, district, featured, intro';

// Interests are listed in the canonical category order.
const CATEGORY_ORDER = `CASE category WHEN 'futsal' THEN 1 WHEN 'running' THEN 2 WHEN 'surfing' THEN 3
  WHEN 'boardgame' THEN 4 ELSE 5 END`;

/** Age in Seoul calendar years by the demo clock. */
export const ageOf = (app: AppContext, birthYear: number): number => seoulYear(app.clock.now()) - birthYear;

function toProfile(row: UserRow, interests: Interest[]): UserProfile {
  return {
    id: row.id,
    nickname: row.nickname,
    birthYear: row.birth_year,
    gender: row.gender,
    region: row.region,
    district: row.district,
    featured: row.featured === 1,
    intro: row.intro,
    interests,
  };
}

export function findUser(app: AppContext, userId: string): UserProfile | null {
  const row = app.db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(userId) as UserRow | undefined;
  if (!row) return null;
  const interests = app.db
    .prepare(`SELECT category, skill FROM user_interests WHERE user_id = ? ORDER BY ${CATEGORY_ORDER}`)
    .all(userId) as unknown as Interest[];
  return toProfile(row, interests);
}

export function getUser(app: AppContext, userId: string): UserProfile {
  const user = findUser(app, userId);
  if (!user) throw notFound('사용자를 찾을 수 없습니다.');
  return user;
}

/** All users, featured personas first, then by id. */
export function listUsers(app: AppContext, options: { featuredOnly?: boolean } = {}): UserProfile[] {
  const where = options.featuredOnly ? 'WHERE featured = 1' : '';
  const rows = app.db
    .prepare(`SELECT ${USER_COLUMNS} FROM users ${where} ORDER BY featured DESC, id`)
    .all() as unknown as UserRow[];
  const interestRows = app.db
    .prepare(`SELECT user_id, category, skill FROM user_interests ORDER BY user_id, ${CATEGORY_ORDER}`)
    .all() as unknown as InterestRow[];
  const byUser = new Map<string, Interest[]>();
  for (const r of interestRows) {
    const list = byUser.get(r.user_id) ?? [];
    list.push({ category: r.category, skill: r.skill });
    byUser.set(r.user_id, list);
  }
  return rows.map((row) => toProfile(row, byUser.get(row.id) ?? []));
}

export const BIRTH_YEAR_MIN = 1940;
/** Youngest allowed age, counted in years of the current demo year. */
export const MIN_AGE = 14;

/** Validates untrusted input; field errors are Korean messages keyed by field name. */
export function validateProfileInput(app: AppContext, input: unknown): ProfileInput {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const maxBirthYear = seoulYear(app.clock.now()) - MIN_AGE;

  const nickname = typeof raw.nickname === 'string' ? raw.nickname.trim() : '';
  const nicknameLength = [...nickname].length;
  if (nicknameLength < NICKNAME_MIN || nicknameLength > NICKNAME_MAX) {
    fields.nickname = `닉네임은 ${NICKNAME_MIN}~${NICKNAME_MAX}자로 입력해 주세요.`;
  }
  const birthYear = raw.birthYear;
  const birthYearValid =
    typeof birthYear === 'number' && Number.isInteger(birthYear) && birthYear >= BIRTH_YEAR_MIN && birthYear <= maxBirthYear;
  if (!birthYearValid) fields.birthYear = `출생연도는 ${BIRTH_YEAR_MIN}년부터 ${maxBirthYear}년 사이로 입력해 주세요.`;
  if (!isGender(raw.gender)) fields.gender = '성별을 선택해 주세요.';
  if (!isRegionId(raw.region)) {
    fields.region = '주 활동 권역(부산·울산·경남)을 선택해 주세요.';
  } else if (!isDistrictId(raw.district) || districtOf(raw.district).region !== raw.region) {
    fields.district = '선택한 권역에 속한 구·군을 선택해 주세요.';
  }

  if (Object.keys(fields).length > 0) throw validationError(fields);
  return {
    nickname,
    birthYear: birthYear as number,
    gender: raw.gender as Gender,
    region: raw.region as RegionId,
    district: raw.district as DistrictId,
  };
}

export function updateProfile(app: AppContext, userId: string, input: unknown): UserProfile {
  getUser(app, userId);
  const profile = validateProfileInput(app, input);
  app.db
    .prepare('UPDATE users SET nickname = ?, birth_year = ?, gender = ?, region = ?, district = ? WHERE id = ?')
    .run(profile.nickname, profile.birthYear, profile.gender, profile.region, profile.district, userId);
  return getUser(app, userId);
}

/** Creates a user with the next free `uNN` id — for scenario and test fixtures (A, B, C, …). */
export function createUser(app: AppContext, input: unknown): UserProfile {
  const profile = validateProfileInput(app, input);
  return transaction(app.db, () => {
    const { n } = app.db
      .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(id, 2) AS INTEGER)), 0) AS n FROM users WHERE id GLOB 'u[0-9]*'")
      .get() as { n: number };
    const id = `u${String(n + 1).padStart(2, '0')}`;
    app.db
      .prepare('INSERT INTO users (id, nickname, birth_year, gender, region, district, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, profile.nickname, profile.birthYear, profile.gender, profile.region, profile.district, app.clock.now().toISOString());
    return getUser(app, id);
  });
}
