import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectMarineData } from '../src/server/services/marine-data.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { startTestServer } from './helpers.ts';
import { confirmedMarineMeeting } from './marine-fixtures.ts';

test('storm recheck returns 100/0 once and does not expose the operator', async () => {
  const server = await startTestServer();
  const { app } = server;
  try {
    await collectMarineData(app);
    const m = confirmedMarineMeeting(app, { nicknames: ['weather-a', 'weather-b', 'weather-c'], startsAt: new Date('2026-11-29T01:00:00Z') });
    const operator = server.client();
    await operator.login();
    assert.equal((await operator.post('/api/operator/weather/recheck')).status, 403);
    await operator.operatorMode();
    assert.equal((await operator.post('/api/operator/data-mode', { scenario: 'storm-week' })).status, 200);
    for (let i = 0; i < 2; i++) {
      assert.equal((await operator.post('/api/operator/weather/recheck')).status, 200);
      assert.deepEqual(m.userIds.map((id) => getBalances(app, id)), m.userIds.map(() => ({ available: 100, escrow: 0 })));
    }
    const member = server.client(); await member.switchUser(m.userIds[0]!);
    for (const path of ['weather', 'overview']) {
      const response = await member.get(`/api/meetings/${m.meetingId}/${path}`);
      assert.equal(response.status, 200);
      assert.equal(JSON.stringify(response.body).includes('operatorId'), false);
    }
    assert.equal(verifyLedger(app).ok, true);
  } finally { await server.close(); }
});
