// The profile screen's form state (FR-01) and its conversion to and from the API shapes.
// Values are sent as entered: the server validates, and its field errors are mapped back to the
// inputs here (`interests.<i>` and `work.shifts.<i>` name positions in what was sent).
import type { DayWork, Interest, UserProfile, WorkSchedule } from '../../shared/api.ts';
import {
  categoryOf,
  SELECTABLE_CATEGORIES,
  type DistrictId,
  type SelectableCategoryId,
  type SkillLevel,
  type WorkType,
} from '../../shared/domain.ts';
import { basicsBody, type BasicFields } from '../components/ProfileBasics.tsx';

/** One selectable category: whether the user does it, and their 숙련도. */
export interface SkillChoice {
  category: SelectableCategoryId;
  on: boolean;
  skill: SkillLevel;
}

/** One row of the 교대 근무표 editor. `key` identifies the row while it is edited. */
export interface ShiftRow {
  key: number;
  date: string;
  start: string;
  end: string;
  label: string;
}

export interface WorkForm {
  workType: WorkType;
  /** 주간: whether work hours are entered at all; false is "근무표 미입력". */
  dayEntered: boolean;
  /** 0 = 일요일 … 6 = 토요일. */
  weekdays: number[];
  dayStart: string;
  dayEnd: string;
  shifts: ShiftRow[];
}

export interface ProfileForm {
  basics: BasicFields;
  departure: DistrictId;
  /** In the order of `SELECTABLE_CATEGORIES`. */
  skills: SkillChoice[];
  work: WorkForm;
}

let rowSequence = 0;
/** A row key that is never reused on this page, so a stale row error cannot land on a new row. */
export const nextRowKey = (): number => rowSequence++;

/** What the 주간 editor starts from when no hours are stored; nothing is saved until the user turns it on. */
const DAY_WORK_STARTING_POINT: DayWork = { weekdays: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' };

export function toForm(user: UserProfile): ProfileForm {
  const day = user.work.dayWork ?? DAY_WORK_STARTING_POINT;
  return {
    basics: {
      nickname: user.nickname,
      birthYear: String(user.birthYear),
      gender: user.gender,
      region: user.region,
      district: user.district,
    },
    departure: user.departure,
    skills: SELECTABLE_CATEGORIES.map((c) => {
      const stored = user.interests.find((i) => i.category === c.id);
      // A category that is switched on later starts at 숙련도 1 until the user picks a level.
      return { category: c.id, on: stored !== undefined, skill: stored?.skill ?? 1 };
    }),
    work: {
      workType: user.work.workType,
      dayEntered: user.work.dayWork !== null,
      weekdays: day.weekdays,
      dayStart: day.start,
      dayEnd: day.end,
      shifts: user.work.shifts.map((shift) => ({ key: nextRowKey(), ...shift })),
    },
  };
}

/** Stored interests in a category from before the pivot: shown read-only, never sent. */
export const legacyInterests = (user: UserProfile): Interest[] =>
  user.interests.filter((i) => !categoryOf(i.category).selectable);

/** The request body and the positions its indexed field errors refer to. */
export interface ProfileSubmission {
  body: ReturnType<typeof basicsBody> & {
    departure: DistrictId;
    interests: { category: SelectableCategoryId; skill: SkillLevel }[];
    work: WorkSchedule;
  };
  /** `shiftKeys[i]` is the editor row sent as `work.shifts[i]`. */
  shiftKeys: number[];
}

/**
 * Only the schedule of the chosen 근무 형태 is sent (`dayWork` for 주간, `shifts` for 교대); the
 * other one is sent empty. Shifts go out ordered by date, then start, as the server stores them.
 */
function toSchedule(work: WorkForm): { schedule: WorkSchedule; shiftKeys: number[] } {
  if (work.workType === 'day') {
    const dayWork = work.dayEntered
      ? { weekdays: [...work.weekdays].sort((a, b) => a - b), start: work.dayStart, end: work.dayEnd }
      : null;
    return { schedule: { workType: 'day', dayWork, shifts: [] }, shiftKeys: [] };
  }
  const rows = [...work.shifts].sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  return {
    schedule: {
      workType: 'shift',
      dayWork: null,
      shifts: rows.map(({ date, start, end, label }) => ({ date, start, end, label: label.trim() })),
    },
    shiftKeys: rows.map((row) => row.key),
  };
}

export function toSubmission(form: ProfileForm): ProfileSubmission {
  const { schedule, shiftKeys } = toSchedule(form.work);
  return {
    body: {
      ...basicsBody(form.basics),
      departure: form.departure,
      interests: form.skills.filter((s) => s.on).map(({ category, skill }) => ({ category, skill })),
      work: schedule,
    },
    shiftKeys,
  };
}

/** Server field errors placed where the screen shows them. */
export interface ProfileErrors {
  /** Errors of inputs addressed by their field name (`nickname`, `departure`, `interests`, `work.dayWork`, …). */
  fields: Record<string, string>;
  /** `interests.<i>` by category. */
  skills: Partial<Record<SelectableCategoryId, string>>;
  /** `work.shifts.<i>` by editor row key. */
  shifts: Record<number, string>;
  /** Messages whose field has no input on the screen; shown with the save result so none is lost. */
  other: string[];
}

export const NO_ERRORS: ProfileErrors = { fields: {}, skills: {}, shifts: {}, other: [] };

const SHOWN_FIELDS = ['nickname', 'birthYear', 'gender', 'region', 'district', 'departure', 'interests', 'work.workType'];

export function placeErrors(fields: Record<string, string>, submission: ProfileSubmission): ProfileErrors {
  const placed: ProfileErrors = { fields: {}, skills: {}, shifts: {}, other: [] };
  // Only the editor of the sent 근무 형태 is on screen.
  const shown = new Set([...SHOWN_FIELDS, submission.body.work.workType === 'day' ? 'work.dayWork' : 'work.shifts']);
  for (const [name, message] of Object.entries(fields)) {
    const interest = /^interests\.(\d+)$/.exec(name);
    const shift = /^work\.shifts\.(\d+)$/.exec(name);
    const category = interest ? submission.body.interests[Number(interest[1])]?.category : undefined;
    const rowKey = shift ? submission.shiftKeys[Number(shift[1])] : undefined;
    if (category !== undefined) placed.skills[category] = message;
    else if (rowKey !== undefined) placed.shifts[rowKey] = message;
    else if (shown.has(name)) placed.fields[name] = message;
    else placed.other.push(message);
  }
  return placed;
}
