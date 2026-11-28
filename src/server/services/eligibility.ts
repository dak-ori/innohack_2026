// 매칭 제한 (참여 자격): a confirmed no-show keeps its user out of new matching for the number of
// days the meeting agreed to. It is an eligibility check, separate from the score: while it lasts
// the user cannot register a request, be put in a proposal or have one confirmed; their waiting
// requests are parked with their place in the queue kept, and their already confirmed meetings stay
// as they are. Nothing here reads a balance, so a 관리자 재지급 never lifts a restriction.
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { storedMeetingPolicy } from './meetings.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The user's 매칭 제한, or null. Every active no-show penalty of a meeting with a stored policy
 * restricts from its confirmation (`penalties.created_at`) for that meeting's `restrictionDays`;
 * several run to the latest end. At the end instant the restriction is over. Reversed penalties
 * and penalties of meetings from before the pivot (no stored policy) restrict nothing.
 */
export function matchingRestriction(app: AppContext, userId: string): { until: string } | null {
  const penalties = app.db
    .prepare(
      `SELECT p.meeting_id AS meetingId, p.created_at AS confirmedAt
       FROM penalties p JOIN meetings m ON m.id = p.meeting_id
       WHERE p.user_id = ? AND p.status = 'active' AND p.reason = 'no_show' AND m.policy IS NOT NULL`,
    )
    .all(userId) as { meetingId: string; confirmedAt: string }[];
  let until: number | null = null;
  for (const penalty of penalties) {
    const policy = storedMeetingPolicy(app, penalty.meetingId);
    if (!policy) continue;
    const end = Date.parse(penalty.confirmedAt) + policy.restrictionDays * DAY_MS;
    if (until === null || end > until) until = end;
  }
  return until !== null && app.clock.now().getTime() < until ? { until: new Date(until).toISOString() } : null;
}

interface QueueRow {
  id: number;
  user_id: string;
}

/** Moves the requests of `from` whose owner is (or is no longer) restricted to `to`; ids never change. */
function move(app: AppContext, from: 'waiting' | 'on_hold', to: 'waiting' | 'on_hold', restricted: boolean): number[] {
  return transaction(app.db, () => {
    const rows = app.db
      .prepare(
        `SELECT id, user_id FROM match_requests
         WHERE status = ? AND kind IN ('conditional', 'fixed') ORDER BY id`,
      )
      .all(from) as unknown as QueueRow[];
    const verdicts = new Map<string, boolean>();
    const update = app.db.prepare('UPDATE match_requests SET status = ?, updated_at = ? WHERE id = ? AND status = ?');
    const now = app.clock.now().toISOString();
    const moved: number[] = [];
    for (const row of rows) {
      let verdict = verdicts.get(row.user_id);
      if (verdict === undefined) {
        verdict = matchingRestriction(app, row.user_id) !== null;
        verdicts.set(row.user_id, verdict);
      }
      if (verdict !== restricted) continue;
      update.run(to, now, row.id, from);
      moved.push(row.id);
    }
    return moved;
  });
}

/**
 * Parks the `waiting` requests of every restricted user as `on_hold`. A request keeps its id and
 * so its place in the queue; confirmed meetings and requests in other states are not touched.
 * Returns the ids parked, in registration order.
 */
export const holdRestrictedRequests = (app: AppContext): number[] => move(app, 'waiting', 'on_hold', true);

/**
 * Returns `on_hold` requests whose owner's restriction has ended to `waiting`, at their original
 * place. The next matching run validates them again like any waiting request (자격·기상·시간).
 * Returns the ids resumed, in registration order.
 */
export const resumeExpiredHolds = (app: AppContext): number[] => move(app, 'on_hold', 'waiting', false);
