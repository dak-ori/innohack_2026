import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIsolatedContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { attendanceFixture, verifyFixtureMember } from '../src/scenarios/attendance.ts';
import { attendanceRow, checkinWindow, confirmationEnd, meetingRow } from '../src/server/services/attendance.ts';
import {
  cancelMeeting,
  cancelParticipation,
  confirmObjection,
  correctRuling,
  fileObjection,
  processMeetingClock,
  ruleObjection,
  settleMeeting,
  settlementView,
} from '../src/server/services/settlement.ts';
import { getBalances, hold, verifyLedger } from '../src/server/services/ledger.ts';
import { effectiveManner, reputation } from '../src/server/services/reputation.ts';
import { getRoom } from '../src/server/services/chat.ts';
import { settlementScenarios } from '../src/scenarios/settlement.ts';

for (const scenario of settlementScenarios)
  test(`settlement scenario invariants: ${scenario.id}`, async () => {
    const app = createIsolatedContext();
    try {
      await scenario.run({ app, fact: () => {} });
    } finally {
      await app.jobs.idle();
      app.db.close();
    }
  });

test('early ruling keeps settlement cancellable; cancellation clears provisional no-show history', async () => {
  const app = createIsolatedContext();
  try {
    const { id, users } = await attendanceFixture(app);
    const meeting = meetingRow(app, id);
    app.clock.set(new Date(meeting.starts_at));
    for (const u of users.slice(0, 3)) verifyFixtureMember(app, id, u.id);
    app.clock.set(new Date(checkinWindow(meeting).close + 1));
    processMeetingClock(app);
    fileObjection(app, id, users[3]!.id, { body: '확인 요청' });
    ruleObjection(app, id, users[3]!.id, { decision: 'reject', note: '증빙 없음' });
    assert.equal(meetingRow(app, id).status, 'confirmed');
    assert.equal(settleMeeting(app, id), false);
    cancelMeeting(app, id, { reason: '인증 장애' });
    assert.equal(reputation(app, users[3]!.id).noShow, 0);
    assert.deepEqual(getBalances(app, users[3]!.id), { available: 20, escrow: 0 });
    assert.equal(verifyLedger(app).ok, true);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
});

test('pending objection survives expiry, evidence cannot decide, rejection settles once and corrects all-no-show', async () => {
  const app = createIsolatedContext();
  try {
    const { id, users } = await attendanceFixture(app);
    const last = users.at(-1)!;
    const meeting = meetingRow(app, id);
    app.clock.set(new Date(checkinWindow(meeting).close + 1));
    processMeetingClock(app);
    fileObjection(app, id, last.id, { body: '증빙 확인 요청' });
    assert.throws(() => confirmObjection(app, id, users[0]!.id, last.id));
    assert.throws(() => fileObjection(app, id, last.id, { body: '중복' }));
    app.clock.set(new Date(confirmationEnd(meeting) + 1));
    processMeetingClock(app);
    assert.equal(attendanceRow(app, id, last.id).status, 'objection_pending');
    assert.equal(meetingRow(app, id).status, 'confirmed');
    ruleObjection(app, id, last.id, { decision: 'reject', note: '증빙 없음' });
    assert.equal(meetingRow(app, id).status, 'settled');
    await Promise.all([
      Promise.resolve().then(() => settleMeeting(app, id)),
      Promise.resolve().then(() => settleMeeting(app, id)),
    ]);
    assert.deepEqual(getBalances(app, last.id), { available: 20, escrow: 0 });
    correctRuling(app, id, last.id, { note: '추가 증빙 승인' });
    assert.equal(effectiveManner(app, last.id), 3);
    assert.equal(verifyLedger(app).ok, true);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
});

test('multiple no-shows split pooled tokens equally and corrections reverse only attributed contributions', async () => {
  const app = createIsolatedContext();
  try {
    const { id, users } = await attendanceFixture(app, 'futsal', ['A', 'B', 'C', 'D', 'E', 'F']);
    const meeting = meetingRow(app, id);
    app.clock.set(new Date(meeting.starts_at));
    for (const u of users.slice(0, 4)) verifyFixtureMember(app, id, u.id);
    app.clock.set(new Date(confirmationEnd(meeting) + 1));
    processMeetingClock(app);
    assert.deepEqual(
      users.map((u) => getBalances(app, u.id).available),
      [23, 23, 23, 23, 14, 14],
    );
    correctRuling(app, id, users[4]!.id, { note: '복구 1' });
    correctRuling(app, id, users[5]!.id, { note: '복구 2' });
    assert.deepEqual(
      users.map((u) => getBalances(app, u.id).available),
      [20, 20, 20, 20, 20, 20],
    );
    assert.equal(verifyLedger(app).ok, true);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
});

test('failed token correction moves no tokens, reverses penalty and cannot repeat', async () => {
  const app = createIsolatedContext();
  try {
    const { id, users } = await attendanceFixture(app);
    const meeting = meetingRow(app, id);
    app.clock.set(new Date(meeting.starts_at));
    for (const u of users.slice(0, 3)) verifyFixtureMember(app, id, u.id);
    app.clock.set(new Date(confirmationEnd(meeting) + 1));
    processMeetingClock(app);
    hold(app, { userId: users[0]!.id, amount: 21, idempotencyKey: 'spend-reward' });
    const before = app.db.prepare('SELECT * FROM ledger_entries').all();
    correctRuling(app, id, users[3]!.id, { note: '참석 확인' });
    assert.deepEqual(app.db.prepare('SELECT * FROM ledger_entries').all(), before);
    assert.equal(effectiveManner(app, users[3]!.id), 3);
    const state = snapshotData(app.db);
    correctRuling(app, id, users[3]!.id, { note: '재시도' });
    assert.deepEqual(snapshotData(app.db), state);
    assert.equal(verifyLedger(app).ok, true);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
});

test('member cancellation cutoff, minimum size, room removal and venue replacement then exhausted cancellation', async () => {
  const app = createIsolatedContext();
  try {
    const { id, users } = await attendanceFixture(app);
    cancelParticipation(app, id, users[0]!.id);
    assert.equal(meetingRow(app, id).status, 'cancelled');
    assert.throws(() => getRoom(app, users[0]!.id, id));
    assert.ok(users.every((u) => getBalances(app, u.id).available === 20));
    const group = await attendanceFixture(app);
    app.clock.set(new Date(Date.parse(meetingRow(app, group.id).starts_at) - 23 * 3_600_000));
    assert.throws(() => cancelParticipation(app, group.id, group.users[0]!.id));
    const prior = meetingRow(app, group.id).venue_id;
    let result = cancelMeeting(app, group.id, { reason: '장소 이용 불가' });
    assert.equal(result.status, 'venue_changed');
    assert.notEqual(meetingRow(app, group.id).venue_id, prior);
    for (let n = 0; result.status === 'venue_changed'; n++) {
      assert.ok(n < 100);
      result = cancelMeeting(app, group.id, { reason: '장소 이용 불가' });
    }
    assert.equal(result.status, 'cancelled');
    assert.ok(group.users.every((u) => getBalances(app, u.id).available === 20));
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM penalties').get()!.n, 0);
    assert.equal(verifyLedger(app).ok, true);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
});
