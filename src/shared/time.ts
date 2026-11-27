// Display helpers. Every time shown to users is Asia/Seoul.
export const TIME_ZONE = 'Asia/Seoul';

const dateTimeFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const yearFormat = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, year: 'numeric' });
const dateKeyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeKeyFormat = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: TIME_ZONE, month: 'long', day: 'numeric', weekday: 'short' });

/** "2026년 11월 28일 (토) 09:00" */
export const formatSeoulDateTime = (value: Date | string): string => dateTimeFormat.format(new Date(value));

export const seoulYear = (value: Date): number => Number(yearFormat.format(value));

/** Seoul calendar date as "YYYY-MM-DD" (the value of an <input type="date">). */
export const seoulDateKey = (value: Date | string): string => dateKeyFormat.format(new Date(value));

/** Seoul wall-clock time as "HH:MM" (the value of an <input type="time">). */
export const seoulTimeKey = (value: Date | string): string => timeKeyFormat.format(new Date(value));

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_KEY = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * The instant of a Seoul date ("YYYY-MM-DD") and time ("HH:MM"), or null when either is not a
 * real calendar date or time. Asia/Seoul has no daylight saving time: it is always UTC+09:00.
 */
export function seoulInstant(date: string, time: string): Date | null {
  const d = DATE_KEY.exec(date);
  if (!d || !TIME_KEY.test(time)) return null;
  const instant = new Date(`${date}T${time}:00+09:00`);
  if (Number.isNaN(instant.getTime()) || seoulDateKey(instant) !== date) return null;
  return instant;
}

/** "YYYY-MM-DD" shifted by whole days. */
export function addDays(dateKey: string, days: number): string {
  const base = new Date(`${dateKey}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

/** "11월 29일 (일)" */
export const formatSeoulDay = (value: Date | string): string => dayFormat.format(new Date(value));

/** "11월 29일 (일) 10:00–14:00" (the end date is shown too when it differs). */
export function formatSeoulRange(start: Date | string, end: Date | string): string {
  const sameDay = seoulDateKey(start) === seoulDateKey(end);
  const endText = sameDay ? seoulTimeKey(end) : `${formatSeoulDay(end)} ${seoulTimeKey(end)}`;
  return `${formatSeoulDay(start)} ${seoulTimeKey(start)}–${endText}`;
}
