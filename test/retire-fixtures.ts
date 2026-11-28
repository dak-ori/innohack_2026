// Records from before the marine-weather pivot, written exactly as the retired pipeline stored them
// (a legacy request with the old condition form's JSON, a `policy_version = 1` meeting with its
// members and 매칭 이유). Nothing creates such records any more, so the rows are inserted directly;
// the escrow, the chat room, the attendance rows and the opening bot go through the real services.
// The fixture brings its own users, 샘플 시설 and 샘플 이동시간, so it does not depend on the seed.
import type { CategoryId, DistrictId, Gender } from '../src/shared/domain.ts';
import { districtOf } from '../src/shared/domain.ts';
import type { AppContext } from '../src/server/context.ts';
import { transaction } from '../src/server/db.ts';
import { createRoom } from '../src/server/services/chat.ts';
import { scheduleBot } from '../src/server/services/chat-bot.ts';
import { holdGroup, topup } from '../src/server/services/ledger.ts';

/** The escrow every member of a pre-pivot meeting agreed to (stored as `meetings.escrow_amount`). */
export const LEGACY_ESCROW = 6;

/** The 샘플 시설 the fixture installs (kind 'legacy'). */
export const LEGACY_VENUES = [
  { id: 'lv-futsal-haeundae', name: '기록 풋살장 가', category: 'futsal', district: 'busan-haeundae', lat: 35.1689, lng: 129.1571, costKrw: 8000 },
  { id: 'lv-futsal-suyeong', name: '기록 풋살장 나', category: 'futsal', district: 'busan-suyeong', lat: 35.1532, lng: 129.1186, costKrw: 7000 },
  { id: 'lv-futsal-busanjin', name: '기록 풋살장 다', category: 'futsal', district: 'busan-busanjin', lat: 35.1578, lng: 129.0597, costKrw: 9000 },
  // Closest of all, but above every fixture member's 10,000원 cost cap.
  { id: 'lv-futsal-premium', name: '기록 풋살장 라', category: 'futsal', district: 'busan-haeundae', lat: 35.1601, lng: 129.1602, costKrw: 20000 },
  { id: 'lv-surfing-songjeong', name: '기록 서핑 스쿨 가', category: 'surfing', district: 'busan-haeundae', lat: 35.1786, lng: 129.1997, costKrw: 9000 },
  { id: 'lv-surfing-gijang', name: '기록 서핑 스쿨 나', category: 'surfing', district: 'busan-gijang', lat: 35.3189, lng: 129.2647, costKrw: 9000 },
] as const satisfies readonly { id: string; name: string; category: CategoryId; district: DistrictId; lat: number; lng: number; costKrw: number }[];

/** 샘플 이동시간 between the fixture's districts, in minutes (symmetric; 15 inside a district). */
const TRAVEL: readonly (readonly [DistrictId, DistrictId, number])[] = [
  ['busan-haeundae', 'busan-suyeong', 25],
  ['busan-haeundae', 'busan-busanjin', 35],
  ['busan-haeundae', 'busan-gijang', 30],
  ['busan-suyeong', 'busan-busanjin', 20],
  ['busan-suyeong', 'busan-gijang', 45],
  ['busan-busanjin', 'busan-gijang', 55],
];
const DISTRICTS: readonly DistrictId[] = ['busan-haeundae', 'busan-suyeong', 'busan-busanjin', 'busan-gijang'];

