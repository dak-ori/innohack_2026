// Match requests and the matching run through the services and the HTTP API.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type {
  ApiErrorBody,
  MatchOptions,
  MatchRegistrationInput,
  MatchRequestResponse,
  MatchRequestsResponse,
  MatchRequestView,
} from '../src/shared/api.ts';
import { CATEGORIES, districtOf, type CategoryId, type DistrictId, type Gender } from '../src/shared/domain.ts';
import { reasonLines } from '../src/shared/match-text.ts';
import { addDays, seoulDateKey } from '../src/shared/time.ts';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { POLICY } from '../src/server/policy.ts';
import { SEED_POOL, SEED_POOL_TOKENS } from '../src/server/seed.ts';
import { SEED_VENUES } from '../src/server/seed-places.ts';
import { resetDemo } from '../src/server/services/demo.ts';
import { getBalances, listUserEntries, topup, verifyLedger } from '../src/server/services/ledger.ts';
import {
  applySuggestion,
  listRequests,
  matchDefaults,
  registerRequest,
  resumeRequest,
  withdrawRequest,
} from '../src/server/services/match-requests.ts';
import { meetingHardViolations, meetingStatus } from '../src/server/services/matching.ts';
import { createUser } from '../src/server/services/users.ts';
import { startTestServer } from './helpers.ts';

async function withApp(fn: (app: AppContext) => Promise<void> | void): Promise<void> {
  const app = createIsolatedContext();
  try {
    await fn(app);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
}

const day = (app: AppContext, n: number) => addDays(seoulDateKey(app.clock.now()), n);
const evening = (app: AppContext, n = 3) => [{ date: day(app, n), start: '19:00', end: '22:00' }];

let userSeq = 0;
function user(app: AppContext, tokens: number, over: { birthYear?: number; gender?: Gender; district?: DistrictId } = {}): string {
  const district = over.district ?? 'busan-haeundae';
  const created = createUser(app, {
    nickname: `테스트${++userSeq}`,
    birthYear: over.birthYear ?? 1995,
    gender: over.gender ?? 'female',
    region: districtOf(district).region,
    district,
  });
  if (tokens > 0) topup(app, { userId: created.id, amount: tokens, idempotencyKey: `t:${created.id}` });
  return created.id;
}

function form(app: AppContext, userId: string, category: CategoryId, over: Partial<MatchRegistrationInput> = {}): MatchRegistrationInput {
  return { ...matchDefaults(app, userId)[category], windows: evening(app), ...over, consent: true };
}

const mine = (app: AppContext, userId: string, category: CategoryId = 'futsal'): MatchRequestView => {
  const found = listRequests(app, userId).requests.find((r) => r.category === category);
  assert.ok(found, `${userId} has a ${category} request`);
  return found;
};

function fieldErrors(fn: () => unknown): Record<string, string> {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof HttpError && error.code === 'validation', String(error));
    return error.fields ?? {};
  }
  assert.fail('expected a validation error');
}

// ---------- R1, R2: form, consent, balance, withdrawal ----------

test('invalid condition input is refused with Korean field errors', () =>
  withApp((app) => {
    const id = user(app, 20);
    const valid = form(app, id, 'futsal');
    const cases: [Partial<MatchRegistrationInput> & Record<string, unknown>, string][] = [
      [{ format: 'online' }, 'category'],
      [{ windows: [] }, 'windows'],
      [{ windows: [{ date: day(app, 3), start: '20:00', end: '19:00' }] }, 'windows.0'],
      [{ windows: [{ date: day(app, 3), start: '19:00', end: '20:00' }] }, 'windows.0'],
      [{ windows: [{ date: day(app, -1), start: '19:00', end: '22:00' }] }, 'windows.0'],
      [{ windows: [{ date: '2026-02-30', start: '19:00', end: '22:00' }] }, 'windows.0'],
      [{ ageMin: 40, ageMax: 30 }, 'ageRange'],
      [{ sizeMin: 5, sizeMax: 4 }, 'size'],
      [{ sizeMax: 50 }, 'size'],
      [{ skill: 5 as 4 }, 'skill'],
      [{ genderMix: 'all' as 'any' }, 'genderMix'],
      [{ ageRequired: 'yes' as unknown as boolean }, 'ageRequired'],
      [{ departure: null }, 'departure'],
      [{ maxTravelMinutes: 500 }, 'maxTravelMinutes'],
      [{ maxExtraCostKrw: -1 }, 'maxExtraCostKrw'],
      [{ consent: false }, 'consent'],
    ];
    for (const [patch, field] of cases) {
      const errors = fieldErrors(() => registerRequest(app, id, { ...valid, ...patch }));
      assert.ok(errors[field], `${JSON.stringify(patch)} → ${field}`);
      assert.match(errors[field] ?? '', /[가-힣]/, 'Korean message');
    }
    assert.equal(listRequests(app, id).requests.length, 0, 'nothing was registered');
  }));

