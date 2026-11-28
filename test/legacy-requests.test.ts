// What survives of the pre-pivot matching pipeline, exercised on records stored before the pivot:
// the owner's view of legacy requests and their meetings, withdrawal, the explicit resume after a
// 관리자 재지급, the legacy venue ranking, the legacy-only room bot and the next-action hint.
// The condition form, the engine, their routes and the presets no longer exist.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiErrorBody, MatchRequestResponse, MatchRequestsResponse } from '../src/shared/api.ts';
import type { ConditionalConditions } from '../src/shared/matching.ts';
import { nextAction, type NextState } from '../src/shared/next-action.ts';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { HttpError } from '../src/server/http/errors.ts';
import type { Policy } from '../src/server/policy.ts';
import { attendanceRow, checkinWindow, confirmationEnd, demoAttendance, meetingRow, offlineCheckin } from '../src/server/services/attendance.ts';
import { getRoom, postMessage, roomExists } from '../src/server/services/chat.ts';
import { botFacts } from '../src/server/services/chat-bot.ts';
import { rankVenues, type Venue, type VenueLimits } from '../src/server/services/legacy-venues.ts';
import { getBalances, topup, verifyLedger } from '../src/server/services/ledger.ts';
import { getRequestView, listRequests, resumeRequest, withdrawRequest } from '../src/server/services/match-requests.ts';
import { confirmMeeting } from '../src/server/services/meetings.ts';
import { userNextAction } from '../src/server/services/next-action.ts';
import { listNotifications, notify } from '../src/server/services/notifications.ts';
import { ratingOptions, submitRating } from '../src/server/services/ratings.ts';
import { effectiveManner } from '../src/server/services/reputation.ts';
import { processMeetingClock } from '../src/server/services/meeting-clock.ts';
import { cancelMeeting, cancelParticipation } from '../src/server/services/settlement.ts';
import { startTestServer } from './helpers.ts';
import { installLegacyPlaces, legacyEscrowFailure, legacyMeeting, legacyRequest, legacyUser } from './retire-fixtures.ts';

const START = '2026-12-01T10:00:00.000Z'; // 12월 1일 (화) 19:00, three days after the fixed demo day
const WINDOW = { start: START, end: '2026-12-01T13:00:00.000Z' };

