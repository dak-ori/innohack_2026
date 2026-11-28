// Scenario contract: each scenario runs on a fresh isolated context through the services,
// records FACT lines and fails on the first `check` that does not hold.
import type { AppContext } from '../server/context.ts';
import { verifyLedger } from '../server/services/ledger.ts';

export interface ScenarioRun {
  app: AppContext;
  /** Records `FACT <key>=<value>`; printed in order. */
  fact(key: string, value: string | number | boolean): void;
}

export interface Scenario {
  id: string;
  title: string;
  run(s: ScenarioRun): void | Promise<void>;
}

export class ScenarioFailure extends Error {
  override name = 'ScenarioFailure';
}

/** Fails the scenario with `reason` unless `condition` holds. */
export function check(condition: boolean, reason: string): asserts condition {
  if (!condition) throw new ScenarioFailure(reason);
}

/** Ends a scenario with the ledger check. */
export function factLedger({ app, fact }: ScenarioRun): void {
  const verification = verifyLedger(app);
  fact('ledger_consistent', verification.ok);
  check(verification.ok, `ledger inconsistent: ${verification.discrepancy}`);
}
