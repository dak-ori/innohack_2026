// The overview of a meeting for one of its members: what the meeting screen needs to choose the
// screen (a meeting from before the pivot or a current one) and to show the summary of a current
// meeting. Everything is read from stored rows; nothing is computed again.
import type { MeetingOverview } from '../../shared/consent.ts';
import type { BaseballZone, CancelCause, CategoryId, MeetingKind, MeetingStatus, WeatherState } from '../../shared/domain.ts';
import type { MatchFacts } from '../../shared/matching.ts';
import type { AppContext } from '../context.ts';
import { forbidden, notFound } from '../http/errors.ts';
import type { MeetingPolicy } from '../policy.ts';
import { getGame } from './baseball.ts';
import { meetingPlace } from './consent.ts';

interface OverviewRow {
  id: string;
  kind: MeetingKind;
  category: CategoryId;
  status: MeetingStatus;
  starts_at: string;
  ends_at: string;
  venue_id: string | null;
  escrow_amount: number;
  reasons: string;
  policy: string | null;
  game_id: string | null;
  zone: BaseballZone | null;
  cancel_cause: CancelCause | null;
  cancel_detail: string | null;
  cancelled_at: string | null;
  weather_state: WeatherState;
}

/** The viewer's escrow for the meeting, from the ledger: held, returned or forfeited. */
function escrowState(app: AppContext, meetingId: string, userId: string): MeetingOverview['escrow']['state'] {
  const rows = app.db
    .prepare(
      `SELECT e.type, SUM(e.amount) AS total FROM ledger_entries e
       WHERE e.meeting_id = ? AND e.user_id = ? AND e.type IN ('hold', 'release', 'forfeit')
         AND NOT EXISTS (SELECT 1 FROM ledger_entries c WHERE c.corrects_entry_id = e.id)
       GROUP BY e.type`,
    )
    .all(meetingId, userId) as { type: 'hold' | 'release' | 'forfeit'; total: number }[];
  const total = (type: string): number => rows.find((r) => r.type === type)?.total ?? 0;
  if (total('hold') - total('release') - total('forfeit') > 0) return 'held';
  return total('forfeit') > 0 ? 'forfeited' : 'returned';
}

/** The stored cancel evidence as members may see it: every `operatorId` field is left out, at any depth. */
function withoutOperator(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutOperator);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'operatorId')
      .map(([key, inner]) => [key, withoutOperator(inner)]),
  );
}

/** 404 for a meeting that does not exist, 403 for anyone who is not one of its members. */
export function meetingOverview(app: AppContext, meetingId: string, userId: string): MeetingOverview {
  const meeting = app.db
    .prepare(
      `SELECT id, kind, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, policy, game_id, zone,
              cancel_cause, cancel_detail, cancelled_at, weather_state
       FROM meetings WHERE id = ?`,
    )
    .get(meetingId) as OverviewRow | undefined;
  if (!meeting || meeting.status === 'escrow_failed') throw notFound('확정된 모임을 찾을 수 없습니다.');
  const rows = app.db
    .prepare(
      `SELECT mm.user_id AS userId, u.nickname, mm.skill, mm.manner, mm.travel_minutes AS travelMinutes
       FROM meeting_members mm JOIN users u ON u.id = mm.user_id
       WHERE mm.meeting_id = ? ORDER BY mm.request_id`,
    )
    .all(meetingId) as { userId: string; nickname: string; skill: number; manner: number; travelMinutes: number | null }[];
  if (!rows.some((r) => r.userId === userId)) throw forbidden('모임 멤버만 볼 수 있습니다.');
  const current = meeting.kind !== 'legacy';
  return {
    id: meeting.id,
    kind: meeting.kind,
    category: meeting.category,
    status: meeting.status,
    startsAt: meeting.starts_at,
    endsAt: meeting.ends_at,
    place: meeting.venue_id === null ? null : meetingPlace(app, meeting.venue_id),
    members: rows.map((r) => ({
      nickname: r.nickname,
      skill: r.skill,
      manner: r.manner,
      travelMinutes: r.travelMinutes,
      isMe: r.userId === userId,
    })),
    facts: current ? (JSON.parse(meeting.reasons) as MatchFacts) : null,
    terms: meeting.policy === null ? null : (JSON.parse(meeting.policy) as MeetingPolicy),
    escrow: { amount: meeting.escrow_amount, state: escrowState(app, meetingId, userId) },
    cancel:
      meeting.cancel_cause === null
        ? null
        : {
            cause: meeting.cancel_cause,
            detail: meeting.cancel_detail === null ? null : withoutOperator(JSON.parse(meeting.cancel_detail) as unknown),
            cancelledAt: meeting.cancelled_at,
          },
    weatherState: meeting.weather_state,
    game: meeting.game_id === null ? null : getGame(app, meeting.game_id),
    zone: meeting.zone,
  };
}
