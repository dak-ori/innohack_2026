import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIsolatedContext } from '../src/server/context.ts';
import { PRESETS } from '../src/shared/presets.ts';
import { loadPreset, activePreset } from '../src/server/services/presets.ts';
import { listRequests } from '../src/server/services/match-requests.ts';
import { getAttendance } from '../src/server/services/attendance.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { nextAction, type NextState } from '../src/shared/next-action.ts';
import { startTestServer } from './helpers.ts';
import { createWeatherBriefingSource } from '../src/server/integrations/weather/briefing.ts';
import { createAiProvider } from '../src/server/integrations/ai/provider.ts';

for (const preset of PRESETS)
  test(`preset ${preset.id} has the documented starting state and can reload`, async () => {
    const app = createIsolatedContext();
    try {
      for (let n = 0; n < 2; n++) {
        const loaded = await loadPreset(app, { id: preset.id });
        assert.equal(loaded.presenterId, 'u01');
        assert.ok(loaded.steps.length > 0);
        assert.deepEqual(activePreset(app), loaded);
        if (preset.id === 'insufficient-people') {
          assert.equal(loaded.meetingId, null);
          assert.equal(listRequests(app, 'u01').requests[0]!.waiting?.reason, 'not_enough_people');
          assert.deepEqual(getBalances(app, 'u01'), { available: 20, escrow: 0 });
        } else if (preset.id === 'escrow-failure') {
          assert.equal(loaded.meetingId, null);
          assert.equal(listRequests(app, 'u04').requests.find((r) => r.category === 'futsal')!.status, 'needs_charge');
          assert.deepEqual(getBalances(app, 'u01'), { available: 20, escrow: 0 });
        } else {
          assert.ok(loaded.meetingId);
          const view = getAttendance(app, loaded.meetingId, 'u01');
          assert.equal(view.status, 'confirmed');
          assert.equal(view.members.length, 4);
          assert.equal(view.own.status, 'pending');
          assert.deepEqual(getBalances(app, 'u01'), { available: 14, escrow: 6 });
          assert.ok(Date.parse(view.now) >= Date.parse(view.opensAt));
        }
        assert.equal(verifyLedger(app).ok, true);
      }
    } finally {
      await app.jobs.idle();
      app.db.close();
    }
  });
test('next action maps every required state to one primary destination', () => {
  const base: NextState = { balance: 20, escrow: 6, request: 'none' };
  assert.equal(nextAction({ ...base, balance: 0 }).href, '/wallet');
  assert.equal(nextAction(base).label, '매칭 조건 입력하기');
  assert.equal(nextAction({ ...base, request: 'waiting' }).label, '대기 이유 확인하기');
  const matched: NextState = { ...base, request: 'matched', meetingId: 'm1', attendance: 'pending' };
  assert.equal(nextAction(matched).href, '/chat/m1');
  assert.equal(nextAction({ ...matched, windowOpen: true }).href, '/meetings/m1');
  assert.match(nextAction({ ...matched, attendance: 'unverified' }).label, /이의/);
  assert.match(nextAction({ ...matched, canRate: true }).label, /평가/);
});
test('preset HTTP switches to featured presenter and demo-off rejects loading', async () => {
  const server = await startTestServer();
  try {
    const client = server.client();
    assert.equal((await client.post('/api/demo/presets', { id: 'offline-normal' })).status, 200);
    const me = await client.get<{ user: { id: string } }>('/api/me');
    assert.equal(me.body.user.id, 'u01');
    server.app.demoMode = false;
    assert.equal((await client.post('/api/demo/presets', { id: 'offline-normal' })).status, 403);
  } finally {
    await server.close();
  }
});

test('preset HTTP responds while weather and AI background work are still gated', async () => {
  const server = await startTestServer();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = false;
  server.app.weather = createWeatherBriefingSource({
    now:()=>server.app.clock.now().getTime(),
    sample: () => ({ temperatureC: 20, precipitationChancePercent: 0, windSpeedMs: 1 }),
    client: async () => {
      entered = true;
      await gate;
      return { temperatureC: 20, precipitationChancePercent: 0, windSpeedMs: 1 };
    },
  });
  server.app.ai = createAiProvider({
    config: { apiKey: 'test-only', model: 'gpt-6-luna' },
    client: async () => {
      await gate;
      return { icebreaker: '인사', venue: '장소', weather: '기상', summary: '요약' };
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      server.client().post('/api/demo/presets', { id: 'offline-normal' }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('preset waited for external work')), 2000);
      }),
    ]);
    assert.equal(result.status, 200);
    assert.equal(entered, true);
    assert.ok(server.app.jobs.size > 0);
  } finally {
    if (timer) clearTimeout(timer);
    release();
    await server.close();
  }
});
