// Settlement, objections, corrections and cancellation of meetings from before the pivot (version 1:
// 6-token escrow, two-factor check-in, a 24-hour objection window after the scheduled end, the whole
// forfeited pool shared among attendees, escrow returned when everyone is absent). The meetings are
// legacy records built by legacy-fixtures.ts; every outcome goes through the real services.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { attendanceRow, checkinWindow, confirmationEnd, demoAttendance, meetingRow, offlineCheckin } from '../src/server/services/attendance.ts';
import {
  cancelMeeting,
  cancelParticipation,
  confirmObjection,
  correctRuling,
  fileObjection,
  ruleObjection,
  settleMeeting,
  settlementView,
} from '../src/server/services/settlement.ts';
import { processMeetingClock } from '../src/server/services/meeting-clock.ts';
import { getBalances, hold, verifyLedger } from '../src/server/services/ledger.ts';
import { effectiveManner, reputation } from '../src/server/services/reputation.ts';
import { getRoom } from '../src/server/services/chat.ts';
import { formLegacyGroup, verifyLegacyMember, type LegacyGroup, type LegacyUser } from './legacy-fixtures.ts';

const available = (app: AppContext, users: readonly LegacyUser[]) => users.map((u) => getBalances(app, u.id).available);
const escrow = (app: AppContext, users: readonly LegacyUser[]) => users.map((u) => getBalances(app, u.id).escrow);
const attendance = (app: AppContext, id: string, users: readonly LegacyUser[]) => users.map((u) => attendanceRow(app, id, u.id).status);
const manner = (app: AppContext, users: readonly LegacyUser[]) => users.map((u) => effectiveManner(app, u.id));
const count = (app: AppContext, sql: string) => (app.db.prepare(sql).get() as { n: number }).n;
const penaltyStatus = (app: AppContext, userId: string) =>
  (app.db.prepare('SELECT status FROM penalties WHERE user_id=?').get(userId) as { status: string } | undefined)?.status;