test('the consent snapshot is stored with the request and summarizes the terms', () =>
  withApp((app) => {
    const id = user(app, 20);
    const request = registerRequest(app, id, form(app, id, 'futsal', { maxExtraCostKrw: 9000 }));
    assert.equal(request.status, 'waiting');
    assert.equal(request.consent.escrowTokens, POLICY.escrowTokens);
    assert.equal(request.consent.consentedAt, app.clock.now().toISOString());
    const terms = request.consent.terms.join('\n');
    for (const expected of ['19:00–22:00', '최대 60분', `예치금: ${POLICY.escrowTokens}토큰`, '9,000원', '24시간 전까지 무료', '노쇼', '자동으로 예치']) {
      assert.ok(terms.includes(expected), `consent terms mention ${expected}`);
    }
    const online = registerRequest(app, id, form(app, id, 'online-study'));
    assert.equal(online.conditions.departure, null);
    assert.equal(online.conditions.maxTravelMinutes, null);
  }));

test('registration is refused with a top-up prompt when the available balance is below the escrow', () =>
  withApp((app) => {
    const id = user(app, POLICY.escrowTokens - 1);
    assert.throws(
      () => registerRequest(app, id, form(app, id, 'futsal')),
      (e) => e instanceof HttpError && e.status === 422 && e.code === 'insufficient_balance' && /충전/.test(e.message),
    );
    assert.equal(listRequests(app, id).requests.length, 0);
  }));

test('a waiting request can be withdrawn without moving tokens; a duplicate category is refused', () =>
  withApp(async (app) => {
    const id = user(app, 20);
    const request = registerRequest(app, id, form(app, id, 'futsal'));
    assert.throws(() => registerRequest(app, id, form(app, id, 'futsal')), (e) => e instanceof HttpError && e.status === 409);
    await app.jobs.idle();
    const entries = listUserEntries(app, id).length;
    const withdrawn = withdrawRequest(app, id, request.id);
    assert.equal(withdrawn.status, 'withdrawn');
    assert.equal(listUserEntries(app, id).length, entries);
    assert.deepEqual(getBalances(app, id), { available: 20, escrow: 0 });
    assert.throws(() => withdrawRequest(app, id, request.id), (e) => e instanceof HttpError && e.status === 409);
    assert.equal(registerRequest(app, id, form(app, id, 'futsal')).status, 'waiting', 'a withdrawn request frees the category');
  }));

// ---------- R6, R7, R8: formation, escrow, reasons ----------

async function formFour(app: AppContext, skills = [2, 2, 3, 3]): Promise<string[]> {
  const ids = skills.map((_, i) => user(app, 20, { birthYear: 1990 + i, gender: i % 2 ? 'male' : 'female' }));
  ids.forEach((id, i) => registerRequest(app, id, form(app, id, 'futsal', { skill: skills[i] as 1 })));
  await app.jobs.idle();
  return ids;
}

