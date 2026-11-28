// Records from before the marine-weather pivot, written directly.
//
// The pre-pivot pipeline (condition form, matching engine, seeded waiting pool) is gone, so the only
// way to get one of its meetings is to insert the rows it left behind: a `legacy` request per
// member, a `policy_version = 1` meeting with its members, the all-or-nothing escrow hold and the
// members-only chat room with its attendance rows. Chat, attendance, settlement, ratings and the
// ledger then process these records exactly as they process a database from before the pivot.
//
// Nothing here depends on the seed: the users, the 샘플 시설 and the 샘플 이동시간 rows are the
// fixture's own. Tokens move only through the ledger; the room, the notifications and the bot job
// come from the real services.
import { categoryLabel, DISTRICTS, type DistrictId, type LegacyCategoryId } from '../src/shared/domain.ts';
import { addDays, formatSeoulDateTime, formatSeoulRange, seoulDateKey, seoulInstant } from '../src/shared/time.ts';
import type { AppContext } from '../src/server/context.ts';
import { transaction } from '../src/server/db.ts';
import { demoAttendance, meetingRow, offlineCheckin } from '../src/server/services/attendance.ts';
import { createRoom } from '../src/server/services/chat.ts';
import { scheduleBot } from '../src/server/services/chat-bot.ts';
import { holdGroup, topup } from '../src/server/services/ledger.ts';
import { notify } from '../src/server/services/notifications.ts';
import { processMeetingClock } from '../src/server/services/meeting-clock.ts';
import { createUser } from '../src/server/services/users.ts';

/** Categories a meeting from before the pivot can carry (서핑 existed then too). */
export type LegacyCategory = LegacyCategoryId | 'surfing';

/** Tokens every member of a version-1 meeting escrowed (`meetings.escrow_amount`). */
const LEGACY_ESCROW_TOKENS = 6;
/** Tokens a fixture user holds before any meeting. */
const LEGACY_USER_TOKENS = 20;
/** 샘플 이동시간 of every fixture member to the venue a fixture meeting is held at. */
const LEGACY_TRAVEL_MINUTES = 15;

/** Every fixture user lives in and departs from 부산 해운대구. */
const HOME: DistrictId = 'busan-haeundae';
/** Meeting duration per category under the version-1 rules. */
const MEETING_MINUTES: Record<LegacyCategory, number> = { futsal: 120, running: 60, surfing: 120, boardgame: 120, 'online-study': 90 };
/** Per-person cost cap of a fixture request; an online request has none. */
const COST_CAP_KRW: Record<LegacyCategory, number | null> = { futsal: 10_000, running: 5_000, surfing: 40_000, boardgame: 10_000, 'online-study': null };
const MAX_TRAVEL_MINUTES = 60;
const SKILL = 2;
const MANNER = 3;

interface LegacyVenue {
  id: string;
  name: string;
  category: LegacyCategory;
  district: DistrictId;
  lat: number;
  lng: number;
  costKrw: number;
}

/**
 * 샘플 시설 of earlier records. A category's first venue is where its fixture meetings are held;
 * futsal has a second one inside every member's range, so a venue can be replaced and the bot has
 * an alternative to list. Every venue has its own coordinates (the weather cache is keyed by them).
 */
const VENUES: readonly LegacyVenue[] = [
  { id: 'legacy-futsal-haeundae', name: '이전 샘플 풋살장 해운대', category: 'futsal', district: 'busan-haeundae', lat: 35.1701, lng: 129.1562, costKrw: 8000 },
  { id: 'legacy-futsal-suyeong', name: '이전 샘플 풋살장 광안', category: 'futsal', district: 'busan-suyeong', lat: 35.1541, lng: 129.1175, costKrw: 7000 },
  { id: 'legacy-running-haeundae', name: '이전 샘플 러닝 코스 해운대', category: 'running', district: 'busan-haeundae', lat: 35.1575, lng: 129.1611, costKrw: 0 },
  { id: 'legacy-surfing-songjeong', name: '이전 샘플 서핑 스쿨 송정', category: 'surfing', district: 'busan-haeundae', lat: 35.1779, lng: 129.2003, costKrw: 35000 },
  { id: 'legacy-boardgame-haeundae', name: '이전 샘플 보드게임 카페 해운대', category: 'boardgame', district: 'busan-haeundae', lat: 35.1642, lng: 129.1628, costKrw: 8000 },
];

/**
 * 샘플 이동시간 from HOME: the districts of the fixture venues are inside every member's 60-minute
 * range, every other district is outside it. The table is complete for HOME, as it was before the
 * pivot, so ranking venues never meets a missing pair.
 */
