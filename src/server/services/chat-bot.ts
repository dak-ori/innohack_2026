// The AI manager bot of meetings from before the pivot (FR-07, NFR-04): the room-opening job and
// the replies to `@매니저`. Opening a room only queues the job; it never waits for it. The job
// computes the facts (meeting, 샘플 시설, 샘플 이동시간, 샘플 기상정보), hands them to `app.botWriter` —
// the single text boundary — and posts the three messages in order.
import type { MatchReasons } from '../../shared/api.ts';
import { reasonLines } from '../../shared/match-text.ts';
import { AI_FAILURE_LABELS } from '../integrations/ai/contracts.ts';
import { categoryOf, type CategoryId, type DistrictId, type MeetingKind } from '../../shared/domain.ts';
import { seoulDateKey } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { afterCommit, transaction } from '../db.ts';
import { sampleWeather } from '../sample-weather.ts';
import { BOT_MESSAGE_KINDS, isPrePivotCategory, type BotFacts, type BotMessages } from './bot-sentences.ts';
import { appendMessage, roomExists } from './chat.ts';
import { LEGACY_VENUE_ALTERNATIVES, rankVenues, type VenueLimits } from './legacy-venues.ts';
import { legacyConditions } from './match-requests.ts';
import { listLegacyVenues, travelLookup } from './places.ts';

