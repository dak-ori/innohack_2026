import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIsolatedContext } from '../src/server/context.ts';
import { attendanceFixture } from '../src/scenarios/attendance.ts';
import { finishFixture, ratingFeedback } from '../src/scenarios/rating-feedback.ts';
import { submitRating, ratingOptions } from '../src/server/services/ratings.ts';
import { effectiveManner, effectiveSkill, ratingAverages, reputation } from '../src/server/services/reputation.ts';
import { meetingRow, confirmationEnd } from '../src/server/services/attendance.ts';
import { loadWaitingPool, engineContext } from '../src/server/services/matching.ts';
import { form, dayKey, requestOf } from '../src/scenarios/match-fixtures.ts';
import { hardViolations, scoreGroup } from '../src/server/services/match-engine.ts';
import { makeDemoNoShow, processMeetingClock, correctRuling } from '../src/server/services/settlement.ts';
import { registerRequest } from '../src/server/services/match-requests.ts';
import { verifyLedger } from '../src/server/services/ledger.ts';
import { startTestServer } from './helpers.ts';

test('ratings change the next competing candidate without manual recomputation', async () => {
  const app = createIsolatedContext();
  try {
    await ratingFeedback.run({ app, fact: () => {} });
  } finally {
    app.db.close();
  }
});
test('rating authorization, duplicate, expired window, validation, averages and matching inputs', async () => {
  const app = createIsolatedContext();
  try {
    const { id, users } = await attendanceFixture(app);
    const a = users[0]!,
      b = users[1]!;
    const input = { manner: 5, punctuality: 4, skillFit: 1 };
    assert.throws(() => submitRating(app, id, a.id, b.id, input), /출석이 확인된/);
    finishFixture(app, id, users);
    assert.throws(() => submitRating(app, id, a.id, a.id, input), /자신/);
    assert.throws(() => submitRating(app, id, 'u01', b.id, input));
    assert.throws(() => submitRating(app, id, a.id, b.id, { ...input, manner: 1.5 }));
    const ledger = app.db.prepare('SELECT * FROM ledger_entries').all();
    submitRating(app, id, a.id, b.id, input);
    assert.deepEqual(app.db.prepare('SELECT * FROM ledger_entries').all(), ledger);
    assert.throws(() => submitRating(app, id, a.id, b.id, input), /이미/);
    assert.deepEqual(ratingAverages(app, b.id), { count: 1, manner: 5, punctuality: 4, skillFit: 1 });
    assert.equal(effectiveManner(app, b.id), 5);
    assert.equal(effectiveSkill(app, b.id, 4), 5);
    assert.equal(ratingOptions(app, id, a.id).members.find((m) => m.userId === b.id)!.rated, 1);
    registerRequest(
      app,
      b.id,
      form(app, b, 'futsal', { skill: 4, windows: [{ date: dayKey(app, 3), start: '19:00', end: '22:00' }] }),
    );
    const candidate = loadWaitingPool(app).find((c) => c.userId === b.id)!;
    assert.equal(candidate.skill, 5);
    assert.equal(candidate.manner, 5);
    assert.equal(candidate.punctuality, 4);
    app.clock.set(new Date(Date.parse(meetingRow(app, id).ends_at) + 7 * 86400000 + 1));
    assert.throws(() => submitRating(app, id, users[2]!.id, b.id, input), /7일/);
    assert.equal(verifyLedger(app).ok, true);
    await app.jobs.idle();
  } finally {
    app.db.close();
  }
});
test('private reputation route never exposes another user penalty list', async () => {
  const server = await startTestServer();
  try {
    const { id, users } = await attendanceFixture(server.app);
    finishFixture(server.app, id, users);
    submitRating(server.app, id, users[0]!.id, users[1]!.id, { manner: 4, punctuality: 5, skillFit: -1 });
    const client = server.client();
    await client.switchUser(users[0]!.id);
    assert.equal((await client.get(`/api/users/${users[1]!.id}/reputation`)).status, 403);
    assert.equal((await client.get(`/api/users/${users[0]!.id}/reputation`)).status, 200);
    assert.equal(reputation(server.app, users[0]!.id).attended, 1);
  } finally {
    await server.close();
  }
});

test('rating averages combine with penalties, clamp at one and affect skill hard checks and punctuality score', async () => {
  const app = createIsolatedContext();
  try {
    const { id, users } = await attendanceFixture(app);
    finishFixture(app, id, users);
    const [a, b, c, d] = users;
    submitRating(app, id, a!.id, b!.id, { manner: 1, punctuality: 1, skillFit: -1 });
    submitRating(app, id, c!.id, b!.id, { manner: 1, punctuality: 3, skillFit: 1 });
    submitRating(app, id, a!.id, c!.id, { manner: 5, punctuality: 5, skillFit: 1 });
    assert.deepEqual(ratingAverages(app, b!.id), { count: 2, manner: 1, punctuality: 2, skillFit: 0 });
    assert.equal(effectiveSkill(app, c!.id, 4), 5);
    assert.equal(effectiveSkill(app, d!.id, 1), 1);
    const resume = app.jobs.hold();
    for (const u of users)
      registerRequest(
        app,
        u.id,
        form(app, u, 'futsal', {
          skill: 2,
          skillRequired: false,
          windows: [{ date: dayKey(app, 3), start: '19:00', end: '22:00' }],
          sizeMin: 4,
          sizeMax: 4,
        }),
      );
    const candidates = loadWaitingPool(app).filter((m) => users.some((u) => u.id === m.userId));
    const ctx = engineContext(app);
    const slot = candidates[0]!.windows[0]!;
    const changed = candidates.map((m) => ({
      ...m,
      skillRequired: true,
      skill: m.userId === c!.id ? effectiveSkill(app, c!.id, 4) : 2,
    }));
    assert.ok(
      hardViolations({ members: changed, slot, venue: ctx.venues[0]! }, ctx).some((reason) =>
        reason.includes('숙련도'),
      ),
    );
    const low = scoreGroup(
      candidates.map((m) => ({ ...m, punctuality: 1 })),
      slot,
      null,
      ctx,
    );
    assert.ok(
      scoreGroup(
        candidates.map((m) => ({ ...m, punctuality: 5 })),
        slot,
        null,
        ctx,
      ) > low,
    );
    resume();
    await app.jobs.idle();
    const second = requestOf(app, a!, 'futsal').meeting!.id;
    makeDemoNoShow(app, second, { userIds: [b!.id, c!.id] });
    app.clock.set(new Date(confirmationEnd(meetingRow(app, second)) + 1));
    processMeetingClock(app);
    assert.equal(effectiveManner(app, b!.id), 1);
    assert.equal(effectiveManner(app, c!.id), 4.5);
    correctRuling(app, second, c!.id, { note: '출석 증빙 확인' });
    assert.equal(effectiveManner(app, c!.id), 5);
    assert.equal(verifyLedger(app).ok, true);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
});
