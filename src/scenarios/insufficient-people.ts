import { registerRequest } from '../server/services/match-requests.ts';
import { check, type Scenario } from './harness.ts';
import { balancesOf, dayKey, factLedger, fixtureUser, form, hardViolationCount, requestOf } from './match-fixtures.ts';

export const insufficientPeople: Scenario = {
  id: 'insufficient-people',
  title: '인원 부족: 시간이 다르거나 필수 조건이 맞지 않아 아무도 매칭되지 않고 이유와 제안을 보여 줌',
  async run(run) {
    const { app, fact } = run;
    const shared = [{ date: dayKey(app, 3), start: '19:00', end: '22:00' }];
    const elsewhere = [{ date: dayKey(app, 4), start: '19:00', end: '22:00' }];
    const size = { sizeMin: 4, sizeMax: 4 };
    const a = fixtureUser(app, 'A', { tokens: 20, birthYear: 1995 });
    const b = fixtureUser(app, 'B', { tokens: 20, birthYear: 1994, gender: 'male' });
    const c = fixtureUser(app, 'C', { tokens: 20, birthYear: 1996 });
    const d = fixtureUser(app, 'D', { tokens: 20, birthYear: 1980, gender: 'male' });
    registerRequest(app, a.id, form(app, a, 'futsal', { windows: shared, ...size }));
    registerRequest(app, b.id, form(app, b, 'futsal', { windows: shared, ...size }));
    registerRequest(app, c.id, form(app, c, 'futsal', { windows: elsewhere, ...size }));
    // D accepts only people aged 40–55 (필수), which excludes A and B.
    registerRequest(app, d.id, form(app, d, 'futsal', { windows: shared, ...size, ageMin: 40, ageMax: 55, ageRequired: true }));
    await app.jobs.idle();

    const users = [a, b, c, d];
    const requests = users.map((u) => requestOf(app, u, 'futsal'));
    const forA = requests[0];
    check(forA !== undefined && forA.waiting !== null, 'A has no waiting information');
    fact('request_status', forA.status);
    fact('reason', forA.waiting.reason ?? 'none');
    fact('compatible', forA.waiting.compatible);
    fact('needed', forA.waiting.needed);
    fact('has_suggestions', forA.waiting.suggestions.length > 0);
    const escrowTotal = balancesOf(app, users).reduce((sum, bal) => sum + bal.escrow, 0);
    fact('escrow_total', escrowTotal);
    const violations = hardViolationCount(app, requests);
    fact('hard_violations', violations);

    check(requests.every((r) => r.status === 'waiting'), 'someone was matched');
    check(forA.waiting.reason === 'not_enough_people', `expected not_enough_people, got ${forA.waiting.reason}`);
    check(forA.waiting.compatible === 2 && forA.waiting.needed === 4, 'expected 2 compatible of 4 needed');
    check(forA.waiting.suggestions.length > 0, 'expected at least one suggestion');
    check(escrowTotal === 0 && violations === 0, 'nothing may be escrowed');
    factLedger(run);
  },
};