async function withApp(fn: (app: AppContext) => Promise<void> | void): Promise<void> {
  const app = createIsolatedContext();
  try {
    installLegacyPlaces(app);
    await fn(app);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
}

/** Four members with 20 tokens each in a confirmed legacy futsal meeting at the nearest sample venue. */
function futsalMeeting(app: AppContext, ids: readonly string[]) {
  for (const id of ids) legacyUser(app, id, { tokens: 20 });
  return legacyMeeting(app, {
    category: 'futsal',
    startsAt: START,
    minutes: 120,
    venueId: 'lv-futsal-haeundae',
    members: ids.map((userId, i) => ({ userId, travelMinutes: 15, team: i % 2 === 0 ? 1 : 2 })),
  });
}

/** `short` could not pay the escrow of a group attempt with three others: its request is `needs_charge`. */
function escrowFailure(app: AppContext, short: string, tokens: number, others: readonly string[]) {
  for (const id of others) legacyUser(app, id, { tokens: 20 });
  const before = legacyRequest(app, others[0] as string, 'waiting', { category: 'boardgame', window: WINDOW });
  legacyUser(app, short, { tokens });
  const failed = legacyEscrowFailure(
    app,
    { category: 'futsal', startsAt: START, minutes: 120, venueId: 'lv-futsal-haeundae', members: [...others, short].map((userId) => ({ userId, travelMinutes: 15 })) },
    [short],
  );
  const after = legacyRequest(app, others[1] as string, 'waiting', { category: 'boardgame', window: WINDOW });
  return { failed, requestId: failed.requestIds.at(-1) as number, before, after };
}

const ledgerTables = (app: AppContext) => {
  const { ledger_accounts, ledger_entries, idempotency_keys } = snapshotData(app.db);
  return { ledger_accounts, ledger_entries, idempotency_keys };
};

const refusal = (status: number, code: string) => (error: unknown) =>
  error instanceof HttpError && error.status === status && error.code === code;

/** The policy type pins every number to its current literal; a test that changes one widens it first. */
type Widened<T> = T extends number ? number : T extends boolean ? boolean : T extends object ? { [K in keyof T]: Widened<T[K]> } : T;
const changedPolicy = (policy: Widened<Policy>): Policy => policy as Policy;
const withEscrow = (policy: Policy, escrow: number): Policy => changedPolicy({ ...policy, tokens: { ...policy.tokens, escrow } });

// ---------- Views ----------

test('a stored legacy request is listed with its legacy meeting; nothing diagnoses a waiting one', () =>
  withApp(async (app) => {
    const { meetingId, requestIds } = futsalMeeting(app, ['q1', 'q2', 'q3', 'q4']);
    await app.jobs.idle();
    const waitingId = legacyRequest(app, 'q1', 'waiting', { category: 'boardgame', window: WINDOW });

    const list = listRequests(app, 'q1');
    assert.equal(list.matchingPending, false);
    assert.deepEqual(list.requests.map((r) => [r.id, r.category, r.status]), [
      [waitingId, 'boardgame', 'waiting'],
      [requestIds[0], 'futsal', 'matched'],
    ]);
    const [waiting, matched] = list.requests;
    assert.ok(waiting?.kind === 'legacy' && matched?.kind === 'legacy');
    assert.equal(waiting.waiting, null, 'the retired engine’s reason and suggestions are not computed');
    assert.equal(waiting.meeting, null);
    assert.equal(waiting.escrowFailure, null);
    assert.equal(waiting.conditions.sizeMin, 4);
    assert.equal(waiting.conditions.departure, 'busan-haeundae');
    assert.equal(waiting.consent.escrowTokens, 6);

    const meeting = matched.meeting;
    assert.ok(meeting);
    assert.deepEqual(
      { id: meeting.id, status: meeting.status, category: meeting.category, startsAt: meeting.startsAt, endsAt: meeting.endsAt },
      { id: meetingId, status: 'confirmed', category: 'futsal', startsAt: START, endsAt: '2026-12-01T12:00:00.000Z' },
    );
    assert.deepEqual(meeting.venue, { id: 'lv-futsal-haeundae', name: '기록 풋살장 가', district: 'busan-haeundae', costKrw: 8000 });
    assert.deepEqual(meeting.escrow, { amount: 6, held: true });
    assert.equal(meeting.reasons.commonTime.minutes, 120);
    assert.deepEqual(meeting.reasons.teams, { sums: [4, 4], diff: 0 });
    assert.deepEqual(
      meeting.members.map((m) => [m.nickname, m.isMe, m.travelMinutes, m.team, m.manner, m.ageBand]),
      [
        ['기록q1', true, 15, 1, 3, '30대 초반'],
        ['기록q3', false, 15, 1, 3, '30대 초반'],
        ['기록q2', false, 15, 2, 3, '30대 초반'],
        ['기록q4', false, 15, 2, 3, '30대 초반'],
      ],
    );
    const json = JSON.stringify(meeting);
    assert.doesNotMatch(json, /"(19|20)\d\d"/, 'no birth year');
    for (const id of ['q2', 'q3', 'q4']) assert.ok(!json.includes(`"${id}"`), `no user id ${id}`);

    assert.deepEqual(getRequestView(app, 'q1', waitingId), waiting);
    assert.throws(() => getRequestView(app, 'q2', waitingId), refusal(403, 'forbidden'));
    assert.throws(() => getRequestView(app, 'q1', 99_999), refusal(404, 'not_found'));
    assert.throws(() => listRequests(app, 'nobody'), refusal(404, 'not_found'));
  }));

test('an escrow failure recorded before the pivot still names who was short', () =>
  withApp((app) => {
    const { failed, requestId } = escrowFailure(app, 's1', 0, ['s2', 's3', 's4']);
    const short = listRequests(app, 's1').requests[0];
    assert.ok(short?.kind === 'legacy');
    assert.deepEqual([short.id, short.status, short.meeting], [requestId, 'needs_charge', null]);
    assert.deepEqual(short.escrowFailure, { meetingId: failed.meetingId, mine: true, missing: 6 });
    const other = listRequests(app, 's4').requests[0];
    assert.ok(other?.kind === 'legacy');
    assert.equal(other.status, 'waiting');
    assert.deepEqual(other.escrowFailure, { meetingId: failed.meetingId, mine: false, missing: null });
    assert.equal(roomExists(app, failed.meetingId), false);
    assert.deepEqual(getBalances(app, 's4'), { available: 20, escrow: 0 });
  }));

// ---------- Withdrawal ----------

test('withdrawal: waiting and needs_charge requests leave the queue without a token moving; others are refused', () =>
  withApp(async (app) => {
    const { requestIds } = futsalMeeting(app, ['w1', 'w2', 'w3', 'w4']);
    await app.jobs.idle();
    const waitingId = legacyRequest(app, 'w1', 'waiting', { category: 'boardgame', window: WINDOW });
    const { requestId: shortId } = escrowFailure(app, 'w5', 0, ['w6', 'w7', 'w8']);
    const ledger = ledgerTables(app);

    const refused = snapshotData(app.db);
    assert.throws(() => withdrawRequest(app, 'w1', requestIds[0] as number), refusal(409, 'not_waiting'));
    assert.throws(() => withdrawRequest(app, 'w2', waitingId), refusal(403, 'forbidden'));
    assert.throws(() => withdrawRequest(app, 'w1', 99_999), refusal(404, 'not_found'));
    assert.deepEqual(snapshotData(app.db), refused, 'a refused withdrawal changes nothing');

    assert.equal(withdrawRequest(app, 'w1', waitingId).status, 'withdrawn');
    assert.throws(
      () => withdrawRequest(app, 'w1', waitingId),
      (e) => refusal(409, 'not_waiting')(e) && e instanceof HttpError && !/충전|결제/.test(e.message),
    );
    assert.equal(withdrawRequest(app, 'w5', shortId).status, 'withdrawn');
    assert.deepEqual(ledgerTables(app), ledger, 'no token moved');
    assert.deepEqual(getBalances(app, 'w1'), { available: 14, escrow: 6 }, 'the meeting’s escrow is untouched');
  }));

// ---------- Resume after a 관리자 재지급 ----------

test('resume: 9 tokens are refused as 데모 토큰 부족, 10 return the request to its place with nothing held', () =>
  withApp((app) => {
    const { requestId, before, after } = escrowFailure(app, 'r1', 9, ['r2', 'r3', 'r4']);
    assert.ok(before < requestId && requestId < after);

    const untouched = snapshotData(app.db);
    assert.throws(
      () => resumeRequest(app, 'r1', requestId),
      (e) => {
        assert.ok(e instanceof HttpError);
        assert.deepEqual([e.status, e.code], [422, 'insufficient_balance']);
        assert.ok(e.message.includes('데모 토큰 부족'), e.message);
        assert.ok(e.message.includes('관리자 재지급'), e.message);
        assert.doesNotMatch(e.message, /충전|결제|환불|원/, 'never sends the user to a payment');
        return true;
      },
    );
    assert.throws(() => resumeRequest(app, 'r2', requestId), refusal(403, 'forbidden'), 'only the owner, whatever their balance');
    assert.throws(() => resumeRequest(app, 'r2', before), refusal(409, 'not_needs_charge'), 'a waiting request has nothing to resume');
    assert.throws(() => resumeRequest(app, 'r1', 99_999), refusal(404, 'not_found'));
    assert.deepEqual(snapshotData(app.db), untouched, 'a refused resume changes nothing');

    // The operator re-grants one token: exactly the escrow is now available.
    topup(app, { userId: 'r1', amount: 1, idempotencyKey: 'test:regrant:r1' });
    const ledger = ledgerTables(app);
    const resumed = resumeRequest(app, 'r1', requestId);
    assert.ok(resumed.kind === 'legacy');
    assert.deepEqual([resumed.id, resumed.status, resumed.meeting], [requestId, 'waiting', null]);
    assert.deepEqual(ledgerTables(app), ledger, 'resuming holds nothing');
    assert.deepEqual(getBalances(app, 'r1'), { available: 10, escrow: 0 });
    const queue = app.db.prepare("SELECT id FROM match_requests WHERE status = 'waiting' AND id BETWEEN ? AND ? ORDER BY id").all(before, after);
    assert.deepEqual(queue.map((r) => r.id), [before, ...[requestId - 3, requestId - 2, requestId - 1], requestId, after], 'its registration order is kept');

    assert.throws(() => resumeRequest(app, 'r1', requestId), refusal(409, 'not_needs_charge'), 'a second resume finds nothing to resume');
    assert.equal(verifyLedger(app).ok, true);
  }));

test('resume reads the escrow from the current policy, not a literal', () =>
  withApp((app) => {
    const { requestId } = escrowFailure(app, 'p1', 10, ['p2', 'p3', 'p4']);
    app.policy = withEscrow(app.policy, 12);
    assert.throws(
      () => resumeRequest(app, 'p1', requestId),
      (e) => refusal(422, 'insufficient_balance')(e) && e instanceof HttpError && e.message.includes('12개'),
    );
    app.policy = withEscrow(app.policy, 10);
    assert.equal(resumeRequest(app, 'p1', requestId).status, 'waiting');
  }));

// ---------- HTTP ----------

test('match request routes: 401, 403, malformed ids, the owner’s happy path, and the retired routes are gone', async () => {
  const server = await startTestServer();
  try {
    const { app } = server;
    installLegacyPlaces(app);
    const { requestId, before } = escrowFailure(app, 'h1', 9, ['h2', 'h3', 'h4']);
    // h2 holds 20 tokens and has a stopped request of their own: only the URL makes the next resume wrong.
    const otherShort = legacyRequest(app, 'h2', 'needs_charge', { category: 'running', window: WINDOW });
    const anonymous = server.client();
    const owner = server.client();
    await owner.switchUser('h1');
    const other = server.client();
    await other.switchUser('h2');
    const own = '/api/users/h1/match-requests';

    const denials: [string, () => Promise<{ status: number; body: unknown }>, number, string][] = [
      ['anonymous list', () => anonymous.get(own), 401, 'unauthenticated'],
      ['anonymous withdraw', () => anonymous.post(`${own}/${requestId}/withdraw`), 401, 'unauthenticated'],
      ['anonymous resume', () => anonymous.post(`${own}/${requestId}/resume`), 401, 'unauthenticated'],
      ['another user’s list', () => other.get(own), 403, 'forbidden'],
      ['withdraw on the owner’s URL', () => other.post(`${own}/${requestId}/withdraw`), 403, 'forbidden'],
      ['resume on the owner’s URL', () => other.post(`${own}/${requestId}/resume`), 403, 'forbidden'],
      ['the owner’s id under one’s own URL', () => other.post(`/api/users/h2/match-requests/${requestId}/resume`), 403, 'forbidden'],
      ['one’s own id under the owner’s URL: withdraw', () => other.post(`${own}/${before}/withdraw`), 403, 'forbidden'],
      ['one’s own id under the owner’s URL: resume', () => other.post(`${own}/${otherShort}/resume`), 403, 'forbidden'],
      ['withdraw id 0', () => owner.post(`${own}/0/withdraw`), 400, 'validation'],
      ['resume id 1.5', () => owner.post(`${own}/1.5/resume`), 400, 'validation'],
      ['resume while short', () => owner.post(`${own}/${requestId}/resume`), 422, 'insufficient_balance'],
      // The pre-pivot registration body is refused by the current intake (it is not a confirmed registration).
      ['pre-pivot registration', () => owner.post(own, { format: 'offline', category: 'futsal', consent: true }), 400, 'validation'],
      // Retired with the pre-pivot pipeline.
      ['apply-suggestion', () => owner.post(`${own}/${before}/apply-suggestion`, { suggestionId: 'age', consent: true }), 404, 'not_found'],
      ['preset list', () => owner.get('/api/demo/presets'), 404, 'not_found'],
      ['preset load', () => owner.post('/api/demo/presets', { id: 'no-show' }), 404, 'not_found'],
    ];
    for (const [label, send, status, code] of denials) {
      const state = snapshotData(app.db);
      const res = await send();
      assert.equal(res.status, status, `${label}: ${JSON.stringify(res.body)}`);
      assert.equal((res.body as ApiErrorBody).error.code, code, label);
      assert.deepEqual(snapshotData(app.db), state, `${label}: state unchanged`);
    }
    const short = await owner.post<ApiErrorBody>(`${own}/${requestId}/resume`);
    assert.ok(short.body.error.message.includes('데모 토큰 부족'));

    const list = await owner.get<MatchRequestsResponse>(own);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.requests.map((r) => [r.id, r.status, r.waiting]), [[requestId, 'needs_charge', null]]);
    assert.equal(list.body.matchingPending, false);

    topup(app, { userId: 'h1', amount: 1, idempotencyKey: 'test:regrant:h1' });
    const resumed = await owner.post<MatchRequestResponse>(`${own}/${requestId}/resume`);
    assert.equal(resumed.status, 200);
    assert.deepEqual([resumed.body.request.id, resumed.body.request.status], [requestId, 'waiting']);
    const withdrawn = await owner.post<MatchRequestResponse>(`${own}/${requestId}/withdraw`);
    assert.equal(withdrawn.status, 200);
    assert.equal(withdrawn.body.request.status, 'withdrawn');
    assert.deepEqual(getBalances(app, 'h1'), { available: 10, escrow: 0 });
  } finally {
    await server.close();
  }
});

