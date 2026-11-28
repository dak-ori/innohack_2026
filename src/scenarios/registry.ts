// Registered scenarios, in run order for `all`. Add new scenarios here.
// The scenarios of the pre-pivot matching pipeline were retired with it; the demo flows of the
// marine-weather product are added by the demo integration task.
import type { Scenario } from './harness.ts';
import { liveData } from './live-data.ts';
import { smoke } from './smoke.ts';
import { tokenLedger } from './token-ledger.ts';
import { marineNoShow, marineWeather, marineBaseball } from './marine.ts';

export const scenarios: readonly Scenario[] = [smoke, tokenLedger, liveData, marineNoShow, marineWeather, marineBaseball];
