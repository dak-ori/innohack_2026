// Registered scenarios, in run order for `all`. Add new scenarios here.
import type { Scenario } from './harness.ts';
import { smoke } from './smoke.ts';
import { tokenLedger } from './token-ledger.ts';

export const scenarios: readonly Scenario[] = [smoke, tokenLedger];