/** A futsal group on its own context; the context is closed once the queued jobs finished. */
async function withGroup(labels: readonly string[], run: (app: AppContext, group: LegacyGroup) => void | Promise<void>): Promise<void> {
  const app = createIsolatedContext();
  try {
    await run(app, await formLegacyGroup(app, 'futsal', labels));
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
}

/** At the start `present` check in; then the check-in window closes. */
function closeCheckin(app: AppContext, id: string, present: readonly LegacyUser[]): void {
  const meeting = meetingRow(app, id);
  app.clock.set(new Date(meeting.starts_at));
  for (const u of present) verifyLegacyMember(app, id, u.id);
  app.clock.set(new Date(checkinWindow(meeting).close + 1));
  processMeetingClock(app);
}

/** The 24-hour objection window after the scheduled end passes. */
function passObjectionWindow(app: AppContext, id: string): void {
  app.clock.set(new Date(confirmationEnd(meetingRow(app, id)) + 1));
  processMeetingClock(app);
}

test('no-show: unverified until the objection window ends, then the absentee forfeits to the attendees and settlement runs once', () =>
  withGroup(['A', 'B', 'C', 'D'], (app, { meetingId: id, users }) => {
    const last = users[3]!;
    closeCheckin(app, id, users.slice(0, 3));
    assert.equal(attendanceRow(app, id, last.id).status, 'unverified', 'not a no-show before the window ends');
    passObjectionWindow(app, id);
    assert.deepEqual(attendance(app, id, users), ['verified', 'verified', 'verified', 'no_show']);
    assert.deepEqual(available(app, users), [22, 22, 22, 14]);
    assert.equal(settlementView(app, id, last.id).unallocated, 0);
    assert.deepEqual(manner(app, users), [3, 3, 3, 2.5]);
    assert.equal(meetingRow(app, id).status, 'settled');
    assert.equal(settleMeeting(app, id), false, 'a settled meeting is not settled again');
    assert.deepEqual(available(app, users), [22, 22, 22, 14]);
    assert.equal(verifyLedger(app).ok, true);
  }));

test('all no-show: every escrow is returned and every member is penalized', () =>
  withGroup(['A', 'B', 'C', 'D'], (app, { meetingId: id, users }) => {
    closeCheckin(app, id, []);
    passObjectionWindow(app, id);
    assert.deepEqual(attendance(app, id, users), ['no_show', 'no_show', 'no_show', 'no_show']);
    assert.deepEqual(available(app, users), [20, 20, 20, 20]);
    assert.equal(settlementView(app, id, users[3]!.id).unallocated, 0);
    assert.deepEqual(manner(app, users), [2.5, 2.5, 2.5, 2.5]);
    assert.equal(meetingRow(app, id).status, 'settled');
    assert.equal(verifyLedger(app).ok, true);
  }));

test('verification reversal: a corrected no-show gets tokens, penalty and attendance back, and a second correction is a no-op', () =>
  withGroup(['A', 'B', 'C', 'D'], (app, { meetingId: id, users }) => {
    const last = users[3]!;
    const meeting = meetingRow(app, id);
    app.clock.set(new Date(meeting.starts_at));
    // One factor only: the last member stays unverified.
    const data = demoAttendance(app, id);
    assert.ok(data.venue);
    offlineCheckin(app, id, last.id, { factor: 'location', source: 'demo', lat: data.venue.lat, lng: data.venue.lng });
    closeCheckin(app, id, users.slice(0, 3));
    passObjectionWindow(app, id);
    assert.deepEqual(available(app, users), [22, 22, 22, 14]);
    correctRuling(app, id, last.id, { note: '현장 증빙 추가 확인' });
    assert.deepEqual(available(app, users), [20, 20, 20, 20]);
    assert.equal(settlementView(app, id, last.id).unallocated, 0);
    assert.deepEqual(manner(app, users), [3, 3, 3, 3]);
    assert.equal(penaltyStatus(app, last.id), 'reversed');
    assert.deepEqual(attendance(app, id, users), ['verified', 'verified', 'verified', 'verified']);
    const before = snapshotData(app.db);
    correctRuling(app, id, last.id, { note: '재요청' });
    assert.deepEqual(snapshotData(app.db), before, 'a repeated correction changes nothing');
    assert.equal(verifyLedger(app).ok, true);
  }));

test('meeting cancelled by the operator: every escrow is returned and nobody is penalized', () =>
  withGroup(['A', 'B', 'C', 'D'], (app, { meetingId: id, users }) => {
    assert.deepEqual(cancelMeeting(app, id, { reason: '기상 악화' }), { status: 'cancelled' });
    assert.equal(meetingRow(app, id).status, 'cancelled');
    assert.deepEqual(available(app, users), [20, 20, 20, 20]);
    assert.deepEqual(escrow(app, users), [0, 0, 0, 0]);
    assert.equal(count(app, 'SELECT COUNT(*) AS n FROM penalties'), 0);
    assert.deepEqual(manner(app, users), [3, 3, 3, 3]);
    assert.equal(verifyLedger(app).ok, true);
  }));

test('objection approved: a witness confirmation decides nothing, the operator ruling verifies and returns the escrow', () =>
  withGroup(['A', 'B', 'C', 'D'], (app, { meetingId: id, users }) => {
    const last = users[3]!;
    closeCheckin(app, id, users.slice(0, 3));
    fileObjection(app, id, last.id, { body: '함께 참석했지만 코드 확인에 실패했습니다.' });
    confirmObjection(app, id, users[0]!.id, last.id);
    assert.equal(attendanceRow(app, id, last.id).status, 'objection_pending', 'a witness does not change the status');
    ruleObjection(app, id, last.id, { decision: 'approve', note: '증빙 확인' });
    assert.deepEqual(attendance(app, id, users), ['verified', 'verified', 'verified', 'verified']);
    assert.deepEqual(available(app, users), [20, 20, 20, 20]);
    assert.equal(count(app, 'SELECT COUNT(*) AS n FROM penalties'), 0);
    assert.equal(verifyLedger(app).ok, true);
  }));

test('uneven split: four attendees share one forfeited escrow in whole tokens and the remainder stays unallocated', () =>
  withGroup(['A', 'B', 'C', 'D', 'E'], (app, { meetingId: id, users }) => {
    closeCheckin(app, id, users.slice(0, 4));
    passObjectionWindow(app, id);
    assert.deepEqual(available(app, users), [21, 21, 21, 21, 14]);
    assert.equal(settlementView(app, id, users[4]!.id).unallocated, 2);
    assert.equal(meetingRow(app, id).status, 'settled');
    assert.equal(verifyLedger(app).ok, true);
  }));

test('correction after a reward was spent: the penalty is reversed, no token moves and the unreturned amount is recorded', () =>
  withGroup(['A', 'B', 'C', 'D'], (app, { meetingId: id, users }) => {
    const last = users[3]!;
    closeCheckin(app, id, users.slice(0, 3));
    passObjectionWindow(app, id);
    hold(app, { userId: users[0]!.id, amount: 21, idempotencyKey: 'spent-reward-hold' });
    correctRuling(app, id, last.id, { note: '참석 증빙 확인, 보상금 잔액 부족' });
    const correction = app.db
      .prepare('SELECT tokens_restored, unreturned FROM ruling_corrections WHERE meeting_id=? AND user_id=?')
      .get(id, last.id) as { tokens_restored: number; unreturned: number } | undefined;
    assert.deepEqual({ ...correction }, { tokens_restored: 0, unreturned: 6 }, 'manual handling required');
    assert.equal(penaltyStatus(app, last.id), 'reversed');
    assert.equal(count(app, 'SELECT COUNT(*) AS n FROM ledger_accounts WHERE balance<0'), 0);
    assert.equal(verifyLedger(app).ok, true);
  }));

test('early ruling keeps settlement cancellable; cancellation clears provisional no-show history', () =>
  withGroup(['A', 'B', 'C', 'D'], (app, { meetingId: id, users }) => {
    closeCheckin(app, id, users.slice(0, 3));
    fileObjection(app, id, users[3]!.id, { body: '확인 요청' });
    ruleObjection(app, id, users[3]!.id, { decision: 'reject', note: '증빙 없음' });
    assert.equal(meetingRow(app, id).status, 'confirmed');
    assert.equal(settleMeeting(app, id), false);
    cancelMeeting(app, id, { reason: '인증 장애' });
    assert.equal(reputation(app, users[3]!.id).noShow, 0);
    assert.deepEqual(getBalances(app, users[3]!.id), { available: 20, escrow: 0 });
    assert.equal(verifyLedger(app).ok, true);
  }));

test('pending objection survives expiry, evidence cannot decide, rejection settles once and corrects all-no-show', () =>
  withGroup(['A', 'B', 'C', 'D'], async (app, { meetingId: id, users }) => {
    const last = users.at(-1)!;
    closeCheckin(app, id, []);
    fileObjection(app, id, last.id, { body: '증빙 확인 요청' });
    assert.throws(() => confirmObjection(app, id, users[0]!.id, last.id));
    assert.throws(() => fileObjection(app, id, last.id, { body: '중복' }));
    passObjectionWindow(app, id);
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
  }));

test('multiple no-shows split pooled tokens equally and corrections reverse only attributed contributions', () =>
  withGroup(['A', 'B', 'C', 'D', 'E', 'F'], (app, { meetingId: id, users }) => {
    const meeting = meetingRow(app, id);
    app.clock.set(new Date(meeting.starts_at));
    for (const u of users.slice(0, 4)) verifyLegacyMember(app, id, u.id);
    passObjectionWindow(app, id);
    assert.deepEqual(available(app, users), [23, 23, 23, 23, 14, 14]);
    correctRuling(app, id, users[4]!.id, { note: '복구 1' });
    correctRuling(app, id, users[5]!.id, { note: '복구 2' });
    assert.deepEqual(available(app, users), [20, 20, 20, 20, 20, 20]);
    assert.equal(verifyLedger(app).ok, true);
  }));

test('failed token correction moves no tokens, reverses penalty and cannot repeat', () =>
  withGroup(['A', 'B', 'C', 'D'], (app, { meetingId: id, users }) => {
    const meeting = meetingRow(app, id);
    app.clock.set(new Date(meeting.starts_at));
    for (const u of users.slice(0, 3)) verifyLegacyMember(app, id, u.id);
    passObjectionWindow(app, id);
    hold(app, { userId: users[0]!.id, amount: 21, idempotencyKey: 'spend-reward' });
    const before = app.db.prepare('SELECT * FROM ledger_entries').all();
    correctRuling(app, id, users[3]!.id, { note: '참석 확인' });
    assert.deepEqual(app.db.prepare('SELECT * FROM ledger_entries').all(), before);
    assert.equal(effectiveManner(app, users[3]!.id), 3);
    const state = snapshotData(app.db);
    correctRuling(app, id, users[3]!.id, { note: '재시도' });
    assert.deepEqual(snapshotData(app.db), state);
    assert.equal(verifyLedger(app).ok, true);
  }));

test('member cancellation cutoff, minimum size, room removal and venue replacement then exhausted cancellation', () =>
  withGroup(['A', 'B', 'C', 'D'], async (app, { meetingId: id, users }) => {
    cancelParticipation(app, id, users[0]!.id);
    assert.equal(meetingRow(app, id).status, 'cancelled');
    assert.throws(() => getRoom(app, users[0]!.id, id));
    assert.ok(users.every((u) => getBalances(app, u.id).available === 20));
    const group = await formLegacyGroup(app);
    app.clock.set(new Date(Date.parse(meetingRow(app, group.meetingId).starts_at) - 23 * 3_600_000));
    assert.throws(() => cancelParticipation(app, group.meetingId, group.users[0]!.id));
    const prior = meetingRow(app, group.meetingId).venue_id;
    let result = cancelMeeting(app, group.meetingId, { reason: '장소 이용 불가' });
    assert.equal(result.status, 'venue_changed');
    assert.notEqual(meetingRow(app, group.meetingId).venue_id, prior);
    for (let n = 0; result.status === 'venue_changed'; n++) {
      assert.ok(n < 100);
      result = cancelMeeting(app, group.meetingId, { reason: '장소 이용 불가' });
    }
    assert.equal(result.status, 'cancelled');
    assert.ok(group.users.every((u) => getBalances(app, u.id).available === 20));
    assert.equal(count(app, 'SELECT COUNT(*) AS n FROM penalties'), 0);
    assert.equal(verifyLedger(app).ok, true);
  }));
