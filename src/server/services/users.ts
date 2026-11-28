// Users and profiles (FR-01). Authorization (self only) is enforced by the routes.
import {
  CATEGORIES,
  categoryLabel,
  districtOf,
  isCategoryId,
  isDistrictId,
  isGender,
  isRegionId,
  isSelectableCategory,
  isSkillLevel,
  isWorkType,
  NICKNAME_MAX,
  NICKNAME_MIN,
  SELECTABLE_CATEGORIES,
  type CategoryId,
  type DistrictId,
  type Gender,
  type RegionId,
  type SkillLevel,
  type WorkType,
} from '../../shared/domain.ts';
import type { DayWork, Interest, ProfileInput, PublicProfile, ShiftEntry, UserProfile, WorkSchedule } from '../../shared/api.ts';
import { workInterval } from '../../shared/schedule.ts';
import { addDays, seoulDateKey, seoulInstant, seoulYear } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { notFound, validationError } from '../http/errors.ts';
import { grantSignupTokens } from './wallet.ts';

interface PublicRow {
  id: string;
  nickname: string;
  region: RegionId;
  district: DistrictId;
  featured: number;
  intro: string;
}

interface UserRow extends PublicRow {
  birth_year: number;
  gender: Gender;
  /** NULL on accounts from before the pivot: the profile's own district is the 출발지. */
  departure: DistrictId | null;
  work_type: WorkType;
  day_work: string | null;
}

interface InterestRow {
  user_id: string;
  category: CategoryId;
  skill: SkillLevel;
}

const PUBLIC_COLUMNS = 'id, nickname, region, district, featured, intro';
const USER_COLUMNS = `${PUBLIC_COLUMNS}, birth_year, gender, departure, work_type, day_work`;

// Interests are listed in the canonical category order.
const CATEGORY_RANK = new Map<string, number>(CATEGORIES.map((c, index) => [c.id, index]));
const byCategory = (a: Interest, b: Interest) => (CATEGORY_RANK.get(a.category) ?? 0) - (CATEGORY_RANK.get(b.category) ?? 0);

/** Age in Seoul calendar years by the demo clock. */
export const ageOf = (app: AppContext, birthYear: number): number => seoulYear(app.clock.now()) - birthYear;

const toPublic = (row: PublicRow, interests: Interest[]): PublicProfile => ({
  id: row.id,
  nickname: row.nickname,
  region: row.region,
  district: row.district,
  featured: row.featured === 1,
  intro: row.intro,
  interests,
});

/** What other people may see of a profile: no birth year, no gender, no 출발지 and no 근무표. */
export const publicProfile = (user: UserProfile): PublicProfile => ({
  id: user.id,
  nickname: user.nickname,
  region: user.region,
  district: user.district,
  featured: user.featured,
  intro: user.intro,
  interests: user.interests,
});

function readWork(app: AppContext, row: UserRow): WorkSchedule {
  const shifts = app.db
    .prepare(
      'SELECT work_date AS date, start_time AS start, end_time AS "end", label FROM work_shifts WHERE user_id = ? ORDER BY work_date, start_time',
    )
    .all(row.id) as unknown as ShiftEntry[];
  return {
    workType: row.work_type,
    dayWork: row.day_work === null ? null : (JSON.parse(row.day_work) as DayWork),
    shifts: shifts.map((s) => ({ date: s.date, start: s.start, end: s.end, label: s.label })),
  };
}

/** The whole profile, schedule included. Only its owner (and matching, internally) may read it. */
export function findUser(app: AppContext, userId: string): UserProfile | null {
  const row = app.db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(userId) as UserRow | undefined;
  if (!row) return null;
  const interests = (
    app.db.prepare('SELECT category, skill FROM user_interests WHERE user_id = ?').all(userId) as unknown as Interest[]
  )
    .map((i) => ({ category: i.category, skill: i.skill }))
    .sort(byCategory);
  return {
    ...toPublic(row, interests),
    birthYear: row.birth_year,
    gender: row.gender,
    departure: row.departure ?? row.district,
    work: readWork(app, row),
  };
}

export function getUser(app: AppContext, userId: string): UserProfile {
  const user = findUser(app, userId);
  if (!user) throw notFound('사용자를 찾을 수 없습니다.');
  return user;
}

