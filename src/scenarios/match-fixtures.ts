// Fixture helpers for the matching scenarios: users A, B, C, … with predictable balances and
// condition forms built from the form defaults. Everything goes through the services.
import type { MatchRegistrationInput, MatchRequestView } from '../shared/api.ts';
import { districtOf, type CategoryId, type DistrictId, type Gender } from '../shared/domain.ts';
import { addDays, seoulDateKey } from '../shared/time.ts';
import type { AppContext } from '../server/context.ts';
import { getBalances, topup, verifyLedger } from '../server/services/ledger.ts';
import { listRequests, matchDefaults } from '../server/services/match-requests.ts';
import { meetingHardViolations } from '../server/services/matching.ts';
import { createUser } from '../server/services/users.ts';
import { check, type ScenarioRun } from './harness.ts';

export interface FixtureUser {
  id: string;
  label: string;
}

/** Creates fixture user `label` in 부산 해운대구 (or `district`) holding `tokens`. */
export function fixtureUser(
  app: AppContext,
  label: string,
  options: { tokens: number; birthYear?: number; gender?: Gender; district?: DistrictId },
): FixtureUser {
  const district = options.district ?? 'busan-haeundae';
  const user = createUser(app, {
    nickname: `매칭${label}`,
    birthYear: options.birthYear ?? 1995,
    gender: options.gender ?? 'female',
    region: districtOf(district).region,
    district,
  });
  topup(app, { userId: user.id, amount: options.tokens, idempotencyKey: `fixture:${user.id}:topup` });
  return { id: user.id, label };
}

/** The Seoul date `days` after the demo clock's today. */
export const dayKey = (app: AppContext, days: number): string => addDays(seoulDateKey(app.clock.now()), days);

/** The form defaults for `category` with overrides, consent ticked. */
export function form(
  app: AppContext,
  user: FixtureUser,
  category: CategoryId,
  overrides: Partial<MatchRegistrationInput> = {},
): MatchRegistrationInput {
  return { ...matchDefaults(app, user.id)[category], ...overrides, consent: true };
}

/** The user's newest request of `category`. */
export function requestOf(app: AppContext, user: FixtureUser, category: CategoryId): MatchRequestView {
  const request = listRequests(app, user.id).requests.find((r) => r.category === category);
  check(request !== undefined, `${user.label} has no ${category} request`);
  return request;
}

export const balancesOf = (app: AppContext, users: readonly FixtureUser[]) => users.map((u) => getBalances(app, u.id));

/** Hard-condition violations over every group the requests belong to. */
export function hardViolationCount(app: AppContext, requests: readonly MatchRequestView[]): number {
  const meetings = new Set(requests.flatMap((r) => (r.meeting ? [r.meeting.id] : [])));
  return [...meetings].reduce((sum, id) => sum + meetingHardViolations(app, id).length, 0);
}

/** Ends a scenario with the ledger check. */
export function factLedger({ app, fact }: ScenarioRun): void {
  const verification = verifyLedger(app);
  fact('ledger_consistent', verification.ok);
  check(verification.ok, `ledger inconsistent: ${verification.discrepancy}`);
}