// ---------- Legacy venue ranking ----------

test('rankVenues: feasible venues by worst-case travel, then cost, then name; out-of-range, over-cost and other categories are out', () => {
  const venue = (id: string, name: string, district: Venue['district'], costKrw: number, category: Venue['category'] = 'futsal'): Venue => ({ id, name, category, district, costKrw });
  const venues = [
    venue('x', '가 구장', 'busan-haeundae', 8000),
    venue('y', '나 구장', 'busan-suyeong', 7000),
    venue('w', '다 구장', 'busan-haeundae', 8000),
    venue('z', '라 구장', 'busan-busanjin', 5000),
    venue('p', '마 구장', 'busan-haeundae', 10_001),
    venue('e', '바 구장', 'busan-suyeong', 10_000),
    venue('b', '사 보드게임', 'busan-haeundae', 0, 'boardgame'),
  ];
  const minutes: Record<string, number> = {
    'busan-haeundae|busan-haeundae': 15,
    'busan-haeundae|busan-suyeong': 25,
    'busan-haeundae|busan-busanjin': 31,
    'busan-suyeong|busan-suyeong': 15,
    'busan-suyeong|busan-haeundae': 25,
    'busan-suyeong|busan-busanjin': 20,
  };
  const travel = (from: string, to: string): number => {
    const value = minutes[`${from}|${to}`];
    if (value === undefined) throw new Error(`no travel time ${from} → ${to}`);
    return value;
  };
  const member = (requestId: number, departure: VenueLimits['departure']): VenueLimits => ({ requestId, category: 'futsal', departure, maxTravelMinutes: 30, maxExtraCostKrw: 10_000 });
  const members = [member(1, 'busan-haeundae'), member(2, 'busan-suyeong')];

  assert.deepEqual(
    rankVenues(members, { venues, travel }).map((r) => [r.venue.id, r.travel, r.worst]),
    [
      ['y', [25, 15], 25], // same worst case as x and w, cheaper
      ['x', [15, 25], 25], // same cost as w, earlier name
      ['w', [15, 25], 25],
      ['e', [25, 15], 25], // a cost equal to the cap is inside it
    ],
  );
  assert.deepEqual(rankVenues([member(1, 'busan-haeundae')], { venues: venues.slice(3, 4), travel }), [], '31 minutes is outside a 30-minute range');
  assert.throws(() => rankVenues([member(3, null)], { venues, travel }), /offline request 3/);
});