/** The facts of a legacy room's meeting, computed only from stored data and the sample datasets. */
export function botFacts(app: AppContext, roomId: string): BotFacts {
  const meeting = app.db
    .prepare('SELECT category, starts_at, ends_at, venue_id FROM meetings WHERE id = ?')
    .get(roomId) as { category: CategoryId; starts_at: string; ends_at: string; venue_id: string | null } | undefined;
  if (!meeting) throw new Error(`meeting ${roomId} does not exist`);
  const { category } = meeting;
  if (!isPrePivotCategory(category)) throw new Error(`meeting ${roomId} (${category}) is not from before the pivot`);
  const rows = app.db
    .prepare(
      `SELECT u.nickname, u.district, COALESCE(mm.effective_skill,mm.skill) AS skill, mm.travel_minutes, mm.request_id, r.conditions
       FROM chat_room_members cm
       JOIN users u ON u.id = cm.user_id
       JOIN meeting_members mm ON mm.meeting_id = cm.room_id AND mm.user_id = cm.user_id
       JOIN match_requests r ON r.id = mm.request_id
       WHERE cm.room_id = ? ORDER BY mm.request_id`,
    )
    .all(roomId) as {
    nickname: string;
    district: DistrictId;
    skill: number;
    travel_minutes: number | null;
    request_id: number;
    conditions: string;
  }[];
  // Each member's stored request: its departure and the travel range and cost cap the venue had to satisfy.
  const limits: VenueLimits[] = rows.map((r) => {
    const c = legacyConditions(r.conditions);
    return {
      requestId: r.request_id,
      category,
      departure: c.departure,
      maxTravelMinutes: c.maxTravelMinutes,
      maxExtraCostKrw: c.maxExtraCostKrw,
    };
  });
  const members = rows.map((r, i) => ({
    nickname: r.nickname,
    skill: r.skill,
    district: limits[i]?.departure ?? r.district,
  }));

  const venues = listLegacyVenues(app);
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
        .slice(0, LEGACY_VENUE_ALTERNATIVES)
        .map((ranked) => ({
          name: ranked.venue.name,
          district: ranked.venue.district,
          costKrw: ranked.venue.costKrw,
          worstMinutes: ranked.worst,
        }))
    : [];

  // Weather at the venue; an online meeting has none, so the district most members live in.
  const district = assigned?.district ?? mostCommon(rows.map((r) => r.district));
  const weather = sampleWeather(district, seoulDateKey(meeting.starts_at));
  const { marine, format } = categoryOf(category);
  return {
    category,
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
export async function runBot(app: AppContext, roomId: string, generation = app.generation): Promise<void> {
  if (generation !== app.generation || !roomExists(app, roomId)) return;
  const venueId = currentVenue(app, roomId);
  const facts = await currentFacts(app, roomId, generation);
  if (generation !== app.generation || !roomExists(app, roomId) || currentVenue(app, roomId) !== venueId) return;
  const reasons = computedReasons(app, roomId);
  let messages: BotMessages;
  let summary: { body: string; source: string; label: string; reason: string | null } | null = null;
  if (app.ai) {
    const result = await app.ai.opening(roomId, { facts, reasons }, async () => {
      const prepared = await app.botWriter(facts);
      return {
        icebreaker: prepared.icebreaker.body,
        venue: prepared.venue.body,
        weather: prepared.weather.body,
        summary: reasons.join(' '),
      };
    });
    const sourceLabels = factLabels(facts);
    messages = Object.fromEntries(
      BOT_MESSAGE_KINDS.map((kind) => [
        kind,
        {
          body: result.text[kind],
          labels: [result.label, ...sourceLabels[kind], ...(result.reason ? [AI_FAILURE_LABELS[result.reason]] : [])],
        },
      ]),
    ) as BotMessages;
    summary = { body: result.text.summary, source: result.source, label: result.label, reason: result.reason };
  } else messages = await app.botWriter(facts);
  transaction(app.db, () => {
    if (generation !== app.generation || !roomExists(app, roomId) || currentVenue(app, roomId) !== venueId) return;
    for (const kind of BOT_MESSAGE_KINDS) {
      appendMessage(app, roomId, {
        senderId: null,
        botKey: kind,
        body: messages[kind].body,
        labels: messages[kind].labels,
      });
    }
    if (summary)
      app.db
        .prepare('INSERT OR IGNORE INTO meeting_summaries VALUES (?,?,?,?,?)')
        .run(roomId, summary.body, summary.source, summary.label, summary.reason);
  });
}

/** This bot's facts are the pre-pivot pipeline's, so it speaks only in rooms of legacy meetings. */
function isLegacyRoom(app: AppContext, roomId: string): boolean {
  const row = app.db.prepare('SELECT kind FROM meetings WHERE id = ?').get(roomId) as { kind: MeetingKind } | undefined;
  return row?.kind === 'legacy';
}

/** Queues the bot job once the transaction that opened the room commits. */
export function scheduleBot(app: AppContext, roomId: string): void {
  // Rooms of the new meeting kinds get their briefing from the t04 bot; until then nothing is posted there.
  if (!isLegacyRoom(app, roomId)) return;
  const generation = app.generation;
  afterCommit(app.db, () =>
    app.jobs.enqueue(`chat-bot:${roomId}`, () =>
      app.jobs.background(`chat-bot:${roomId}`, () => runBot(app, roomId, generation)),
    ),
  );
}

function computedReasons(app: AppContext, roomId: string): string[] {
  const row = app.db.prepare('SELECT reasons FROM meetings WHERE id=?').get(roomId) as { reasons: string };
  return reasonLines(JSON.parse(row.reasons) as MatchReasons).map((r) => `최초 매칭 시 ${r.label}: ${r.text}`);
}
function currentVenue(app: AppContext, roomId: string) {
  return app.db.prepare('SELECT venue_id FROM meetings WHERE id=?').get(roomId)?.venue_id;
}
function factLabels(facts: BotFacts) {
  return {
    icebreaker: [],
    venue: facts.online ? ['모의 세션'] : ['샘플 시설', '샘플 이동시간'],
    weather: [facts.weather.source === 'live' ? '실시간 기상정보' : '샘플 기상정보'],
  } as const;
}
async function currentFacts(app: AppContext, roomId: string, generation: number): Promise<BotFacts> {
  const facts = botFacts(app, roomId);
  const venueId = currentVenue(app, roomId);
  if (app.weather && facts.venue) {
    const venue = app.db
      .prepare('SELECT v.lat,v.lng FROM venues v JOIN meetings m ON m.venue_id=v.id WHERE m.id=?')
      .get(roomId) as { lat: number; lng: number };
    const briefing = await app.weather.get({
      latitude: venue.lat,
      longitude: venue.lng,
      meetingStart: facts.startsAt,
      marine: facts.marine,
    });
    if (generation === app.generation && roomExists(app, roomId) && currentVenue(app, roomId) === venueId)
      app.db
        .prepare(
          'INSERT INTO meeting_weather VALUES (?,?) ON CONFLICT(meeting_id) DO UPDATE SET briefing=excluded.briefing',
        )
        .run(roomId, JSON.stringify(briefing));
    facts.weather = {
      ...facts.weather,
      source: briefing.source,
      temperatureC: briefing.values.temperatureC,
      precipitationChancePct: briefing.values.precipitationChancePercent,
      windMs: briefing.values.windSpeedMs,
      waveHeightM: briefing.values.waveHeightM ?? null,
    };
  }
  return facts;
}
/** Queues the reply to a member's `@매니저` message once that message commits. */
export function scheduleMention(app: AppContext, roomId: string, seq: number): void {
  if (!isLegacyRoom(app, roomId)) return;
  const generation = app.generation;
  afterCommit(app.db, () =>
    app.jobs.background(`manager-reply:${roomId}:${seq}`, async () => {
      if (generation !== app.generation || !roomExists(app, roomId)) return;
      const key = `mention:${seq}`;
      if (app.db.prepare('SELECT 1 FROM chat_messages WHERE room_id=? AND bot_key=?').get(roomId, key)) return;
      const venueId = currentVenue(app, roomId);
      const facts = await currentFacts(app, roomId, generation);
      if (generation !== app.generation || !roomExists(app, roomId) || currentVenue(app, roomId) !== venueId) return;
      const recent = app.db
        .prepare(
          "SELECT COALESCE(u.nickname,'AI 매니저') AS nickname,m.body FROM chat_messages m LEFT JOIN users u ON u.id=m.sender_id WHERE m.room_id=? AND m.seq<=? ORDER BY m.seq DESC LIMIT 12",
        )
        .all(roomId, seq) as { nickname: string; body: string }[];
      const prepared = async () => ({
        reply: `${facts.venue ? `장소는 ${facts.venue.name}입니다.` : '앱 안 모의 세션에서 만나요.'} 모임 화면에서 일정과 출석 확인 방식을 확인해 주세요. 개인별 약속은 이 채팅방에서 함께 정해 주세요.`,
      });
      const result = app.ai
        ? await app.ai.reply(
            roomId,
            { facts, reasons: computedReasons(app, roomId), recentMessages: recent.reverse() },
            prepared,
          )
        : { source: 'prepared', label: '준비된 문장', reason: 'no_key' as const, text: await prepared() };
      if (generation !== app.generation || !roomExists(app, roomId) || currentVenue(app, roomId) !== venueId) return;
      appendMessage(app, roomId, {
        senderId: null,
        botKey: key,
        body: result.text.reply,
        labels: [result.label, ...(result.reason ? [AI_FAILURE_LABELS[result.reason]] : [])],
      });
    }),
  );
}
