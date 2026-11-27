import type { CategoryId, DistrictId, MeetingStatus } from './domain.ts';
import type { WeatherBriefing } from './weather.ts';

export type AttendanceStatus = 'pending' | 'verified' | 'unverified' | 'objection_pending' | 'no_show' | 'cancelled';
export const attendanceLabel = (status: AttendanceStatus): string => ({ pending: '확인 대기', verified: '출석 확인', unverified: '출석 미확인', objection_pending: '이의 접수', no_show: '노쇼 확정', cancelled: '참여 취소' })[status];
export interface AttendanceAttempt {
  factor: string; result: string; source: string; lat: number | null; lng: number | null; distance: number | null; createdAt: string;
}
export interface MeetingAttendance {
  weather:WeatherBriefing|null;
  id: string; category: CategoryId; status: MeetingStatus; startsAt: string; endsAt: string; now: string;
  venue: { name: string; address: string; district: DistrictId; lat: number; lng: number } | null;
  opensAt: string; closesAt: string; confirmationEndsAt: string;
  members: { userId: string; nickname: string; status: AttendanceStatus }[];
  own: { status: AttendanceStatus; locationOk: boolean; codeOk: boolean; mock: boolean; returned: boolean; joined: boolean; minutes: number; requiredMinutes: number; attempts: AttendanceAttempt[]; demoLocation: {lat:number;lng:number}|null };
}
