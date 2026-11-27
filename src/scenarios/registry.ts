// Registered scenarios, in run order for `all`. Add new scenarios here.
import { chatAccess } from './chat-access.ts';
import { offlineNormal, onlineNormal } from './attendance.ts';
import { settlementScenarios } from './settlement.ts';
import { aiIntegration } from './ai-integration.ts';
import { ratingFeedback } from './rating-feedback.ts';
import { categoryTour } from './category-tour.ts';
import { liveData } from './live-data.ts';
import { escrowFailure } from './escrow-failure.ts';
import type { Scenario } from './harness.ts';
import { insufficientPeople } from './insufficient-people.ts';
import { matchBasic } from './match-basic.ts';
import { smoke } from './smoke.ts';
import { tokenLedger } from './token-ledger.ts';

export const scenarios: readonly Scenario[] = [
  smoke,
  tokenLedger,
  matchBasic,
  insufficientPeople,
  escrowFailure,
  chatAccess,
  offlineNormal,
  onlineNormal,
  ...settlementScenarios,
  aiIntegration,
  ratingFeedback,
  categoryTour,
  liveData,
];