test('a formed group holds every escrow with a key derived from the meeting and stores its teams', () =>
  withApp(async (app) => {
    const ids = await formFour(app);
    const meeting = mine(app, ids[0] as string).meeting;
    assert.ok(meeting);
    assert.equal(meeting.status, 'confirmed');
    for (const id of ids) {
      assert.equal(mine(app, id).status, 'matched');
      assert.deepEqual(getBalances(app, id), { available: 14, escrow: 6 });
    }
    const key = app.db.prepare('SELECT operation FROM idempotency_keys WHERE key = ?').get(`meeting:${meeting.id}:hold`) as { operation: string };
    assert.equal(key.operation, 'hold-group');
    const teams = meeting.members.map((m) => m.team);
    assert.deepEqual([teams.filter((t) => t === 1).length, teams.filter((t) => t === 2).length], [2, 2]);
    assert.equal(meetingHardViolations(app, meeting.id).length, 0);
    assert.ok(verifyLedger(app).ok);
  }));

test('the reasons are built only from the computed group values', () =>
  withApp(async (app) => {
    const ids = await formFour(app, [1, 2, 3, 4]);
    const meeting = mine(app, ids[0] as string).meeting;
    assert.ok(meeting);
    const r = meeting.reasons;
    assert.equal(r.commonTime.start, meeting.startsAt);
    assert.equal(r.commonTime.end, meeting.endsAt);
    assert.equal(r.commonTime.minutes, POLICY.matching.meetingMinutes.futsal);
    const travelByName = new Map(meeting.members.map((m) => [m.nickname, m.travelMinutes]));
    assert.equal(r.travel?.length, 4);
    for (const t of r.travel ?? []) assert.equal(travelByName.get(t.nickname), t.minutes);
    const skills = meeting.members.map((m) => m.skill);
    assert.deepEqual(r.skill, { min: Math.min(...skills), max: Math.max(...skills), spread: Math.max(...skills) - Math.min(...skills) });
    assert.equal(r.averageManner, meeting.members.reduce((s, m) => s + m.manner, 0) / 4);
    const sum = (team: number) => meeting.members.filter((m) => m.team === team).reduce((s, m) => s + m.skill, 0);
    assert.deepEqual(r.teams, { sums: [sum(1), sum(2)], diff: Math.abs(sum(1) - sum(2)) });
    const lines = reasonLines(r).map((l) => l.label);
    assert.deepEqual(lines, ['공통 시간', '이동시간', '숙련도', '매너', '팀 밸런스']);
  }));

test('all-or-nothing escrow: a short member fails the whole group and nobody is debited', () =>
  withApp(async (app) => {
    const rich = [1, 2, 3].map(() => user(app, 20));
    const poor = user(app, POLICY.escrowTokens);
    const other = user(app, 20);
    // The poor user's balance drops after registering: their other group takes the escrow first.
    for (const id of [other, ...rich.slice(0, 2)]) registerRequest(app, id, form(app, id, 'boardgame'));
    registerRequest(app, poor, form(app, poor, 'boardgame'));
    for (const id of rich) registerRequest(app, id, form(app, id, 'futsal'));
    registerRequest(app, poor, form(app, poor, 'futsal'));
    await app.jobs.idle();

    const short = mine(app, poor, 'futsal');
    assert.equal(short.status, 'needs_charge');
    assert.ok(short.escrowFailure?.mine);
    assert.equal(short.escrowFailure?.missing, POLICY.escrowTokens);
    assert.equal(meetingStatus(app, short.escrowFailure?.meetingId ?? ''), 'escrow_failed');
    const waiting = rich.map((id) => mine(app, id, 'futsal'));
    assert.deepEqual(waiting.map((r) => r.status), ['waiting', 'waiting', 'waiting']);
    assert.ok(waiting.every((r) => r.escrowFailure && !r.escrowFailure.mine));
    assert.ok(waiting.every((r, i) => i === 0 || r.id > (waiting[i - 1] as MatchRequestView).id), 'original order kept');
    assert.deepEqual(getBalances(app, rich[2] as string), { available: 20, escrow: 0 });
    assert.ok(verifyLedger(app).ok);

    // After a top-up the request rejoins the queue and the group forms.
    assert.throws(() => resumeRequest(app, poor, short.id), (e) => e instanceof HttpError && e.status === 422);
    topup(app, { userId: poor, amount: 10, idempotencyKey: 'poor-more' });
    assert.equal(resumeRequest(app, poor, short.id).status, 'waiting');
    await app.jobs.idle();
    assert.equal(mine(app, poor, 'futsal').status, 'matched');
    assert.deepEqual(waiting.map((r) => mine(app, rich[waiting.indexOf(r)] as string, 'futsal').status), ['matched', 'matched', 'matched']);
    assert.ok(verifyLedger(app).ok);
  }));

