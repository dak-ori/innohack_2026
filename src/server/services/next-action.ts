import type { AppContext } from '../context.ts';
import { nextAction } from '../../shared/next-action.ts';
import { getBalances } from './ledger.ts';
import { getAttendance } from './attendance.ts';
import { ratingOptions } from './ratings.ts';
import { processMeetingClock } from './meeting-clock.ts';
import { isCurrentMeeting } from './noshow-settlement.ts';
import { getQrAttendance } from './qr-attendance.ts';
export function userNextAction(app: AppContext, userId: string) {
  processMeetingClock(app);
  const balance = getBalances(app, userId).available;
  const rows = app.db
    .prepare(
      "SELECT m.id,m.status FROM attendance a JOIN meetings m ON m.id=a.meeting_id WHERE a.user_id=? AND a.status<>'cancelled' AND m.status<>'cancelled' ORDER BY CASE a.status WHEN 'unverified' THEN 0 ELSE 1 END,m.starts_at DESC",
    )
    .all(userId) as { id: string; status: string }[];
  for (const row of rows) {
    if (isCurrentMeeting(app, row.id)) {
      if (row.status === 'settled') continue;
      const data = getQrAttendance(app, row.id, userId);
      return nextAction({ balance, escrow: data.escrowTokens, request: 'matched', meetingId: row.id,
        attendance: data.own.status, windowOpen: data.phase === 'open' });
    }
    const data = getAttendance(app, row.id, userId);
    const ratings = ratingOptions(app, row.id, userId);
    const canRate = ratings.available && ratings.members.some((m) => !m.rated);
    if (row.status === 'settled' && !canRate) continue;
    const time = Date.parse(data.now),
      windowOpen =
        data.category === 'online-study'
          ? time >= Date.parse(data.startsAt) && time < Date.parse(data.endsAt)
          : time >= Date.parse(data.opensAt) && time <= Date.parse(data.closesAt);
    return nextAction({
      balance,
      escrow: app.policy.tokens.escrow,
      request: 'matched',
      meetingId: row.id,
      attendance: data.own.status,
      windowOpen,
      canRate,
    });
  }
  const waiting = app.db
    .prepare("SELECT 1 FROM match_requests WHERE user_id=? AND status IN ('waiting','needs_charge','proposed') LIMIT 1")
    .get(userId);
  return nextAction({ balance, escrow: app.policy.tokens.escrow, request: waiting ? 'waiting' : 'none' });
}
