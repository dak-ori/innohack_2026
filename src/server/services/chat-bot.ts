// The AI manager bot's room-opening job (FR-07, NFR-04). Confirming a meeting only queues this job;
// it never waits for it. The job computes the facts (meeting, 샘플 시설, 샘플 이동시간, 샘플 기상정보),
// hands them to `app.botWriter` — the single text boundary — and posts the three messages in order.
import type { MatchConditions } from '../../shared/api.ts';
import { categoryOf, type CategoryId, type DistrictId } from '../../shared/domain.ts';
import { seoulDateKey } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { afterCommit, transaction } from '../db.ts';
import { POLICY } from '../policy.ts';
import { sampleWeather } from '../sample-weather.ts';
import { BOT_MESSAGE_KINDS, type BotFacts } from './bot-sentences.ts';
import { appendMessage, roomExists } from './chat.ts';
import { rankVenues } from './match-engine.ts';
import { listVenues, travelLookup } from './places.ts';

/** The facts of a room's meeting, computed only from stored data and the sample datasets. */
export function botFacts(app: AppContext, roomId: string): BotFacts {
  const meeting = app.db.prepare('SELECT category, starts_at, ends_at, venue_id FROM meetings WHERE id = ?').get(roomId) as
    | { category: CategoryId; starts_at: string; ends_at: string; venue_id: string | null }
    | undefined;
  if (!meeting) throw new Error(`meeting ${roomId} does not exist`);
  const rows = app.db
    .prepare(
      `SELECT u.nickname, u.district, mm.skill, mm.travel_minutes, mm.request_id, r.conditions
       FROM chat_room_members cm
       JOIN users u ON u.id = cm.user_id
       JOIN meeting_members mm ON mm.meeting_id = cm.room_id AND mm.user_id = cm.user_id
       JOIN match_requests r ON r.id = mm.request_id
       WHERE cm.room_id = ? ORDER BY mm.request_id`,
    )
    .all(roomId) as { nickname: string; district: DistrictId; skill: number; travel_minutes: number | null; request_id: number; conditions: string }[];
  // Each member's stored request: its departure and the travel range and cost cap the venue had to satisfy.
  const limits = rows.map((r) => ({ ...(JSON.parse(r.conditions) as MatchConditions), requestId: r.request_id }));
  const members = rows.map((r, i) => ({ nickname: r.nickname, skill: r.skill, district: limits[i]?.departure ?? r.district }));

  const venues = listVenues(app);
  const assigned = meeting.venue_id === null ? null : venues.find((v) => v.id === meeting.venue_id);
  if (assigned === undefined) throw new Error(`venue ${meeting.venue_id} of meeting ${roomId} does not exist`);
  const venue = assigned && {
    name: assigned.name,
    district: assigned.district,
    costKrw: assigned.costKrw,
    travel: rows.map((r) => {
      if (r.travel_minutes === null) throw new Error(`offline member ${r.nickname} of ${roomId} has no travel time`);
      return { nickname: r.nickname, minutes: r.travel_minutes };
    }),
  };
  const alternatives = assigned
    ? rankVenues(limits, { venues, travel: travelLookup(app) })
        .filter((ranked) => ranked.venue.id !== assigned.id)
        .slice(0, POLICY.chat.venueAlternatives)
        .map((ranked) => ({ name: ranked.venue.name, district: ranked.venue.district, costKrw: ranked.venue.costKrw, worstMinutes: ranked.worst }))
    : [];

  // Weather at the venue; an online meeting has none, so the district most members live in.
  const district = assigned?.district ?? mostCommon(rows.map((r) => r.district));
  const weather = sampleWeather(district, seoulDateKey(meeting.starts_at));
  const { marine, format } = categoryOf(meeting.category);
  return {
    category: meeting.category,
    online: format === 'online',
    marine,
    startsAt: meeting.starts_at,
    endsAt: meeting.ends_at,
    members,
    venue,
    alternatives,
    weather: { source: 'sample', basis: assigned ? 'venue' : 'members', ...weather },
  };
}

/** The most frequent value; ties go to the one seen first. */
function mostCommon<T>(values: readonly T[]): T {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: T | undefined;
  for (const [v, n] of counts) if (best === undefined || n > (counts.get(best) ?? 0)) best = v;
  if (best === undefined) throw new Error('mostCommon() of an empty list');
  return best;
}

/** Writes and posts the three room-opening messages; a message already posted is not repeated. */
export async function runBot(app: AppContext, roomId: string): Promise<void> {
  if (!roomExists(app, roomId)) return; // the demo was reset since the job was queued
  const messages = await app.botWriter(botFacts(app, roomId));
  transaction(app.db, () => {
    if (!roomExists(app, roomId)) return;
    for (const kind of BOT_MESSAGE_KINDS) {
      appendMessage(app, roomId, { senderId: null, botKey: kind, body: messages[kind].body, labels: messages[kind].labels });
    }
  });
}

/** Queues the bot job once the transaction that opened the room commits. */
export function scheduleBot(app: AppContext, roomId: string): void {
  afterCommit(app.db, () => app.jobs.enqueue(`chat-bot:${roomId}`, () => runBot(app, roomId)));
}
