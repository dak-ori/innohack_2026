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

/** "2026년 11월 28일 (토) 09:00" */
export const formatSeoulDateTime = (value: Date | string): string => dateTimeFormat.format(new Date(value));

export const seoulYear = (value: Date): number => Number(yearFormat.format(value));