// ---------- R9: reasons, counts and suggestions ----------

test('a request that cannot be grouped names one reason code with its counts', () =>
  withApp(async (app) => {
    const window = (start: string, end: string) => [{ date: day(app, 3), start, end }];
    // no_common_time: everybody overlaps A, but never for the 120 minutes futsal needs.
    const a = user(app, 20);
    registerRequest(app, a, form(app, a, 'futsal', { windows: window('10:00', '12:00') }));
    for (const w of [window('11:00', '13:00'), window('11:00', '13:00'), window('11:30', '13:30')]) {
      const id = user(app, 20);
      registerRequest(app, id, form(app, id, 'futsal', { windows: w }));
    }
    // hard_condition_mismatch: B wants women only (필수); everyone else is a man.
    const b = user(app, 20);
    registerRequest(app, b, form(app, b, 'boardgame', { genderMix: 'same', genderRequired: true }));
    for (let i = 0; i < 3; i += 1) {
      const id = user(app, 20, { gender: 'male' });
      registerRequest(app, id, form(app, id, 'boardgame'));
    }
    // out_of_travel_range: C in 해운대 and the others in 창원 each travel 30 minutes at most.
    const c = user(app, 20);
    registerRequest(app, c, form(app, c, 'surfing', { maxTravelMinutes: 30 }));
    for (let i = 0; i < 3; i += 1) {
      const id = user(app, 20, { district: 'gyeongnam-changwon' });
      registerRequest(app, id, form(app, id, 'surfing', { maxTravelMinutes: 30 }));
    }
    await app.jobs.idle();

    const info = (id: string, category: CategoryId) => mine(app, id, category).waiting;
    assert.deepEqual(info(a, 'futsal') && { ...info(a, 'futsal'), suggestions: [] }, { reason: 'no_common_time', compatible: 1, needed: 4, suggestions: [] });
    assert.equal(info(b, 'boardgame')?.reason, 'hard_condition_mismatch');
    assert.equal(info(b, 'boardgame')?.compatible, 1);
    assert.equal(info(c, 'surfing')?.reason, 'out_of_travel_range');
    for (const [id, category] of [[a, 'futsal'], [b, 'boardgame'], [c, 'surfing']] as const) {
      assert.equal(mine(app, id, category).status, 'waiting');
    }
  }));

test('no_venue_in_range: everyone is close but no venue fits every cost cap', () =>
  withApp(async (app) => {
    const ids = [1, 2, 3, 4].map(() => user(app, 20));
    ids.forEach((id, i) => registerRequest(app, id, form(app, id, 'futsal', { maxExtraCostKrw: i === 0 ? 1000 : 10_000 })));
    await app.jobs.idle();
    const waiting = mine(app, ids[0] as string).waiting;
    assert.equal(waiting?.reason, 'no_venue_in_range');
    const cost = waiting?.suggestions.find((s) => s.kind === 'cost');
    const cheapest = Math.min(...SEED_VENUES.filter((v) => v.category === 'futsal').map((v) => v.costKrw));
    assert.equal(cost?.conditions.maxExtraCostKrw, cheapest);
  }));

