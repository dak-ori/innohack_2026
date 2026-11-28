// 노쇼 정산 of current meetings (policy version 2). Strictly after the attendance window closes
// (start + the stored `afterMinutes`), every member still `pending` is a confirmed no-show: the
// whole escrow is forfeited, `rewardRate` of the forfeited total is shared among the attendees in
// equal whole tokens and everything else stays in the 미배분 account. Attendees already have their
// escrow back from the check-in. Every number comes from the meeting's stored policy snapshot.
//
// One transaction per meeting checks the status and concludes it, so a second run, a cancelled
// meeting or an already settled meeting changes nothing. Meetings from before the pivot
// (version 1) are settled by settlement.ts and are never touched here.
import type { NoShowSettlementView, SettlementOutcome } from '../../shared/noshow-settlement.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { attendanceRow, meetingRow, type AttendanceRow } from './attendance.ts';
import { matchingRestriction } from './eligibility.ts';
import { forfeit, reward, transferToUnallocated } from './ledger.ts';
import { storedMeetingPolicy } from './meetings.ts';
import { notify } from './notifications.ts';

/** True for a meeting confirmed under a stored policy snapshot; false for version 1 or an unknown id. */
export function isCurrentMeeting(app: AppContext, meetingId: string): boolean {
  const row = app.db.prepare('SELECT policy FROM meetings WHERE id = ?').get(meetingId) as
    | { policy: string | null }
    | undefined;
  return row !== undefined && row.policy !== null;
}

const closesAt = (startsAt: string, afterMinutes: number): number => Date.parse(startsAt) + afterMinutes * 60_000;

/**
 * Settles one current meeting when its attendance window has closed. Returns false — changing
 * nothing — for a version 1 meeting, a meeting that is not `confirmed` any more, or one whose
 * window is still open (the closing instant itself is still inside the window).
 */
export function settleCurrentMeeting(app: AppContext, meetingId: string): boolean {
  return transaction(app.db, () => {
    const policy = storedMeetingPolicy(app, meetingId);
    if (!policy) return false;
    const meeting = meetingRow(app, meetingId);
    if (meeting.status !== 'confirmed') return false;
    const now = app.clock.now();
    if (now.getTime() <= closesAt(meeting.starts_at, policy.attendance.afterMinutes)) return false;

    const members = app.db
      .prepare("SELECT * FROM attendance WHERE meeting_id = ? AND status IN ('pending', 'verified') ORDER BY rowid")
      .all(meetingId) as unknown as AttendanceRow[];
    const attendees = members.filter((m) => m.status === 'verified');
    const absentees = members.filter((m) => m.status === 'pending');
    const forfeited = absentees.length * policy.escrowTokens;
    // Whole tokens only. The pool is rounded to 1e-6 first so a rate such as 0.29 cannot lose a token to float error.
    const pool = Math.round(forfeited * policy.rewardRate * 1e6) / 1e6;
    const share = attendees.length > 0 ? Math.floor(pool / attendees.length) : 0;
    const unallocated = forfeited - share * attendees.length;
    const link = `/meetings/${meetingId}`;
    const nowIso = now.toISOString();

    for (const absentee of absentees) {
      forfeit(app, {
        meetingId,
        userId: absentee.user_id,
        amount: policy.escrowTokens,
        idempotencyKey: `settle:${meetingId}:${absentee.user_id}:forfeit`,
      });
    }
    if (share > 0) {
      for (const attendee of attendees) {
        reward(app, {
          meetingId,
          userId: attendee.user_id,
          amount: share,
          idempotencyKey: `settle:${meetingId}:reward:${attendee.user_id}`,
        });
      }
    }
    if (unallocated > 0) {
      transferToUnallocated(app, { meetingId, amount: unallocated, idempotencyKey: `settle:${meetingId}:unallocated` });
    }

    app.db.prepare("UPDATE attendance SET status = 'no_show' WHERE meeting_id = ? AND status = 'pending'").run(meetingId);
    const penalize = app.db.prepare(
      "INSERT INTO penalties (meeting_id, user_id, reason, points, status, created_at) VALUES (?, ?, 'no_show', ?, 'active', ?)",
    );
    for (const absentee of absentees) penalize.run(meetingId, absentee.user_id, policy.penaltyPoints, nowIso);
    app.db.prepare("UPDATE meetings SET status = 'settled', settled_at = ? WHERE id = ?").run(nowIso, meetingId);

    for (const absentee of absentees) {
      const restriction = matchingRestriction(app, absentee.user_id);
      notify(app, absentee.user_id, {
        type: 'no_show_confirmed',
        title: '노쇼 확정',
        body:
          `출석 마감까지 출석하지 않아 예치한 데모 토큰 ${policy.escrowTokens}개가 몰수되고 매너 점수가 ${policy.penaltyPoints}점 감점되었습니다.` +
          (restriction ? ` ${formatSeoulDateTime(restriction.until)}까지 매칭이 제한됩니다.` : ''),
        link,
      });
    }
    for (const attendee of attendees) {
      notify(app, attendee.user_id, {
        type: 'meeting_settled',
        title: '정산 완료',
        body:
          share > 0
            ? `모임 정산이 끝났습니다. 노쇼 몰수분에서 데모 토큰 ${share}개를 보상으로 받았습니다.`
            : '모임 정산이 끝났습니다. 예치한 데모 토큰은 출석 확인 때 반환되었습니다.',
        link,
      });
    }
    return true;
  });
}