test('장소 이용 불가 moves a legacy meeting through the sample venues only, then cancels it and returns every escrow', () =>
  withApp(async (app) => {
    const ids = ['v1', 'v2', 'v3', 'v4'];
    const { meetingId } = futsalMeeting(app, ids);
    await app.jobs.idle();
    // A place of the new product in the members' own district, free of charge: it would rank first.
    app.db
      .prepare("INSERT INTO venues (id, name, category, district, lat, lng, cost_krw, kind) VALUES ('pt-test-futsal', '시험 포인트', 'futsal', 'busan-haeundae', 35.16, 129.16, 0, 'point')")
      .run();

    assert.deepEqual(
      botFacts(app, meetingId).alternatives,
      [
        { name: '기록 풋살장 나', district: 'busan-suyeong', costKrw: 7000, worstMinutes: 25 },
        { name: '기록 풋살장 다', district: 'busan-busanjin', costKrw: 9000, worstMinutes: 35 },
      ],
      'the two next-best sample venues: never the new place, never the one above the cost cap',
    );
    const venueOf = () => (app.db.prepare('SELECT venue_id FROM meetings WHERE id = ?').get(meetingId) as { venue_id: string }).venue_id;
    const travel = () =>
      (app.db.prepare('SELECT travel_minutes FROM meeting_members WHERE meeting_id = ?').all(meetingId) as { travel_minutes: number }[]).map((r) => r.travel_minutes);

    assert.deepEqual(cancelMeeting(app, meetingId, { reason: '장소 이용 불가' }), { status: 'venue_changed' });
    assert.deepEqual([venueOf(), travel()], ['lv-futsal-suyeong', [25, 25, 25, 25]]);
    assert.deepEqual(cancelMeeting(app, meetingId, { reason: '장소 이용 불가' }), { status: 'venue_changed' });
    assert.deepEqual([venueOf(), travel()], ['lv-futsal-busanjin', [35, 35, 35, 35]]);
    assert.equal(meetingRow(app, meetingId).status, 'confirmed');
    for (const id of ids) assert.deepEqual(getBalances(app, id), { available: 14, escrow: 6 });

    assert.deepEqual(cancelMeeting(app, meetingId, { reason: '장소 이용 불가' }), { status: 'cancelled' }, 'no sample venue is left');
    assert.equal(venueOf(), 'lv-futsal-busanjin');
    for (const id of ids) assert.deepEqual(getBalances(app, id), { available: 20, escrow: 0 });
    await app.jobs.idle();
    const bodies = getRoom(app, 'v1', meetingId).messages.map((m) => m.body);
    assert.ok(bodies.some((b) => b.includes('기록 풋살장 나(으)로 변경')));
    assert.ok(bodies.some((b) => b.includes('기록 풋살장 다(으)로 변경')));
    assert.ok(!bodies.some((b) => b.includes('시험 포인트')));
    assert.equal(verifyLedger(app).ok, true);
  }));

