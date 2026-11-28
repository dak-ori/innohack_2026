// Work time as intervals. A WorkSchedule (주간 pattern or 교대 근무표) becomes the instants its owner
// is at work; matching keeps the activity and the round trip out of them. Pure: no clock, no I/O.
import type { DayWork, ShiftEntry, WorkSchedule } from './api.ts';
import { addDays, seoulDateKey, seoulInstant } from './time.ts';

/** Half-open interval of instants, in epoch milliseconds. */
export interface Interval {
  start: number;
  end: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 0 = 일요일 … 6 = 토요일 of a Seoul date "YYYY-MM-DD". */
export const seoulWeekday = (dateKey: string): number => new Date(`${dateKey}T00:00:00Z`).getUTCDay();

/**
 * The work interval that starts on `date` at `start`. An `end` at or before `start` ends on the
 * next day (자정을 넘는 근무). Null when the date or a time is not valid.
 */
export function workInterval(date: string, start: string, end: string): Interval | null {
  const from = seoulInstant(date, start);
  if (!from) return null;
  const to = seoulInstant(end > start ? date : addDays(date, 1), end);
  return to ? { start: from.getTime(), end: to.getTime() } : null;
}

function dayWorkIntervals(work: DayWork, from: number, to: number): Interval[] {
  const intervals: Interval[] = [];
  // A shift that began the day before `from` may still run into the range.
  const last = seoulDateKey(new Date(to));
  for (let date = seoulDateKey(new Date(from - DAY_MS)); date <= last; date = addDays(date, 1)) {
    if (!work.weekdays.includes(seoulWeekday(date))) continue;
    const interval = workInterval(date, work.start, work.end);
    if (interval) intervals.push(interval);
  }
  return intervals;
}

const shiftIntervals = (shifts: readonly ShiftEntry[]): Interval[] =>
  shifts.flatMap((shift) => workInterval(shift.date, shift.start, shift.end) ?? []);

/** Work intervals of `schedule` that overlap [from, to), sorted by start. A schedule with no entries is never at work. */
export function workIntervals(schedule: WorkSchedule, from: number, to: number): Interval[] {
  const all =
    schedule.workType === 'shift'
      ? shiftIntervals(schedule.shifts)
      : schedule.dayWork
        ? dayWorkIntervals(schedule.dayWork, from, to)
        : [];
  return all.filter((i) => i.start < to && i.end > from).sort((a, b) => a.start - b.start);
}

/** Whether [start, end) touches any work interval of the schedule. */
export const overlapsWork = (schedule: WorkSchedule, start: number, end: number): boolean =>
  workIntervals(schedule, start, end).length > 0;

/**
 * Free time around [start, end): how long before `start` the previous work ended and how long
 * after `end` the next work begins, in minutes. Null on a side with no work within `horizonMs`.
 */
export function slackAround(
  schedule: WorkSchedule,
  start: number,
  end: number,
  horizonMs: number = 7 * DAY_MS,
): { beforeMinutes: number | null; afterMinutes: number | null } {
  const nearby = workIntervals(schedule, start - horizonMs, end + horizonMs);
  const before = nearby.filter((i) => i.end <= start).map((i) => start - i.end);
  const after = nearby.filter((i) => i.start >= end).map((i) => i.start - end);
  return {
    beforeMinutes: before.length > 0 ? Math.min(...before) / 60_000 : null,
    afterMinutes: after.length > 0 ? Math.min(...after) / 60_000 : null,
  };
}
