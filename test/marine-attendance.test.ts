import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectMarineData } from '../src/server/services/marine-data.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { checkinCode } from '../src/server/services/qr-attendance.ts';
import { startTestServer } from './helpers.ts';
import { confirmedMarineMeeting } from './marine-fixtures.ts';

test('two code checkins return 100/0 once; legacy tools cannot mutate current meetings', async () => {
  const server = await startTestServer(); const { app } = server;
  try {
    await collectMarineData(app);
    const m = confirmedMarineMeeting(app, { nicknames: ['attend-a', 'attend-b', 'attend-c'], startsAt: new Date('2026-11-28T01:00:00Z') });
    app.clock.set(m.startsAt);
    const code = checkinCode(app, m.meetingId).code;
    for (const id of m.userIds.slice(0, 2)) {
      const client = server.client(); await client.switchUser(id);
      assert.equal((await client.post(`/api/meetings/${m.meetingId}/checkin`, { code: 'wrong' })).status, 400);
      for (let i = 0; i < 2; i++) assert.equal((await client.post(`/api/meetings/${m.meetingId}/checkin`, { code })).status, 200);
      assert.equal((await client.get(`/api/demo/meetings/${m.meetingId}/attendance`)).status, 409);
      for (const path of [`/api/meetings/${m.meetingId}/cancel`, `/api/demo/meetings/${m.meetingId}/cancel`,
        `/api/demo/meetings/${m.meetingId}/no-show`, `/api/demo/meetings/${m.meetingId}/corrections/${id}`]) {
        assert.equal((await client.post(path, {})).status, 409);
      }
    }
    assert.deepEqual(m.userIds.map((id) => getBalances(app, id)), [{ available: 100, escrow: 0 }, { available: 100, escrow: 0 }, { available: 90, escrow: 10 }]);
    assert.equal(verifyLedger(app).ok, true);
  } finally { await server.close(); }
});