// ---------- The legacy room bot ----------

test('the legacy bot opens and answers only in rooms of meetings from before the pivot', () =>
  withApp(async (app) => {
    const { meetingId: legacyId } = futsalMeeting(app, ['b1', 'b2', 'b3', 'b4']);
    assert.equal(app.jobs.isPending(`chat-bot:${legacyId}`), true, 'the opening job is queued when the legacy room opens');
    await app.jobs.idle();
    const opening = getRoom(app, 'b1', legacyId).messages;
    assert.deepEqual(opening.map((m) => [m.seq, m.kind, m.labels[0]]), [
      [1, 'bot', '준비된 문장'],
      [2, 'bot', '준비된 문장'],
      [3, 'bot', '준비된 문장'],
    ]);
    assert.ok(opening[1]?.body.includes('기록 풋살장 가'));

    // A meeting of the new kind, confirmed the only way one can be.
    app.db
      .prepare("INSERT INTO venues (id, name, category, district, lat, lng, cost_krw, kind) VALUES ('pt-test-surfing', '시험 서핑 포인트', 'surfing', 'busan-haeundae', 35.1786, 129.1997, 0, 'point')")
      .run();
    const conditions: ConditionalConditions = {
      kind: 'conditional',
      category: 'surfing',
      period: { from: '2026-11-29', to: '2026-12-05' },
      timeBand: null,
      skill: 2,
      sizeMin: 2,
      sizeMax: 2,
      departure: 'busan-haeundae',
      maxTravelMinutes: 90,
      workType: 'day',
      fishingTrait: null,
      preferredPlaceId: null,
    };
    const now = app.clock.now().toISOString();
    const members = ['n1', 'n2'].map((userId) => {
      legacyUser(app, userId, { tokens: 10 });
      const { id } = app.db
        .prepare(
          `INSERT INTO match_requests (user_id, category, status, conditions, consent, created_at, updated_at, kind)
           VALUES (?, 'surfing', 'waiting', ?, '{}', ?, ?, 'conditional') RETURNING id`,
        )
        .get(userId, JSON.stringify(conditions), now, now) as { id: number };
      return { userId, requestId: id, skill: 2 as const, travelMinutes: 20 };
    });
    const confirmed = confirmMeeting(app, {
      kind: 'conditional',
      category: 'surfing',
      startsAt: new Date('2026-12-05T01:00:00.000Z'),
      endsAt: new Date('2026-12-05T03:00:00.000Z'),
      placeId: 'pt-test-surfing',
      members,
      reasons: { kind: 'conditional' },
    });
    assert.ok(confirmed.ok);
    const newId = confirmed.meetingId;
    assert.equal(app.jobs.isPending(`chat-bot:${newId}`), false, 'no opening job for a room of the new kind');
    await app.jobs.idle();
    assert.equal(roomExists(app, newId), true);
    assert.deepEqual(getRoom(app, 'n1', newId).messages, [], 'no legacy opening in a room of the new kind');

    postMessage(app, 'n1', newId, { body: '@매니저 집결지 알려주세요' });
    assert.equal(app.jobs.size, 0, 'no reply job for a room of the new kind');
    postMessage(app, 'b2', legacyId, { body: '@매니저 장소 알려주세요' });
    assert.equal(app.jobs.size, 1, 'one reply job for the legacy room');
    await app.jobs.idle();
    assert.deepEqual(getRoom(app, 'n1', newId).messages.map((m) => m.kind), ['member'], 'and no legacy reply there either');
    const replies = getRoom(app, 'b1', legacyId).messages.slice(3);
    assert.deepEqual(replies.map((m) => [m.seq, m.kind]), [
      [4, 'member'],
      [5, 'bot'],
    ]);
    assert.ok(replies[1]?.body.includes('기록 풋살장 가'));
    assert.deepEqual(replies[1]?.labels, ['준비된 문장', '키 없음']);
  }));

