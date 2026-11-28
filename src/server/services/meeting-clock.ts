// The meeting clock: everything that happens to meetings because time passed. The server runs it
// every second as a coalesced job, and the demo clock controls run it after a jump.
//
// Meetings from before the pivot (policy version 1) keep their own clock in settlement.ts. Each
// step for current meetings (policy version 2) lives in its own module and is called here, in this
// order, so the order of decisions is in one place: the weather decides before a no-show can be
// confirmed, and ratings open only after settlement.
import type { AppContext } from '../context.ts';
import { settleDueMeetings } from './noshow-settlement.ts';
import { processLegacyMeetingClock } from './settlement.ts';

export function processMeetingClock(app: AppContext): void {
  processLegacyMeetingClock(app);
  settleDueMeetings(app);
}