const TRAVEL_FROM_HOME: Partial<Record<DistrictId, number>> = { 'busan-haeundae': LEGACY_TRAVEL_MINUTES, 'busan-suyeong': 25 };
const OUT_OF_RANGE_MINUTES = 120;

/**
 * Writes the fixture's 샘플 시설 and the 샘플 이동시간 row from HOME to every district, as a database
 * from before the pivot has them. Repeatable: a demo reset removes them and the next group restores them.
 */
function ensureLegacyPlaces(app: AppContext): void {
  const venue = app.db.prepare(
    `INSERT INTO venues (id, name, category, district, lat, lng, cost_krw, kind) VALUES (?, ?, ?, ?, ?, ?, ?, 'legacy')
     ON CONFLICT (id) DO NOTHING`,
  );
  for (const v of VENUES) venue.run(v.id, v.name, v.category, v.district, v.lat, v.lng, v.costKrw);
  const travel = app.db.prepare(
    `INSERT INTO travel_times (from_district, to_district, minutes) VALUES (?, ?, ?)
     ON CONFLICT (from_district, to_district) DO UPDATE SET minutes = excluded.minutes`,
  );
  for (const d of DISTRICTS) travel.run(HOME, d.id, TRAVEL_FROM_HOME[d.id] ?? OUT_OF_RANGE_MINUTES);
}

export interface LegacyUser {
  id: string;
  /** "A" for the user with the nickname 매칭A. */
  label: string;
}

/** Creates user 매칭<label> in 부산 해운대구 holding `tokens` (credited through the ledger). */
export function legacyUser(app: AppContext, label: string, options: { tokens?: number } = {}): LegacyUser {
  const user = createUser(app, { nickname: `매칭${label}`, birthYear: 1995, gender: 'female', region: 'busan', district: HOME });
  const tokens = options.tokens ?? LEGACY_USER_TOKENS;
  if (tokens > 0) topup(app, { userId: user.id, amount: tokens, idempotencyKey: `legacy-fixture:${user.id}:topup` });
  return { id: user.id, label };
}

/** `match_requests.conditions` as the pre-pivot condition form stored it. */
export interface LegacyConditions {
  format: 'offline' | 'online';
  category: LegacyCategory;
  windows: { start: string; end: string }[];
  ageMin: number;
  ageMax: number;
  ageRequired: boolean;
  genderMix: 'any';
  genderRequired: boolean;
  sizeMin: number;
  sizeMax: number;
  skill: number;
  skillRequired: boolean;
  departure: DistrictId | null;
  maxTravelMinutes: number | null;
  maxExtraCostKrw: number | null;
}

/** `match_requests.consent` as stored with a pre-pivot request. */
export interface LegacyConsent {
  consentedAt: string;
  escrowTokens: number;
  terms: string[];
}

export interface LegacyRequest {
  id: number;
  conditions: LegacyConditions;
  consent: LegacyConsent;
}

interface Member {
  user: LegacyUser;
  request: LegacyRequest;
}

interface Slot {
  windowStart: Date;
  windowEnd: Date;
  start: Date;
  end: Date;
  minutes: number;
}

/** Three days after the demo clock's today, 19:00–22:00 Asia/Seoul; the meeting starts at 19:00. */
function legacySlot(app: AppContext, category: LegacyCategory): Slot {
  const date = addDays(seoulDateKey(app.clock.now()), 3);
  const windowStart = seoulInstant(date, '19:00');
  const windowEnd = seoulInstant(date, '22:00');
  if (!windowStart || !windowEnd) throw new Error(`invalid fixture date ${date}`);
  const minutes = MEETING_MINUTES[category];
  return { windowStart, windowEnd, start: windowStart, end: new Date(windowStart.getTime() + minutes * 60_000), minutes };
}

