// 현장 코드 출석 of a current meeting (policy version 2): what a member sees and the answer to a code entry.
// The check-in code itself is never part of these shapes; only the operator route returns it.
import type { AttendanceStatus } from './attendance.ts';

/** 아직 열리지 않음 · 출석 가능 · 출석 완료(예치 반환됨) · 마감 · 취소된 모임. */
export type CheckinPhase = 'not_open' | 'open' | 'attended' | 'closed' | 'cancelled';

export const checkinPhaseLabel = (phase: CheckinPhase): string =>
  ({ not_open: '아직 열리지 않음', open: '출석 가능', attended: '출석 완료', closed: '마감', cancelled: '취소된 모임' })[phase];

export interface QrAttendanceView {
  meetingId: string;
  phase: CheckinPhase;
  startsAt: string;
  /** The window, both ends included (ISO 8601 UTC). */
  opensAt: string;
  closesAt: string;
  /** The demo clock. */
  now: string;
  /** The escrow a correct code returns. */
  escrowTokens: number;
  own: { status: AttendanceStatus; escrowReturned: boolean };
  members: { nickname: string; status: AttendanceStatus }[];
}

export interface CheckinResult {
  /** `already`: the member had attended before this entry; nothing changed. */
  result: 'attended' | 'already';
  message: string;
  attendance: QrAttendanceView;
}

/** `GET /api/operator/meetings/:id/checkin-code`. */
export interface CheckinCodeResponse {
  meetingId: string;
  code: string;
}