test('a suggestion changes the request only after the user confirms it', () =>
  withApp(async (app) => {
    const a = user(app, 20);
    const b = user(app, 20);
    registerRequest(app, a, form(app, a, 'futsal', { sizeMin: 2, sizeMax: 4, windows: evening(app, 5) }));
    registerRequest(app, b, form(app, b, 'futsal', { sizeMin: 2, sizeMax: 4, windows: evening(app, 6) }));
    await app.jobs.idle();
    const before = mine(app, a);
    assert.equal(before.waiting?.reason, 'not_enough_people');
    const suggestion = before.waiting?.suggestions.find((s) => s.kind === 'time');
    assert.ok(suggestion, 'a time change is suggested');
    assert.deepEqual(mine(app, a).conditions, before.conditions, 'listing suggestions changes nothing');

    assert.throws(() => applySuggestion(app, a, before.id, { suggestionId: suggestion.id }), (e) => e instanceof HttpError && e.code === 'validation');
    assert.throws(
      () => applySuggestion(app, a, before.id, { suggestionId: 'travel:999', consent: true }),
      (e) => e instanceof HttpError && e.code === 'suggestion_expired',
    );
    const applied = applySuggestion(app, a, before.id, { suggestionId: suggestion.id, consent: true });
    assert.deepEqual(applied.conditions.windows, suggestion.conditions.windows);
    assert.equal(applied.id, before.id, 'the registration order is kept');
    assert.ok(applied.consent.terms.some((t) => t.includes(seoulDateKey(suggestion.conditions.windows[0]?.start ?? '').slice(8) + '일')));
    await app.jobs.idle();
    const after = mine(app, a);
    assert.equal(after.status, 'matched');
    assert.equal(after.meeting?.members.length, suggestion.groupSize);
    assert.equal(after.meeting?.startsAt, suggestion.conditions.windows[0]?.start);
  }));

// ---------- R10: asynchronous matching ----------

test('registration responds while the matching job is still pending; the job then forms the group', async () => {
  const server = await startTestServer();
  after(() => server.close());
  const client = server.client();
  await client.login('u01');
  await client.post('/api/users/u01/wallet/topups', { tokens: 10, method: 'card', idempotencyKey: 'async-topup' });
  const options = await client.get<MatchOptions>('/api/match/options');
  assert.equal(options.status, 200);

  const release = server.app.jobs.hold();
  const registered = await client.post<MatchRequestResponse>('/api/users/u01/match-requests', { ...options.body.defaults.futsal, consent: true });
  assert.equal(registered.status, 200);
  assert.equal(registered.body.request.status, 'waiting');
  assert.equal(server.app.jobs.isPending('matching'), true, 'the response arrived before the job ran');
  const pending = await client.get<MatchRequestsResponse>('/api/users/u01/match-requests');
  assert.equal(pending.body.matchingPending, true);
  assert.equal(pending.body.requests[0]?.status, 'waiting');
  assert.equal(pending.body.requests[0]?.waiting?.reason, null, 'a group is possible: no waiting reason yet');

  release();
  await server.app.jobs.idle();
  const done = await client.get<MatchRequestsResponse>('/api/users/u01/match-requests');
  assert.equal(done.body.matchingPending, false);
  assert.equal(done.body.requests[0]?.status, 'matched');
});

test('match APIs: 401 without a session, 403 for another user, and members never expose birth year or contact', async () => {
  const server = await startTestServer();
  after(() => server.close());
  const anonymous = server.client();
  assert.equal((await anonymous.get('/api/users/u01/match-requests')).status, 401);
  assert.equal((await anonymous.get('/api/match/options')).status, 401);

  const owner = server.client();
  await owner.login('u01');
  await owner.post('/api/users/u01/wallet/topups', { tokens: 10, method: 'card', idempotencyKey: 'auth-topup' });
  const options = (await owner.get<MatchOptions>('/api/match/options')).body;
  const created = await owner.post<MatchRequestResponse>('/api/users/u01/match-requests', { ...options.defaults.surfing, consent: true });
  await server.app.jobs.idle();

  const other = server.client();
  await other.login('u02');
  assert.equal((await other.get('/api/users/u01/match-requests')).status, 403);
  assert.equal((await other.post(`/api/users/u01/match-requests/${created.body.request.id}/withdraw`)).status, 403);
  const foreign = await other.post<ApiErrorBody>(`/api/users/u02/match-requests/${created.body.request.id}/withdraw`);
  assert.equal(foreign.status, 403, 'another user’s request id under one’s own path');
  const invalid = await other.post<ApiErrorBody>('/api/users/u02/match-requests', { format: 'offline', consent: true });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.body.error.fields?.windows);

  const list = await owner.get<MatchRequestsResponse>('/api/users/u01/match-requests');
  const meeting = list.body.requests[0]?.meeting;
  assert.ok(meeting, 'u01 joined the seeded surfing group');
  assert.equal(meeting.venue?.id.startsWith('v-surfing'), true);
  const json = JSON.stringify(meeting);
  for (const forbidden of ['birth', '19', 'phone', 'email', 'userId', 'u0', 'u1', 'u3']) {
    if (forbidden === '19') assert.doesNotMatch(json, /"(19|20)\d\d"/);
    else assert.ok(!json.includes(`"${forbidden}`), `the group view must not contain ${forbidden}`);
  }
  assert.ok(meeting.members.every((m) => /^\d0대 (초반|중반|후반)$/.test(m.ageBand)));
});

