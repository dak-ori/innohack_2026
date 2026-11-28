import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ParseResponse } from '../src/shared/matching.ts';
import type { ProposalsResponse } from '../src/shared/consent.ts';
import { createAiProvider } from '../src/server/integrations/ai/provider.ts';
import { collectMarineData } from '../src/server/services/marine-data.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { startTestServer } from './helpers.ts';

test('natural language, explicit confirmation and unanimous consent hold 10 tokens per member', async () => {
  const server = await startTestServer();
  const { app } = server;
  try {
    await collectMarineData(app);
    app.ai = createAiProvider({ config: { apiKey: 'fake-test-key' }, parseClient: async () => ({
      category: 'surfing', periodFrom: '2026-11-28', periodTo: '2026-11-28', timeStart: '10:00', timeEnd: '12:00',
      skill: 2, sizeMin: 3, sizeMax: 3, departure: 'busan-haeundae', maxTravelMinutes: 90,
      fishingTrait: null, preferredPlaceId: 'pt-surfing-songjeong', gameId: null, zone: null,
    }) });
    const ids = ['u01', 'u06', 'u07'];
    const clients = ids.map(() => server.client());
    for (const [i, client] of clients.entries()) {
      const id = ids[i]!;
      await client.login(id);
      const parsed = await client.post<ParseResponse>('/api/match/parse', { text: '오늘 오전 10시 송정에서 초보 3명이 서핑하고 싶어요' });
      assert.equal(parsed.status, 200);
      assert.equal(parsed.body.status, 'parsed');
      if (parsed.body.status !== 'parsed') throw new Error('parse unavailable');
      const conditions = parsed.body.draft;
      assert.equal((await client.post(`/api/users/${id}/match-requests`, { conditions, source: 'ai', confirmed: false })).status, 400);
      assert.equal((await client.post(`/api/users/${id}/match-requests`, { conditions, source: 'ai', confirmed: true })).status, 200);
    }
    await app.jobs.idle();
    for (const [i, client] of clients.entries()) {
      const proposals = await client.get<ProposalsResponse>(`/api/users/${ids[i]}/proposals`);
      const proposal = proposals.body.proposals[0]?.proposal;
      assert.ok(proposal);
      assert.equal((await client.post(`/api/users/${ids[i]}/proposals/${proposal.id}/answer`, { answer: 'accept' })).status, 200);
    }
    await app.jobs.idle();
    assert.deepEqual(ids.map((id) => getBalances(app, id)), ids.map(() => ({ available: 90, escrow: 10 })));
    assert.equal(verifyLedger(app).ok, true);
  } finally { await server.close(); }
});