/** All users as others see them, featured personas first, then by id. Schedules are not even read. */
export function listUsers(app: AppContext, options: { featuredOnly?: boolean } = {}): PublicProfile[] {
  const where = options.featuredOnly ? 'WHERE featured = 1' : '';
  const rows = app.db
    .prepare(`SELECT ${PUBLIC_COLUMNS} FROM users ${where} ORDER BY featured DESC, id`)
    .all() as unknown as PublicRow[];
  const interestRows = app.db.prepare('SELECT user_id, category, skill FROM user_interests').all() as unknown as InterestRow[];
  const byUser = new Map<string, Interest[]>();
  for (const r of interestRows) {
    const list = byUser.get(r.user_id) ?? [];
    list.push({ category: r.category, skill: r.skill });
    byUser.set(r.user_id, list);
  }
  return rows.map((row) => toPublic(row, (byUser.get(row.id) ?? []).sort(byCategory)));
}

// ---------- Validation ----------

export const BIRTH_YEAR_MIN = 1940;
/** Youngest allowed age, counted in years of the current demo year. */
export const MIN_AGE = 14;
/**
 * 교대 근무표 limits: the most shifts one profile stores, and how far from today (demo clock, Seoul
 * date) a shift may be dated. Old rows may stay for a year so re-saving a profile never fails on
 * last month's table; matching only ever looks 14 days ahead.
 */
export const SHIFT_LIMITS = { count: 62, pastDays: 366, futureDays: 62 } as const;
/** Longest 근무 이름 ("야간") of a shift, in characters. */
export const SHIFT_LABEL_MAX = 20;

const SELECTABLE_LABELS = SELECTABLE_CATEGORIES.map((c) => c.label).join('·');
const TIME_KEY = /^([01]\d|2[0-3]):[0-5]\d$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isTime = (value: unknown): value is string => typeof value === 'string' && TIME_KEY.test(value);

type Fields = Record<string, string>;

function parseInterests(raw: unknown, fields: Fields): ProfileInput['interests'] {
  if (!Array.isArray(raw)) {
    fields.interests = '종목별 숙련도 목록이 올바르지 않습니다.';
    return [];
  }
  if (raw.length > SELECTABLE_CATEGORIES.length) {
    fields.interests = `종목은 ${SELECTABLE_LABELS} 중에서 한 번씩만 선택할 수 있습니다.`;
    return [];
  }
  const interests: ProfileInput['interests'] = [];
  raw.forEach((item: unknown, index) => {
    const entry = isRecord(item) ? item : {};
    const key = `interests.${index}`;
    const category = entry.category;
    if (!isSelectableCategory(category)) {
      fields[key] = isCategoryId(category)
        ? `${categoryLabel(category)}은(는) 새로 선택할 수 없는 이전 종목입니다. ${SELECTABLE_LABELS} 중에서 선택해 주세요.`
        : `종목은 ${SELECTABLE_LABELS} 중에서 선택해 주세요.`;
    } else if (!isSkillLevel(entry.skill)) {
      fields[key] = '숙련도는 1~4 중에서 선택해 주세요.';
    } else if (interests.some((i) => i.category === category)) {
      fields[key] = '같은 종목을 두 번 선택할 수 없습니다.';
    } else {
      interests.push({ category, skill: entry.skill });
    }
  });
  return interests;
}

function parseDayWork(raw: unknown, fields: Fields): DayWork | null {
  if (raw === null) return null;
  const work = isRecord(raw) ? raw : {};
  const weekdays = work.weekdays;
  const weekdaysValid =
    Array.isArray(weekdays) &&
    weekdays.length >= 1 &&
    weekdays.every((d) => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6) &&
    new Set(weekdays).size === weekdays.length;
  if (!isRecord(raw)) fields['work.dayWork'] = '주간 근무 시간이 올바르지 않습니다. 근무가 없으면 비워 주세요.';
  else if (!weekdaysValid) fields['work.dayWork'] = '근무 요일을 하나 이상, 중복 없이 선택해 주세요.';
  else if (!isTime(work.start) || !isTime(work.end)) fields['work.dayWork'] = '근무 시작·종료 시각을 HH:MM 형식으로 입력해 주세요.';
  else if (work.start === work.end) {
    fields['work.dayWork'] = '근무 시작과 종료 시각이 같을 수 없습니다. 종료가 시작보다 이르면 다음 날 끝나는 근무로 저장됩니다.';
  } else {
    return { weekdays: [...(weekdays as number[])].sort((a, b) => a - b), start: work.start, end: work.end };
  }
  return null;
}