/** Replaces the 샘플 시설 and the 샘플 이동시간 table with the fixture's known set. */
export function installLegacyPlaces(app: AppContext): void {
  transaction(app.db, () => {
    app.db.exec("DELETE FROM travel_times; DELETE FROM venues WHERE kind = 'legacy'");
    const venue = app.db.prepare('INSERT INTO venues (id, name, category, district, lat, lng, cost_krw) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const v of LEGACY_VENUES) venue.run(v.id, v.name, v.category, v.district, v.lat, v.lng, v.costKrw);
    const travel = app.db.prepare('INSERT INTO travel_times (from_district, to_district, minutes) VALUES (?, ?, ?)');
    for (const d of DISTRICTS) travel.run(d, d, 15);
    for (const [a, b, minutes] of TRAVEL) {
      travel.run(a, b, minutes);
      travel.run(b, a, minutes);
    }
  });
}

/** A user row as the pre-pivot sign-up stored it, holding `tokens`. */
export function legacyUser(
  app: AppContext,
  id: string,
  options: { tokens: number; district?: DistrictId; birthYear?: number; gender?: Gender },
): string {
  const district = options.district ?? 'busan-haeundae';
  app.db
    .prepare(
      `INSERT INTO users (id, nickname, birth_year, gender, region, district, featured, intro, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, '', ?)`,
    )
    .run(id, `기록${id}`, options.birthYear ?? 1995, options.gender ?? 'female', districtOf(district).region, district, app.clock.now().toISOString());
  if (options.tokens > 0) topup(app, { userId: id, amount: options.tokens, idempotencyKey: `fixture:${id}:tokens` });
  return id;
}

export interface LegacyRequestOptions {
  category: CategoryId;
  /** The availability window the request was registered with (ISO instants). */
  window: { start: string; end: string };
  sizeMin?: number;
  sizeMax?: number;
  skill?: number;
  /** Defaults to 부산 해운대구; ignored for the online category. */
  departure?: DistrictId;
  maxTravelMinutes?: number;
  maxExtraCostKrw?: number;
}

/** The old condition form's JSON, as `match_requests.conditions` holds it. */
function conditionsJson(o: LegacyRequestOptions): string {
  const online = o.category === 'online-study';
  return JSON.stringify({
    format: online ? 'online' : 'offline',
    category: o.category,
    windows: [o.window],
    ageMin: 20,
    ageMax: 49,
    ageRequired: false,
    genderMix: 'any',
    genderRequired: false,
    sizeMin: o.sizeMin ?? 4,
    sizeMax: o.sizeMax ?? 4,
    skill: o.skill ?? 2,
    skillRequired: false,
    departure: online ? null : (o.departure ?? 'busan-haeundae'),
    maxTravelMinutes: online ? null : (o.maxTravelMinutes ?? 60),
    maxExtraCostKrw: online ? null : (o.maxExtraCostKrw ?? 10_000),
  });
}

/** The consent snapshot of the old form: the summary lines as they were shown, with the 6-token escrow. */
const consentJson = (app: AppContext): string =>
  JSON.stringify({
    consentedAt: app.clock.now().toISOString(),
    escrowTokens: LEGACY_ESCROW,
    terms: ['예치금: 6토큰 (6,000원 상당)', '취소: 모임 시작 24시간 전까지 무료로 취소하고 예치금을 전액 돌려받습니다'],
  });

/** A stored legacy request that is not in a meeting. Returns its id (its registration order). */
export function legacyRequest(
  app: AppContext,
  userId: string,
  status: 'waiting' | 'needs_charge' | 'withdrawn',
  options: LegacyRequestOptions,
): number {
  const now = app.clock.now().toISOString();
  const row = app.db
    .prepare(
      `INSERT INTO match_requests (user_id, category, status, conditions, consent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(userId, options.category, status, conditionsJson(options), consentJson(app), now, now) as { id: number };
  return row.id;
}

function nextMeetingId(app: AppContext): string {
  const { n } = app.db
    .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(id, 2) AS INTEGER)), 0) AS n FROM meetings WHERE id GLOB 'm[0-9]*'")
    .get() as { n: number };
  return `m${n + 1}`;
}

export interface LegacyMember {
  userId: string;
  /** 샘플 이동시간 to the venue; null for an online meeting. */
  travelMinutes: number | null;
  skill?: number;
  departure?: DistrictId;
  team?: 1 | 2;
}

export interface LegacyMeetingOptions {
  category: CategoryId;
  /** Meeting start (ISO); the common window is three hours from it. */
  startsAt: string;
  minutes: number;
  venueId: string | null;
  members: readonly LegacyMember[];
  sizeMin?: number;
}

export interface LegacyMeeting {
  meetingId: string;
  /** Request ids aligned with the members. */
  requestIds: number[];
}

function insertMeetingRows(app: AppContext, o: LegacyMeetingOptions, status: 'confirmed' | 'escrow_failed', failure: string | null): LegacyMeeting {
  const meetingId = nextMeetingId(app);
  const start = Date.parse(o.startsAt);
  const endsAt = new Date(start + o.minutes * 60_000).toISOString();
  const window = { start: o.startsAt, end: new Date(start + 180 * 60_000).toISOString() };
  const nickname = (userId: string) =>
    (app.db.prepare('SELECT nickname FROM users WHERE id = ?').get(userId) as { nickname: string }).nickname;
  const skills = o.members.map((m) => m.skill ?? 2);
  const teamSum = (team: 1 | 2) => o.members.reduce((sum, m, i) => sum + (m.team === team ? (skills[i] as number) : 0), 0);
  const reasons = {
    commonTime: { windowStart: window.start, windowEnd: window.end, start: o.startsAt, end: endsAt, minutes: o.minutes },
    travel: o.venueId === null ? null : o.members.map((m) => ({ nickname: nickname(m.userId), minutes: m.travelMinutes })),
    skill: { min: Math.min(...skills), max: Math.max(...skills), spread: Math.max(...skills) - Math.min(...skills) },
    averageManner: 3,
    teams: o.members.some((m) => m.team) ? { sums: [teamSum(1), teamSum(2)], diff: Math.abs(teamSum(1) - teamSum(2)) } : null,
    score: 0.7273,
  };
  const now = app.clock.now().toISOString();
  app.db
    .prepare(
      `INSERT INTO meetings (id, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, failure, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(meetingId, o.category, status, o.startsAt, endsAt, o.venueId, LEGACY_ESCROW, JSON.stringify(reasons), failure, now);
  const insertRequest = app.db.prepare(
    `INSERT INTO match_requests (user_id, category, status, conditions, consent, meeting_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  );
  const insertMember = app.db.prepare(
    `INSERT INTO meeting_members (meeting_id, user_id, request_id, skill, manner, travel_minutes, team, effective_skill)
     VALUES (?, ?, ?, ?, 3, ?, ?, ?)`,
  );
  const requestIds = o.members.map((m, i) => {
    const conditions = conditionsJson({
      category: o.category,
      window,
      sizeMin: o.sizeMin ?? o.members.length,
      sizeMax: o.members.length,
      skill: skills[i],
      departure: m.departure,
    });
    // A request joins a confirmed meeting as `matched`; an attempt whose escrow failed leaves it in the queue.
    const { id } = insertRequest.get(
      m.userId,
      o.category,
      status === 'confirmed' ? 'matched' : 'waiting',
      conditions,
      consentJson(app),
      status === 'confirmed' ? meetingId : null,
      now,
      now,
    ) as { id: number };
    insertMember.run(meetingId, m.userId, id, skills[i] as number, m.travelMinutes, m.team ?? null, skills[i] as number);
    return id;
  });
  return { meetingId, requestIds };
}

/**
 * A confirmed meeting from before the pivot (`policy_version = 1`, `kind = 'legacy'`, no policy
 * snapshot): every member's 6-token escrow is held, its chat room and attendance rows exist and the
 * legacy opening bot is queued. Await `app.jobs.idle()` to let the bot post.
 */
export function legacyMeeting(app: AppContext, options: LegacyMeetingOptions): LegacyMeeting {
  return transaction(app.db, () => {
    const meeting = insertMeetingRows(app, options, 'confirmed', null);
    holdGroup(app, {
      idempotencyKey: `meeting:${meeting.meetingId}:hold`,
      meetingId: meeting.meetingId,
      members: options.members.map((m) => ({ userId: m.userId, amount: LEGACY_ESCROW })),
    });
    createRoom(app, meeting.meetingId);
    scheduleBot(app, meeting.meetingId);
    return meeting;
  });
}

/**
 * A group attempt whose escrow failed: the meeting is `escrow_failed` with the short members named,
 * their requests are `needs_charge`, the others wait, nobody was debited and no room exists.
 */
export function legacyEscrowFailure(app: AppContext, options: LegacyMeetingOptions, shortUserIds: readonly string[]): LegacyMeeting {
  return transaction(app.db, () => {
    const failure = JSON.stringify(shortUserIds.map((userId) => ({ userId, missing: LEGACY_ESCROW })));
    const meeting = insertMeetingRows(app, options, 'escrow_failed', failure);
    const markShort = app.db.prepare("UPDATE match_requests SET status = 'needs_charge' WHERE id = ?");
    options.members.forEach((m, i) => {
      if (shortUserIds.includes(m.userId)) markShort.run(meeting.requestIds[i] as number);
    });
    return meeting;
  });
}