/**
 * The clock step: settles every confirmed current meeting whose attendance window has closed,
 * each in its own transaction. Returns the ids settled by this run.
 */
export function settleDueMeetings(app: AppContext): string[] {
  const candidates = app.db
    .prepare("SELECT id FROM meetings WHERE status = 'confirmed' AND policy IS NOT NULL ORDER BY starts_at, id")
    .all() as { id: string }[];
  return candidates.filter(({ id }) => settleCurrentMeeting(app, id)).map(({ id }) => id);
}

const OUTCOMES: Partial<Record<AttendanceRow['status'], SettlementOutcome>> = {
  verified: 'attended',
  no_show: 'no_show',
  cancelled: 'cancelled',
};

/** The settlement of a current meeting as one of its members sees it. Members only (403 otherwise). */
export function noShowSettlementView(app: AppContext, meetingId: string, userId: string): NoShowSettlementView {
  const meeting = meetingRow(app, meetingId);
  attendanceRow(app, meetingId, userId);
  const policy = storedMeetingPolicy(app, meetingId);
  if (!policy) throw new Error(`meeting ${meetingId} has no stored policy`);
  const { settledAt } = app.db.prepare('SELECT settled_at AS settledAt FROM meetings WHERE id = ?').get(meetingId) as {
    settledAt: string | null;
  };
  const rows = app.db
    .prepare(
      `SELECT a.user_id AS userId, u.nickname, a.status, a.returned
       FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.meeting_id = ? ORDER BY a.rowid`,
    )
    .all(meetingId) as { userId: string; nickname: string; status: AttendanceRow['status']; returned: number }[];
  const totals = app.db
    .prepare(
      `SELECT type, user_id AS userId, SUM(amount) AS amount FROM ledger_entries
       WHERE meeting_id = ? AND type IN ('forfeit', 'reward', 'unallocated') GROUP BY type, user_id`,
    )
    .all(meetingId) as { type: 'forfeit' | 'reward' | 'unallocated'; userId: string | null; amount: number }[];
  const amount = (type: string, member: string | null) =>
    totals.find((t) => t.type === type && t.userId === member)?.amount ?? 0;
  return {
    meetingId,
    status: meeting.status,
    attendanceClosesAt: new Date(closesAt(meeting.starts_at, policy.attendance.afterMinutes)).toISOString(),
    settledAt,
    members: rows.map((row) => ({
      userId: row.userId,
      nickname: row.nickname,
      outcome: OUTCOMES[row.status] ?? 'pending',
      returned: row.returned ? meeting.escrow_amount : 0,
      forfeited: amount('forfeit', row.userId),
      reward: amount('reward', row.userId),
    })),
    unallocated: amount('unallocated', null),
    restrictedUntil: matchingRestriction(app, userId)?.until ?? null,
  };
}