function parseShifts(app: AppContext, raw: unknown, fields: Fields): ShiftEntry[] {
  if (!Array.isArray(raw)) {
    fields['work.shifts'] = '교대 근무표 목록이 올바르지 않습니다.';
    return [];
  }
  if (raw.length > SHIFT_LIMITS.count) {
    fields['work.shifts'] = `교대 근무표는 최대 ${SHIFT_LIMITS.count}건까지 저장할 수 있습니다.`;
    return [];
  }
  const today = seoulDateKey(app.clock.now());
  const earliest = addDays(today, -SHIFT_LIMITS.pastDays);
  const latest = addDays(today, SHIFT_LIMITS.futureDays);
  const parsed: { index: number; shift: ShiftEntry; start: number; end: number }[] = [];
  raw.forEach((item: unknown, index) => {
    const entry = isRecord(item) ? item : {};
    const key = `work.shifts.${index}`;
    const { date, start, end } = entry;
    const label = entry.label === undefined ? '' : entry.label;
    if (typeof date !== 'string' || seoulInstant(date, '00:00') === null) {
      fields[key] = '근무일을 올바른 날짜(YYYY-MM-DD)로 입력해 주세요.';
    } else if (date < earliest || date > latest) {
      fields[key] = `근무일은 ${earliest}부터 ${latest}까지만 입력할 수 있습니다.`;
    } else if (!isTime(start) || !isTime(end)) {
      fields[key] = '근무 시작·종료 시각을 HH:MM 형식으로 입력해 주세요.';
    } else if (start === end) {
      fields[key] = '근무 시작과 종료 시각이 같을 수 없습니다. 종료가 시작보다 이르면 다음 날 끝나는 근무로 저장됩니다.';
    } else if (typeof label !== 'string' || [...label.trim()].length > SHIFT_LABEL_MAX) {
      fields[key] = `근무 이름은 ${SHIFT_LABEL_MAX}자 이내로 입력해 주세요.`;
    } else {
      const interval = workInterval(date, start, end);
      if (!interval) throw new Error(`validated shift ${date} ${start}–${end} has no interval`);
      parsed.push({ index, shift: { date, start, end, label: label.trim() }, ...interval });
    }
  });
  // Two shifts may touch (one ends as the next begins) but never share real time.
  parsed.sort((a, b) => a.start - b.start || a.index - b.index);
  let latestEnding: (typeof parsed)[number] | undefined;
  for (const current of parsed) {
    if (latestEnding && current.start < latestEnding.end) {
      const other = latestEnding.shift;
      fields[`work.shifts.${current.index}`] = `다른 근무(${other.date} ${other.start}–${other.end})와 시간이 겹칩니다.`;
    }
    if (!latestEnding || current.end > latestEnding.end) latestEnding = current;
  }
  return parsed.map((p) => p.shift);
}

function parseWork(app: AppContext, raw: unknown, fields: Fields): WorkSchedule {
  const work = isRecord(raw) ? raw : {};
  if (!isWorkType(work.workType)) fields['work.workType'] = '근무 형태(주간·교대 근무)를 선택해 주세요.';
  return {
    workType: work.workType as WorkType,
    dayWork: parseDayWork(work.dayWork, fields),
    shifts: parseShifts(app, work.shifts, fields),
  };
}

const NO_WORK: WorkSchedule = { workType: 'day', dayWork: null, shifts: [] };

/**
 * Validates untrusted profile input; field errors are Korean messages keyed by field name
 * (`interests.<i>`, `work.workType`, `work.dayWork`, `work.shifts`, `work.shifts.<i>`).
 * With `defaults`, an absent 출발지, 종목 list or 근무표 takes its default (the district, none, no
 * work time) — for accounts created from the five basic fields only. A profile save sends them all.
 */