// ---------- R12: seeded pool ----------

test('a featured persona who submits the default values is matched in each of the five categories', () =>
  withApp(async (app) => {
    topup(app, { userId: 'u01', amount: POLICY.escrowTokens * CATEGORIES.length, idempotencyKey: 'persona' });
    for (const category of CATEGORIES) {
      registerRequest(app, 'u01', { ...matchDefaults(app, 'u01')[category.id], consent: true });
      await app.jobs.idle();
      const request = mine(app, 'u01', category.id);
      assert.equal(request.status, 'matched', `${category.id}`);
      assert.equal(meetingHardViolations(app, request.meeting?.id ?? '').length, 0);
    }
    assert.ok(verifyLedger(app).ok);
  }));

test('the documented combination (보드게임, the day after tomorrow 19:00–22:00) yields not_enough_people', () =>
  withApp(async (app) => {
    topup(app, { userId: 'u01', amount: 10, idempotencyKey: 'persona' });
    const defaults = matchDefaults(app, 'u01').boardgame;
    registerRequest(app, 'u01', { ...defaults, windows: [{ date: day(app, 2), start: '19:00', end: '22:00' }], consent: true });
    await app.jobs.idle();
    const request = mine(app, 'u01', 'boardgame');
    assert.equal(request.status, 'waiting');
    assert.equal(request.waiting?.reason, 'not_enough_people');
    assert.deepEqual([request.waiting?.compatible, request.waiting?.needed], [2, 4]);
    assert.ok(request.waiting?.suggestions.some((s) => s.kind === 'time'), 'moving to tomorrow’s pool is suggested');
  }));

test('the seed has the sample places and the waiting pool, and reset restores the pool', () =>
  withApp(async (app) => {
    const venues = app.db.prepare('SELECT category, COUNT(*) AS n FROM venues GROUP BY category').all() as { category: string; n: number }[];
    assert.ok(venues.reduce((s, v) => s + v.n, 0) >= 24);
    assert.deepEqual(venues.map((v) => v.category).sort(), ['boardgame', 'futsal', 'running', 'surfing']);
    const asymmetric = app.db
      .prepare('SELECT COUNT(*) AS n FROM travel_times a JOIN travel_times b ON a.from_district = b.to_district AND a.to_district = b.from_district WHERE a.minutes <> b.minutes')
      .get() as { n: number };
    assert.equal(asymmetric.n, 0);
    const pairs = app.db.prepare('SELECT COUNT(*) AS n FROM travel_times').get() as { n: number };
    const districts = app.db.prepare('SELECT COUNT(DISTINCT from_district) AS n FROM travel_times').get() as { n: number };
    assert.equal(pairs.n, districts.n * districts.n);

    const waitingCount = () => (app.db.prepare("SELECT COUNT(*) AS n FROM match_requests WHERE status = 'waiting'").get() as { n: number }).n;
    assert.equal(waitingCount(), SEED_POOL.length);
    for (const entry of SEED_POOL) assert.equal(getBalances(app, entry.userId).available, SEED_POOL_TOKENS);
    const seeded = snapshotData(app.db);

    topup(app, { userId: 'u01', amount: 10, idempotencyKey: 'persona' });
    registerRequest(app, 'u01', { ...matchDefaults(app, 'u01').futsal, consent: true });
    await app.jobs.idle();
    assert.equal(waitingCount(), SEED_POOL.length - 3);
    resetDemo(app);
    assert.deepEqual(snapshotData(app.db), seeded);
  }));
