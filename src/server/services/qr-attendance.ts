// 현장 코드 출석 of current meetings (policy version 2): the presenter shows the meeting's check-in
// code and a member enters it inside the window of the meeting's stored policy. No location is
// asked for, accepted or stored. Meetings from before the pivot keep the flow in attendance.ts.
import type { CheckinCodeResponse, CheckinPhase, CheckinResult, QrAttendanceView } from '../../shared/qr-attendance.ts';
import { formatSeoulRange } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { HttpError, validationError } from '../http/errors.ts';
import type { MeetingPolicy } from '../policy.ts';
import { attendanceRow, meetingRow, verifyAttendance, type AttendanceRow, type MeetingRow } from './attendance.ts';
import { storedMeetingPolicy } from './meetings.ts';

/** The stored policy of a current meeting; a meeting from before the pivot is refused. */
function currentPolicy(app: AppContext, meetingId: string): MeetingPolicy {
  const policy = storedMeetingPolicy(app, meetingId);
  if (!policy) {
    throw new HttpError(409, 'legacy_meeting', '개편 이전에 확정된 모임입니다. 기존 출석 화면을 이용해 주세요.');
  }
  return policy;
}

/** From `beforeMinutes` before the start through `afterMinutes` after it, both ends included. */
function checkinWindow(meeting: MeetingRow, policy: MeetingPolicy): { open: number; close: number } {
  const start = Date.parse(meeting.starts_at);
  return { open: start - policy.attendance.beforeMinutes * 60_000, close: start + policy.attendance.afterMinutes * 60_000 };
}

function meetingCode(app: AppContext, meetingId: string): string {
  const row = app.db.prepare('SELECT code FROM meeting_checkin WHERE meeting_id = ?').get(meetingId) as
    | { code: string }
    | undefined;
  if (!row) throw new Error(`meeting ${meetingId} has no check-in code`);
  return row.code;
}

function phaseOf(meeting: MeetingRow, own: AttendanceRow, window: { open: number; close: number }, now: number): CheckinPhase {
  if (meeting.status === 'cancelled') return 'cancelled';
  if (own.status === 'verified') return 'attended';
  if (meeting.status !== 'confirmed' || own.status !== 'pending') return 'closed';
  if (now < window.open) return 'not_open';
  return now <= window.close ? 'open' : 'closed';
}

/** What a member sees: the window, their own state and the other members' states. Never the code. */
export function getQrAttendance(app: AppContext, meetingId: string, userId: string): QrAttendanceView {
  const meeting = meetingRow(app, meetingId);
  const policy = currentPolicy(app, meetingId);
  const own = attendanceRow(app, meetingId, userId);
  const window = checkinWindow(meeting, policy);
  const now = app.clock.now();
  const members = app.db
    .prepare(
      'SELECT u.nickname, a.status FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.meeting_id = ? ORDER BY a.rowid',
    )
    .all(meetingId) as unknown as QrAttendanceView['members'];
  return {
    meetingId,
    phase: phaseOf(meeting, own, window, now.getTime()),
    startsAt: meeting.starts_at,
    opensAt: new Date(window.open).toISOString(),
    closesAt: new Date(window.close).toISOString(),
    now: now.toISOString(),
    escrowTokens: meeting.escrow_amount,
    own: { status: own.status, escrowReturned: own.returned === 1 },
    members,
  };
}

/**
 * A member enters the meeting's check-in code. A correct code inside the window marks the member
 * attended and returns their escrow in full, once; entering it again changes nothing. Refused,
 * writing nothing: a non-member (403), a cancelled or settled meeting, a member who left, a time
 * outside the window and a wrong code.
 */
export function codeCheckin(app: AppContext, meetingId: string, userId: string, input: unknown): CheckinResult {
  const code = (input as { code?: unknown } | undefined)?.code;
  if (typeof code !== 'string' || code.trim() === '') throw validationError({ code: '현장 코드를 입력해 주세요.' });
  // One transaction: the meeting's state is read and the attendance written together, so a
  // cancellation or settlement cannot slip in between.
  const result = transaction(app.db, (): CheckinResult['result'] => {
    const meeting = meetingRow(app, meetingId);
    const policy = currentPolicy(app, meetingId);
    const own = attendanceRow(app, meetingId, userId);
    if (meeting.status === 'cancelled') {
      throw new HttpError(409, 'meeting_cancelled', '취소된 모임은 출석을 받지 않습니다.');
    }
    if (meeting.status !== 'confirmed') {
      throw new HttpError(409, 'meeting_settled', '정산이 끝난 모임은 출석을 받지 않습니다.');
    }
    if (own.status === 'verified') return 'already';
    if (own.status !== 'pending') {
      throw new HttpError(409, 'attendance_closed', '참여를 취소했거나 출석이 마감되어 출석할 수 없습니다.');
    }
    const window = checkinWindow(meeting, policy);
    const now = app.clock.now().getTime();
    if (now < window.open || now > window.close) {
      const range = formatSeoulRange(new Date(window.open), new Date(window.close));
      throw new HttpError(
        409,
        now < window.open ? 'checkin_not_open' : 'checkin_closed',
        `출석은 ${range}(시작 ${policy.attendance.beforeMinutes}분 전부터 시작 ${policy.attendance.afterMinutes}분 후까지)에만 할 수 있습니다.`,
      );
    }
    if (code.trim() !== meetingCode(app, meetingId)) {
      throw validationError({ code: '이 모임의 현장 코드가 아닙니다. 화면에 표시된 코드를 다시 확인해 주세요.' });
    }
    verifyAttendance(app, meeting, userId);
    return 'attended';
  });
  const attendance = getQrAttendance(app, meetingId, userId);
  return {
    result,
    message:
      result === 'attended'
        ? `출석이 확인되어 예치한 데모 토큰 ${attendance.escrowTokens}개를 전액 반환했습니다.`
        : '이미 출석했습니다.',
    attendance,
  };
}

/** 운영자 전용: the code the presenter shows on screen for a current meeting. */
export function checkinCode(app: AppContext, meetingId: string): CheckinCodeResponse {
  meetingRow(app, meetingId);
  currentPolicy(app, meetingId);
  return { meetingId, code: meetingCode(app, meetingId) };
}