// ---------- Legacy meetings keep the rules they were confirmed under ----------

test('a legacy meeting runs on its own rules whatever the current policy says', () =>
  withApp(async (app) => {
    const ids = ['k1', 'k2', 'k3', 'k4'];
    const { meetingId } = futsalMeeting(app, ids);
    // A second legacy meeting that survives one member leaving: three members who accepted two or more.
    for (const id of ['k5', 'k6', 'k7']) legacyUser(app, id, { tokens: 20 });
    const { meetingId: studyId } = legacyMeeting(app, {
      category: 'online-study',
      startsAt: START,
      minutes: 90,
      venueId: null,
      sizeMin: 2,
      members: ['k5', 'k6', 'k7'].map((userId) => ({ userId, travelMinutes: null })),
    });
    await app.jobs.idle();
    // The current policy changes every number a confirmed legacy meeting depends on.
    app.policy = changedPolicy({
      ...app.policy,
      freeCancellationHours: 1,
      noShow: { ...app.policy.noShow, penaltyPoints: 2 },
      manner: { ...app.policy.manner, initial: 4 },
      attendance: { ...app.policy.attendance, beforeMinutes: 5, afterMinutes: 0, radiusMeters: 1 },
      ratingDays: 1,
    });
    const meeting = meetingRow(app, meetingId);
    const start = Date.parse(START);
    assert.deepEqual(checkinWindow(meeting), { open: start - 30 * 60_000, close: start + 15 * 60_000 });
    assert.equal(confirmationEnd(meeting), Date.parse(meeting.ends_at) + 24 * 3_600_000);

    // Free cancellation runs until exactly 24 hours before the start: one millisecond later is refused.
    app.clock.set(new Date(start - 24 * 3_600_000));
    cancelParticipation(app, studyId, 'k5');
    assert.deepEqual(getBalances(app, 'k5'), { available: 20, escrow: 0 });
    assert.equal(meetingRow(app, studyId).status, 'confirmed', 'two members remain and both accepted two');
    app.clock.set(new Date(start - 24 * 3_600_000 + 1));
    assert.throws(() => cancelParticipation(app, studyId, 'k6'), refusal(409, 'cancellation_deadline'));
    assert.throws(() => cancelParticipation(app, meetingId, 'k1'), refusal(409, 'cancellation_deadline'));
    assert.deepEqual(getBalances(app, 'k6'), { available: 14, escrow: 6 });

    // Check-in is accepted through start + 15 minutes, 150 m from the venue (inside the 200 m radius).
    const demo = demoAttendance(app, meetingId);
    assert.ok(demo.venue);
    const near = { factor: 'location', source: 'demo', lat: demo.venue.lat + 0.00135, lng: demo.venue.lng };
    app.clock.set(new Date(start + 15 * 60_000));
    for (const id of ids.slice(0, 3)) {
      assert.equal(offlineCheckin(app, meetingId, id, near).own.locationOk, true);
      assert.equal(offlineCheckin(app, meetingId, id, { factor: 'code', source: 'typed', code: demo.code }).own.status, 'verified');
    }
    app.clock.set(new Date(start + 15 * 60_000 + 1));
    assert.throws(() => offlineCheckin(app, meetingId, 'k4', near), refusal(400, 'validation'));

    // The absentee becomes a no-show only when the 24-hour objection window after the end has passed.
    app.clock.set(new Date(confirmationEnd(meeting)));
    processMeetingClock(app);
    assert.equal(attendanceRow(app, meetingId, 'k4').status, 'no_show');
    assert.equal(meetingRow(app, meetingId).status, 'settled');
    assert.deepEqual(ids.map((id) => getBalances(app, id)), [
      { available: 22, escrow: 0 },
      { available: 22, escrow: 0 },
      { available: 22, escrow: 0 },
      { available: 14, escrow: 0 },
    ]);
    assert.equal(effectiveManner(app, 'k4'), 2.5, '3.0 − 0.5');
    assert.equal(effectiveManner(app, 'k1'), 3);

    // Ratings stay open for 7 days after the scheduled end.
    const end = Date.parse(meeting.ends_at);
    assert.equal(ratingOptions(app, meetingId, 'k1').endsAt, new Date(end + 7 * 86_400_000).toISOString());
    app.clock.set(new Date(end + 7 * 86_400_000));
    submitRating(app, meetingId, 'k1', 'k2', { manner: 5, punctuality: 5, skillFit: 0 });
    app.clock.set(new Date(end + 7 * 86_400_000 + 1));
    assert.throws(() => submitRating(app, meetingId, 'k1', 'k3', { manner: 5, punctuality: 5, skillFit: 0 }), refusal(409, 'rating_expired'));
    assert.equal(verifyLedger(app).ok, true);
  }));