function insertRequest(app: AppContext, user: LegacyUser, category: LegacyCategory, size: number, slot: Slot): LegacyRequest {
  const offline = category !== 'online-study';
  const conditions: LegacyConditions = {
    format: offline ? 'offline' : 'online',
    category,
    windows: [{ start: slot.windowStart.toISOString(), end: slot.windowEnd.toISOString() }],
    ageMin: 20,
    ageMax: 49,
    ageRequired: false,
    genderMix: 'any',
    genderRequired: false,
    sizeMin: size,
    sizeMax: size,
    skill: SKILL,
    skillRequired: false,
    departure: offline ? HOME : null,
    maxTravelMinutes: offline ? MAX_TRAVEL_MINUTES : null,
    maxExtraCostKrw: COST_CAP_KRW[category],
  };
  const now = app.clock.now().toISOString();
  const consent: LegacyConsent = {
    consentedAt: now,
    escrowTokens: LEGACY_ESCROW_TOKENS,
    // The summary lines the condition form showed above its consent box.
    terms: [
      `일정: ${formatSeoulRange(slot.windowStart, slot.windowEnd)} 중 ${slot.minutes}분`,
      offline ? `이동 범위: 부산 해운대구에서 최대 ${MAX_TRAVEL_MINUTES}분 (샘플 이동시간 기준)` : '이동 범위: 온라인 모임이라 이동하지 않습니다',
      '예치금: 6토큰 (6,000원 상당)',
      conditions.maxExtraCostKrw === null ? '추가 비용: 없음' : `추가 비용 한도: 1인 ${conditions.maxExtraCostKrw.toLocaleString('ko-KR')}원 (시설 이용료)`,
      '취소: 모임 시작 24시간 전까지 무료로 취소하고 예치금을 전액 돌려받습니다',
      '노쇼: 무단 불참하면 예치 토큰 전액이 몰수되어 참석자에게 보상되고, 매너 평점이 0.5점 차감됩니다',
      '매칭이 성사되는 순간 예치금 6토큰이 자동으로 예치됩니다.',
    ],
  };
  const row = app.db
    .prepare(
      `INSERT INTO match_requests (user_id, category, status, conditions, consent, created_at, updated_at, kind, source)
       VALUES (?, ?, 'waiting', ?, ?, ?, ?, 'legacy', 'form') RETURNING id`,
    )
    .get(user.id, category, JSON.stringify(conditions), JSON.stringify(consent), now, now) as { id: number };
  return { id: row.id, conditions, consent };
}

function nextMeetingId(app: AppContext): string {
  const { n } = app.db
    .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(id, 2) AS INTEGER)), 0) AS n FROM meetings WHERE id GLOB 'm[0-9]*'")
    .get() as { n: number };
  return `m${n + 1}`;
}

/**
 * Inserts the version-1 meeting row and its members: `kind = 'legacy'`, no policy snapshot, the
 * 6-token escrow, the reasons in the shape the pre-pivot engine stored, and for the team sport
 * (풋살) the two halves in `team`.
 */
