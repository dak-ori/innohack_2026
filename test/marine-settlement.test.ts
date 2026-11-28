import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createIsolatedContext } from '../src/server/context.ts';
import { collectMarineData } from '../src/server/services/marine-data.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { checkinCode, codeCheckin } from '../src/server/services/qr-attendance.ts';
import { processMeetingClock } from '../src/server/services/meeting-clock.ts';
import { matchingRestriction } from '../src/server/services/eligibility.ts';
import { noShowSettlementView } from '../src/server/services/noshow-settlement.ts';
import { confirmedMarineMeeting } from './marine-fixtures.ts';

test('one no-show settles to 102/102/90, unallocated 6, escrow 0 exactly once', async () => {
  const app = createIsolatedContext();
  try {
    await collectMarineData(app);
    const m = confirmedMarineMeeting(app, { nicknames: ['settle-a', 'settle-b', 'settle-c'], startsAt: new Date('2026-11-28T01:00:00Z') });
    app.clock.set(m.startsAt);
    const code = checkinCode(app, m.meetingId).code;
    for (const id of m.userIds.slice(0, 2)) codeCheckin(app, m.meetingId, id, { code });
    app.clock.set(new Date(m.startsAt.getTime() + 15 * 60_000)); processMeetingClock(app);
    assert.equal(getBalances(app, m.userIds[2]!).escrow, 10);
    app.clock.advance(1);
    for (let i = 0; i < 2; i++) {
      processMeetingClock(app);
      assert.deepEqual(m.userIds.map((id) => getBalances(app, id)), [{ available: 102, escrow: 0 }, { available: 102, escrow: 0 }, { available: 90, escrow: 0 }]);
      assert.equal(noShowSettlementView(app, m.meetingId, m.userIds[0]!).unallocated, 6);
    }
    assert.ok(matchingRestriction(app, m.userIds[2]!));
    assert.equal(verifyLedger(app).ok, true);
  } finally { await app.jobs.idle(); app.db.close(); }
});