// ---------- Current limits ----------

test('the chat length limit and the 알림함 size come from the current policy', () =>
  withApp(async (app) => {
    const { meetingId } = futsalMeeting(app, ['c1', 'c2', 'c3', 'c4']);
    await app.jobs.idle();
    assert.equal(postMessage(app, 'c1', meetingId, { body: '가'.repeat(1000) }).body.length, 1000);
    assert.throws(() => postMessage(app, 'c1', meetingId, { body: '가'.repeat(1001) }), refusal(400, 'validation'));
    assert.equal(listNotifications(app, 'c1').notifications.length, 1, 'the room-opened notification');

    app.policy = changedPolicy({ ...app.policy, chat: { maxMessageLength: 5 }, notifications: { listLimit: 2 } });
    assert.equal(postMessage(app, 'c1', meetingId, { body: '다섯글자요' }).body, '다섯글자요');
    assert.throws(() => postMessage(app, 'c1', meetingId, { body: '여섯글자예요' }), refusal(400, 'validation'));
    for (const n of [1, 2, 3]) notify(app, 'c1', { type: 'test', title: `알림 ${n}`, body: '', link: null });
    const listed = listNotifications(app, 'c1');
    assert.deepEqual(listed.notifications.map((n) => n.title), ['알림 3', '알림 2'], 'the two newest');
    assert.equal(listed.unread, 4);
  }));

