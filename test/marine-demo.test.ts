import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEMO_GAME_IDS } from '../src/server/baseball-games.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { startTestServer } from './helpers.ts';
import { confirmedGameMeeting } from './marine-fixtures.ts';

test('baseball rainout returns 100/0 only to the affected game, including retries', async () => {
  const server = await startTestServer(); const { app } = server;
  try {
    const m = confirmedGameMeeting(app, { nicknames: ['game-a', 'game-b', 'game-c'], gameId: DEMO_GAME_IDS.rainout, zone: 'infield' });
    const other = confirmedGameMeeting(app, { nicknames: ['other-a', 'other-b'], gameId: DEMO_GAME_IDS.sameStadiumOtherGame, zone: 'infield' });
    const operator = server.client(); await operator.login(); await operator.operatorMode();
    for (let i = 0; i < 2; i++) {
      assert.equal((await operator.post(`/api/operator/baseball/games/${DEMO_GAME_IDS.rainout}/rainout`, { source: 'synthetic demo' })).status, 200);
      assert.deepEqual(m.userIds.map((id) => getBalances(app, id)), m.userIds.map(() => ({ available: 100, escrow: 0 })));
      assert.deepEqual(other.userIds.map((id) => getBalances(app, id)), other.userIds.map(() => ({ available: 90, escrow: 10 })));
    }
    assert.equal(verifyLedger(app).ok, true);
  } finally { await server.close(); }
});