export function validateProfileInput(app: AppContext, input: unknown, options: { defaults?: boolean } = {}): ProfileInput {
  const raw = isRecord(input) ? input : {};
  const fields: Fields = {};
  const maxBirthYear = seoulYear(app.clock.now()) - MIN_AGE;
  const absent = (value: unknown) => options.defaults === true && value === undefined;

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
  const departure = absent(raw.departure) ? raw.district : raw.departure;
  if (!absent(raw.departure) && !isDistrictId(departure)) fields.departure = '출발지로 쓸 구·군을 선택해 주세요.';
  const interests = absent(raw.interests) ? [] : parseInterests(raw.interests, fields);
  const work = absent(raw.work) ? NO_WORK : parseWork(app, raw.work, fields);

  if (Object.keys(fields).length > 0) throw validationError(fields);
  return {
    nickname,
    birthYear: birthYear as number,
    gender: raw.gender as Gender,
    region: raw.region as RegionId,
    district: raw.district as DistrictId,
    departure: departure as DistrictId,
    interests,
    work,
  };
}

// ---------- Writes ----------

/** Replaces the selectable interests and the shift table. Interests of earlier categories stay as recorded. */
function writeInterestsAndShifts(app: AppContext, userId: string, profile: ProfileInput): void {
  const selectable = SELECTABLE_CATEGORIES.map((c) => c.id);
  app.db
    .prepare(`DELETE FROM user_interests WHERE user_id = ? AND category IN (${selectable.map(() => '?').join(', ')})`)
    .run(userId, ...selectable);
  const insertInterest = app.db.prepare('INSERT INTO user_interests (user_id, category, skill) VALUES (?, ?, ?)');
  for (const interest of profile.interests) insertInterest.run(userId, interest.category, interest.skill);

  app.db.prepare('DELETE FROM work_shifts WHERE user_id = ?').run(userId);
  const insertShift = app.db.prepare(
    'INSERT INTO work_shifts (user_id, work_date, start_time, end_time, label) VALUES (?, ?, ?, ?, ?)',
  );
  for (const shift of profile.work.shifts) insertShift.run(userId, shift.date, shift.start, shift.end, shift.label);
}

const dayWorkJson = (work: WorkSchedule): string | null => (work.dayWork ? JSON.stringify(work.dayWork) : null);

export function updateProfile(app: AppContext, userId: string, input: unknown): UserProfile {
  getUser(app, userId);
  const profile = validateProfileInput(app, input);
  return transaction(app.db, () => {
    app.db
      .prepare(
        `UPDATE users SET nickname = ?, birth_year = ?, gender = ?, region = ?, district = ?, departure = ?, work_type = ?, day_work = ?
         WHERE id = ?`,
      )
      .run(
        profile.nickname, profile.birthYear, profile.gender, profile.region, profile.district, profile.departure,
        profile.work.workType, dayWorkJson(profile.work), userId,
      );
    writeInterestsAndShifts(app, userId, profile);
    return getUser(app, userId);
  });
}

/**
 * Creates an account with the next free `uNN` id and nothing else: no tokens are granted. Fixtures
 * of earlier records use this; a real sign-up goes through `registerUser`.
 */
export function createUser(app: AppContext, input: unknown): UserProfile {
  const profile = validateProfileInput(app, input, { defaults: true });
  return transaction(app.db, () => {
    const { n } = app.db
      .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(id, 2) AS INTEGER)), 0) AS n FROM users WHERE id GLOB 'u[0-9]*'")
      .get() as { n: number };
    const id = `u${String(n + 1).padStart(2, '0')}`;
    app.db
      .prepare(
        `INSERT INTO users (id, nickname, birth_year, gender, region, district, departure, work_type, day_work, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, profile.nickname, profile.birthYear, profile.gender, profile.region, profile.district, profile.departure,
        profile.work.workType, dayWorkJson(profile.work), app.clock.now().toISOString(),
      );
    writeInterestsAndShifts(app, id, profile);
    return getUser(app, id);
  });
}

/** 신규 가입: the account and its one-time 가입 지급, together or not at all. */
export function registerUser(app: AppContext, input: unknown): UserProfile {
  return transaction(app.db, () => {
    const user = createUser(app, input);
    grantSignupTokens(app, user.id);
    return user;
  });
}
