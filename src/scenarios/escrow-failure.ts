import { registerRequest } from '../server/services/match-requests.ts';
import { meetingStatus } from '../server/services/matching.ts';
import { check, type Scenario } from './harness.ts';
import { balancesOf, dayKey, factLedger, fixtureUser, form, requestOf } from './match-fixtures.ts';

export const escrowFailure: Scenario = {
  id: 'escrow-failure',
  title: '예치 실패: 잔액이 부족한 멤버가 있으면 그룹 전체가 확정되지 않고 아무도 차감되지 않음',
  async run(run) {
    const { app, fact } = run;
    const size = { windows: [{ date: dayKey(app, 3), start: '19:00', end: '22:00' }], sizeMin: 4, sizeMax: 4 };
    const efg = ['E', 'F', 'G'].map((label) => fixtureUser(app, label, { tokens: 20 }));
    const abc = ['A', 'B', 'C'].map((label) => fixtureUser(app, label, { tokens: 20, gender: 'male' }));
    const d = fixtureUser(app, 'D', { tokens: 6 });
    for (const u of efg) registerRequest(app, u.id, form(app, u, 'boardgame', size));
    for (const u of abc) registerRequest(app, u.id, form(app, u, 'futsal', size));
    // D can afford one escrow and joins both queues; the boardgame group (registered first) confirms first.
    registerRequest(app, d.id, form(app, d, 'boardgame', size));
    registerRequest(app, d.id, form(app, d, 'futsal', size));
    await app.jobs.idle();

    const boardgame = requestOf(app, d, 'boardgame');
    const dFutsal = requestOf(app, d, 'futsal');
    const failedMeeting = dFutsal.escrowFailure?.meetingId;
    check(boardgame.meeting !== null, 'the boardgame group did not form');
    check(failedMeeting !== undefined, 'no futsal group was attempted');
    const second = meetingStatus(app, failedMeeting);
    const balances = balancesOf(app, abc);
    const abcRequests = abc.map((u) => requestOf(app, u, 'futsal'));
    fact('first_group', boardgame.meeting.status);
    fact('second_group', second);
    fact('balances_abc', balances.map((b) => b.available).join(','));
    fact('escrow_abc', balances.map((b) => b.escrow).join(','));
    fact('d_request', dFutsal.status);
    fact('abc_requests', abcRequests.map((r) => r.status).join(','));

    check(boardgame.meeting.status === 'confirmed', 'the first group is not confirmed');
    check(second === 'escrow_failed', `expected escrow_failed, got ${second}`);
    check(balances.every((b) => b.available === 20 && b.escrow === 0), 'A, B or C was debited');
    check(dFutsal.status === 'needs_charge', `expected needs_charge for D, got ${dFutsal.status}`);
    check(dFutsal.escrowFailure?.mine === true, 'D is not named as the short member');
    check(abcRequests.every((r) => r.status === 'waiting'), 'A, B and C did not return to waiting');
    check(
      abcRequests.every((r, i) => i === 0 || r.id > (abcRequests[i - 1]?.id ?? Infinity)),
      'A, B and C lost their registration order',
    );
    factLedger(run);
  },
};