// ---------- Next action ----------

test('next action maps every state to one primary destination and never points at a payment', () => {
  const base: NextState = { balance: 20, escrow: 10, request: 'none' };
  assert.deepEqual(nextAction(base), { label: '매칭 조건 입력하기', description: '함께할 종목과 시간을 선택해 주세요.', href: '/match' });
  assert.deepEqual(nextAction({ ...base, request: 'waiting' }), {
    label: '대기 중인 요청 보기',
    description: '매칭을 기다리는 요청의 상태를 확인하세요.',
    href: '/match',
  });
  assert.deepEqual(nextAction({ ...base, balance: 9 }), {
    label: '데모 토큰 부족',
    description: '매칭 예치에 데모 토큰 10개가 필요합니다. 운영자에게 관리자 재지급을 요청해 주세요.',
    href: '/wallet',
  });
  assert.equal(nextAction({ ...base, balance: 10 }).label, '매칭 조건 입력하기', 'exactly the escrow is enough');
  const matched: NextState = { ...base, request: 'matched', meetingId: 'm1', attendance: 'pending' };
  assert.equal(nextAction(matched).href, '/chat/m1');
  assert.equal(nextAction({ ...matched, windowOpen: true }).href, '/meetings/m1');
  assert.match(nextAction({ ...matched, attendance: 'unverified' }).label, /이의/);
  assert.match(nextAction({ ...matched, canRate: true }).label, /평가/);
  for (const state of [base, { ...base, balance: 0 }, { ...base, request: 'waiting' as const }, matched, { ...matched, canRate: true }]) {
    const action = nextAction(state);
    assert.doesNotMatch(`${action.label} ${action.description}`, /충전|결제|다음 매칭에 반영/);
  }
});

test('the server’s next action compares the balance with the current policy’s escrow', () =>
  withApp((app) => {
    legacyUser(app, 'x9', { tokens: 9 });
    legacyUser(app, 'x10', { tokens: 10 });
    assert.equal(userNextAction(app, 'x9').label, '데모 토큰 부족');
    assert.ok(userNextAction(app, 'x9').description.includes('10개'));
    assert.equal(userNextAction(app, 'x10').label, '매칭 조건 입력하기');
    legacyRequest(app, 'x10', 'waiting', { category: 'boardgame', window: WINDOW });
    assert.equal(userNextAction(app, 'x10').label, '대기 중인 요청 보기');
    app.policy = withEscrow(app.policy, 12);
    assert.equal(userNextAction(app, 'x10').label, '데모 토큰 부족');
    assert.ok(userNextAction(app, 'x10').description.includes('12개'));
  }));
