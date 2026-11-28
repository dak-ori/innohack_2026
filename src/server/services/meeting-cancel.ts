// Cancelling a confirmed meeting for a recorded cause (기상 취소, 경기 우천취소, 운영자 취소, 인원 미달).
// One transaction decides it: the meeting must still be `confirmed`, every escrow not yet returned
// goes back in full, the cause and its evidence are stored, and no attendance row is left that a
// later QR scan or no-show job could turn into a penalty. A second call finds the meeting already
// cancelled and does nothing, so nobody is paid or notified twice.
import { cancelCauseLabel, type CancelCause } from '../../shared/domain.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { meetingRow, returnEscrow, type AttendanceRow } from './attendance.ts';
import { appendMessage } from './chat.ts';
import { notify } from './notifications.ts';

export interface MeetingCancellation {
  cause: CancelCause;
  /** The evidence behind the decision (values, limits, sources, times, operator…), stored as JSON. */
  detail: unknown;
  /** One Korean sentence saying why, shown in the notification and the chat notice. */
  notice: string;
}

/**
 * Cancels the meeting and returns every member's remaining escrow. Returns false — changing
 * nothing — when the meeting is no longer `confirmed` (already settled or cancelled): a meeting
 * that was settled is never re-opened by a late cancellation.
 */
export function cancelMeetingForCause(app: AppContext, meetingId: string, cancellation: MeetingCancellation): boolean {
  return transaction(app.db, () => {
    const meeting = meetingRow(app, meetingId);
    if (meeting.status !== 'confirmed') return false;
    const label = cancelCauseLabel(cancellation.cause);
    const members = app.db
      .prepare('SELECT * FROM attendance WHERE meeting_id = ? ORDER BY rowid')
      .all(meetingId) as unknown as AttendanceRow[];
    // A member who already left the meeting has their escrow back and is not part of this decision.
    const affected = members.filter((m) => m.status !== 'cancelled');
    for (const member of affected) returnEscrow(app, meeting, member.user_id, label);
    app.db
      .prepare(
        `UPDATE meetings SET status = 'cancelled', cancel_cause = ?, cancel_detail = ?, cancelled_at = ?,
           weather_state = CASE WHEN ? = 'weather' THEN 'cancelled' ELSE weather_state END
         WHERE id = ?`,
      )
      .run(cancellation.cause, JSON.stringify(cancellation.detail), app.clock.now().toISOString(), cancellation.cause, meetingId);
    app.db.prepare("UPDATE attendance SET status = 'cancelled' WHERE meeting_id = ? AND status <> 'verified'").run(meetingId);
    for (const member of affected) {
      notify(app, member.user_id, {
        type: 'meeting_cancelled',
        title: label,
        body: `${cancellation.notice} 예치한 데모 토큰은 전액 반환되며 노쇼·매너 감점·매칭 제한이 없습니다.`,
        link: `/meetings/${meetingId}`,
      });
    }
    appendMessage(app, meetingId, {
      senderId: null,
      botKey: 'meeting_cancelled',
      body: `${label} · ${cancellation.notice} 예치한 데모 토큰을 전액 반환했습니다. 노쇼·매너 감점·매칭 제한은 없습니다.`,
      labels: ['운영 안내'],
    });
    return true;
  });
}
