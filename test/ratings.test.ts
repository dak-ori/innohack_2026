// Peer ratings and reputation of meetings from before the pivot: who may rate whom and when, the
// averages, and how they combine with no-show penalties. The meetings are legacy records built by
// legacy-fixtures.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIsolatedContext } from '../src/server/context.ts';
import { submitRating, ratingOptions } from '../src/server/services/ratings.ts';
import { effectiveManner, effectiveSkill, ratingAverages, reputation } from '../src/server/services/reputation.ts';
import { meetingRow, confirmationEnd } from '../src/server/services/attendance.ts';
import { processMeetingClock } from '../src/server/services/meeting-clock.ts';
import { makeDemoNoShow, correctRuling } from '../src/server/services/settlement.ts';
import { verifyLedger } from '../src/server/services/ledger.ts';
import { startTestServer } from './helpers.ts';
import { finishLegacyMeeting, formLegacyGroup } from './legacy-fixtures.ts';

test('a member of a meeting where nobody attended cannot rate', async () => {
  const app = createIsolatedContext();
  try {
    const { meetingId: id, users } = await formLegacyGroup(app, 'futsal', ['N', 'J', 'K', 'L']);
    app.clock.set(new Date(confirmationEnd(meetingRow(app, id)) + 1));
    processMeetingClock(app);
    assert.equal(meetingRow(app, id).status, 'settled');
    assert.throws(() => submitRating(app, id, users[0]!.id, users[1]!.id, { manner: 3, punctuality: 3, skillFit: 0 }), /출석이 확인된/);
    assert.equal(verifyLedger(app).ok, true);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
});
test('rating authorization, duplicate, expired window, validation and averages', async () => {
  const app = createIsolatedContext();
  try {
    const { meetingId: id, users } = await formLegacyGroup(app);
    const a = users[0]!,
      b = users[1]!;
    const input = { manner: 5, punctuality: 4, skillFit: 1 };
    assert.throws(() => submitRating(app, id, a.id, b.id, input), /출석이 확인된/);
    finishLegacyMeeting(app, id, users);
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
    const { meetingId: id, users } = await formLegacyGroup(server.app);
    finishLegacyMeeting(server.app, id, users);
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

test('rating averages combine with penalties and clamp at one', async () => {
  const app = createIsolatedContext();
  try {
    const { meetingId: id, users } = await formLegacyGroup(app);
    finishLegacyMeeting(app, id, users);
    const [a, b, c, d] = users;
    submitRating(app, id, a!.id, b!.id, { manner: 1, punctuality: 1, skillFit: -1 });
    submitRating(app, id, c!.id, b!.id, { manner: 1, punctuality: 3, skillFit: 1 });
    submitRating(app, id, a!.id, c!.id, { manner: 5, punctuality: 5, skillFit: 1 });
    assert.deepEqual(ratingAverages(app, b!.id), { count: 2, manner: 1, punctuality: 2, skillFit: 0 });
    assert.equal(effectiveSkill(app, c!.id, 4), 5);
    assert.equal(effectiveSkill(app, d!.id, 1), 1);
    // The same four meet again; B and C do not show up.
    const second = (await formLegacyGroup(app, 'futsal', users)).meetingId;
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