function insertMeeting(
  app: AppContext,
  category: LegacyCategory,
  members: readonly Member[],
  slot: Slot,
  failure: { userId: string; missing: number }[] | null,
): { meetingId: string; venue: LegacyVenue | null } {
  const venue = VENUES.find((v) => v.category === category) ?? null;
  if (category !== 'online-study' && !venue) throw new Error(`no fixture venue for ${category}`);
  const users = members.map((m) => m.user);
  const firstTeam = Math.ceil(users.length / 2);
  const reasons = {
    commonTime: {
      windowStart: slot.windowStart.toISOString(),
      windowEnd: slot.windowEnd.toISOString(),
      start: slot.start.toISOString(),
      end: slot.end.toISOString(),
      minutes: slot.minutes,
    },
    travel: venue ? users.map((u) => ({ nickname: `매칭${u.label}`, minutes: LEGACY_TRAVEL_MINUTES })) : null,
    skill: { min: SKILL, max: SKILL, spread: 0 },
    averageManner: MANNER,
    teams:
      category === 'futsal'
        ? { sums: [SKILL * firstTeam, SKILL * (users.length - firstTeam)], diff: SKILL * (2 * firstTeam - users.length) }
        : null,
    score: 0.9,
  };
  const meetingId = nextMeetingId(app);
  app.db
    .prepare(
      `INSERT INTO meetings (id, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, failure, created_at,
         policy_version, policy, kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, 'legacy')`,
    )
    .run(
      meetingId,
      category,
      failure ? 'escrow_failed' : 'confirmed',
      slot.start.toISOString(),
      slot.end.toISOString(),
      venue?.id ?? null,
      LEGACY_ESCROW_TOKENS,
      JSON.stringify(reasons),
      failure ? JSON.stringify(failure) : null,
      app.clock.now().toISOString(),
    );
  const insertMember = app.db.prepare(
    `INSERT INTO meeting_members (meeting_id, user_id, request_id, skill, manner, travel_minutes, team, effective_skill)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  members.forEach(({ user, request }, i) => {
    const team = category === 'futsal' ? (i < firstTeam ? 1 : 2) : null;
    insertMember.run(meetingId, user.id, request.id, SKILL, MANNER, venue ? LEGACY_TRAVEL_MINUTES : null, team, SKILL);
  });
  return { meetingId, venue };
}

export interface LegacyGroup {
  users: LegacyUser[];
  /** The users' requests, aligned with `users`. */
  requests: LegacyRequest[];
  meetingId: string;
  /** Null for the online category (온라인 스터디). */
  venueId: string | null;
}

/**
 * A confirmed meeting from before the pivot, as its commit left it: one `legacy` request per member
 * (three days ahead, 19:00–22:00, a group of exactly this size), the meeting and its members, every
 * member's escrow held with the key `meeting:<id>:hold`, the requests `matched`, the `match_formed`
 * notification, the chat room with its attendance rows, and the bot's opening job queued.
 * `members` are labels of users to create (20 tokens each) or users that already exist.
 */
export function legacyGroup(
  app: AppContext,
  category: LegacyCategory = 'futsal',
  members: readonly (string | LegacyUser)[] = ['A', 'B', 'C', 'D'],
): LegacyGroup {
  ensureLegacyPlaces(app);
  const users = members.map((m) => (typeof m === 'string' ? legacyUser(app, m) : m));
  const slot = legacySlot(app, category);
  const joined = users.map((user) => ({ user, request: insertRequest(app, user, category, users.length, slot) }));
  return transaction(app.db, () => {
    const { meetingId, venue } = insertMeeting(app, category, joined, slot, null);
    holdGroup(app, {
      idempotencyKey: `meeting:${meetingId}:hold`,
      meetingId,
      members: users.map((u) => ({ userId: u.id, amount: LEGACY_ESCROW_TOKENS })),
    });
    const markMatched = app.db.prepare("UPDATE match_requests SET status = 'matched', meeting_id = ?, updated_at = ? WHERE id = ?");
    const now = app.clock.now().toISOString();
    for (const { user, request } of joined) {
      markMatched.run(meetingId, now, request.id);
      notify(app, user.id, {
        type: 'match_formed',
        title: '매칭이 성사되었습니다',
        body: `${categoryLabel(category)} ${users.length}명 그룹이 확정되어 ${LEGACY_ESCROW_TOKENS}토큰이 예치되었습니다. ${formatSeoulDateTime(slot.start)} · ${venue?.name ?? '온라인'}`,
        link: '/match',
      });
    }
    createRoom(app, meetingId);
    scheduleBot(app, meetingId);
    return { users, requests: joined.map((m) => m.request), meetingId, venueId: venue?.id ?? null };
  });
}

/** `legacyGroup`, then waits for the queued bot job unless `settle` is false (a test observing the bot). */
export async function formLegacyGroup(
  app: AppContext,
  category: LegacyCategory = 'futsal',
  members: readonly (string | LegacyUser)[] = ['A', 'B', 'C', 'D'],
  options: { settle?: boolean } = {},
): Promise<LegacyGroup> {
  const group = legacyGroup(app, category, members);
  if (options.settle !== false) await app.jobs.idle();
  return group;
}

/**
 * A group attempt from before the pivot whose escrow could not be held: the last member holds no
 * tokens, so the meeting is `escrow_failed` with that shortfall, nobody was debited, the short
 * member's request is `needs_charge` and the others still wait. It has no room and no attendance.
 */
export function legacyEscrowFailure(app: AppContext, category: LegacyCategory, labels: readonly string[]): { users: LegacyUser[]; meetingId: string } {
  ensureLegacyPlaces(app);
  const users = labels.map((label, i) => legacyUser(app, label, { tokens: i === labels.length - 1 ? 0 : LEGACY_USER_TOKENS }));
  const slot = legacySlot(app, category);
  const joined = users.map((user) => ({ user, request: insertRequest(app, user, category, users.length, slot) }));
  const short = joined.at(-1);
  if (!short) throw new Error('an escrow failure needs members');
  return transaction(app.db, () => {
    const { meetingId } = insertMeeting(app, category, joined, slot, [{ userId: short.user.id, missing: LEGACY_ESCROW_TOKENS }]);
    app.db
      .prepare("UPDATE match_requests SET status = 'needs_charge', updated_at = ? WHERE id = ?")
      .run(app.clock.now().toISOString(), short.request.id);
    return { users, meetingId };
  });
}

/** Both check-in factors of an offline legacy meeting for one member (demo location, typed code). */
export function verifyLegacyMember(app: AppContext, meetingId: string, userId: string): void {
  const demo = demoAttendance(app, meetingId);
  if (!demo.venue) throw new Error(`meeting ${meetingId} has no venue to check in at`);
  offlineCheckin(app, meetingId, userId, { factor: 'location', source: 'demo', lat: demo.venue.lat, lng: demo.venue.lng });
  offlineCheckin(app, meetingId, userId, { factor: 'code', source: 'typed', code: demo.code });
}

/** Every listed member checks in at the start; then the clock moves to the scheduled end, which settles the meeting. */
export function finishLegacyMeeting(app: AppContext, meetingId: string, users: readonly LegacyUser[]): void {
  const meeting = meetingRow(app, meetingId);
  app.clock.set(new Date(meeting.starts_at));
  for (const u of users) verifyLegacyMember(app, meetingId, u.id);
  app.clock.set(new Date(meeting.ends_at));
  processMeetingClock(app);
}
