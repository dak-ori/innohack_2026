import { registerRequest } from '../server/services/match-requests.ts';
import { check, type Scenario } from './harness.ts';
import { balancesOf, dayKey, factLedger, fixtureUser, form, hardViolationCount, requestOf } from './match-fixtures.ts';

export const matchBasic: Scenario = {
  id: 'match-basic',
  title: '기본 매칭: 풋살 4명이 한 그룹으로 확정되고 6토큰씩 예치',
  async run(run) {
    const { app, fact } = run;
    const windows = [{ date: dayKey(app, 3), start: '19:00', end: '22:00' }];
    const skills = [2, 2, 3, 3] as const;
    const users = ['A', 'B', 'C', 'D'].map((label, i) =>
      fixtureUser(app, label, { tokens: 20, birthYear: 1993 + i, gender: i % 2 === 0 ? 'female' : 'male' }),
    );
    users.forEach((u, i) => registerRequest(app, u.id, form(app, u, 'futsal', { windows, sizeMin: 4, sizeMax: 4, skill: skills[i] })));
    await app.jobs.idle();

    const requests = users.map((u) => requestOf(app, u, 'futsal'));
    const meeting = requests[0]?.meeting;
    check(meeting !== null && meeting !== undefined, 'A was not matched');
    check(requests.every((r) => r.meeting?.id === meeting.id), 'A, B, C and D are not in the same group');
    fact('group_status', meeting.status);
    fact('members', meeting.members.length);
    const balances = balancesOf(app, users);
    fact('balances', balances.map((b) => b.available).join(','));
    fact('escrow', balances.map((b) => b.escrow).join(','));
    fact('teams_skill_diff', meeting.reasons.teams?.diff ?? 'none');
    const violations = hardViolationCount(app, requests);
    fact('hard_violations', violations);
    const venue = meeting.venue;
    const withinRange =
      venue !== null &&
      requests.every((r) => {
        const travel = r.meeting?.members.find((m) => m.isMe)?.travelMinutes;
        const { maxTravelMinutes, maxExtraCostKrw } = r.conditions;
        return (
          typeof travel === 'number' &&
          maxTravelMinutes !== null &&
          maxExtraCostKrw !== null &&
          travel <= maxTravelMinutes &&
          venue.costKrw <= maxExtraCostKrw
        );
      });
    fact('venue_within_range', withinRange);

    check(meeting.status === 'confirmed', `expected confirmed, got ${meeting.status}`);
    check(meeting.members.length === 4, `expected 4 members, got ${meeting.members.length}`);
    check(balances.every((b) => b.available === 14 && b.escrow === 6), 'expected 14 available and 6 escrowed for everyone');
    check(meeting.reasons.teams?.diff === 0, 'expected balanced teams (skill difference 0)');
    check(violations === 0, `${violations} hard-condition violations`);
    check(withinRange, 'the venue is outside a member travel range or cost cap');
    factLedger(run);
  },
};
