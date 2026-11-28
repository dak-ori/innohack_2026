// What is left of the pre-pivot matching run: reading a meeting's status. Groups are now planned by
// the conditional engine and confirmed through `confirmMeeting` (services/meetings.ts).
import type { MeetingStatus } from '../../shared/domain.ts';
import type { AppContext } from '../context.ts';
import { notFound } from '../http/errors.ts';

export function meetingStatus(app: AppContext, meetingId: string): MeetingStatus {
  const row = app.db.prepare('SELECT status FROM meetings WHERE id = ?').get(meetingId) as
    | { status: MeetingStatus }
    | undefined;
  if (!row) throw notFound('모임을 찾을 수 없습니다.');
  return row.status;
}
