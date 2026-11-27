import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActivePreset } from '../src/shared/presets.ts';
import type { MeetingAttendance } from '../src/shared/attendance.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { reputation } from '../src/server/services/reputation.ts';
import { startTestServer } from './helpers.ts';

for (const preset of ['offline-normal', 'no-show', 'verification-reversal'] as const)
  test(`guide HTTP buttons in order: ${preset}`, async () => {
    const server = await startTestServer();
    try {
      const client = server.client();
      const loaded = await client.post<{ preset: ActivePreset }>('/api/demo/presets', { id: preset });
      assert.equal(loaded.status, 200);
      const id = loaded.body.preset.meetingId!;
      assert.ok(id);
      const base = `/api/demo/meetings/${id}`;
      const post = async (path: string, body: unknown) =>
        assert.equal((await client.post(base + path, body)).status, 200);
      if (preset === 'offline-normal') {
        for (const userId of loaded.body.preset.userIds) await post('/verify', { userId });
        for (const userId of loaded.body.preset.userIds)
          assert.deepEqual(getBalances(server.app, userId), { available: 20, escrow: 0 });
        await post('/clock', { target: 'end' });
        assert.equal((await client.get<{ available: boolean }>(`/api/meetings/${id}/ratings`)).body.available, true);
      } else {
        if (preset === 'verification-reversal') {
          await post('/clock', { target: 'start' });
          await client.switchUser('u04');
          const view = await client.get<MeetingAttendance>(`/api/meetings/${id}/attendance`);
          assert.equal(
            (
              await client.post(`/api/meetings/${id}/users/u04/checkin`, {
                factor: 'location',
                source: 'demo',
                lat: view.body.venue!.lat,
                lng: view.body.venue!.lng,
              })
            ).status,
            200,
          );
        }
        await post('/no-show', { userIds: ['u04'] });
        assert.deepEqual(getBalances(server.app, 'u04'), { available: 14, escrow: 6 });
        await post('/clock', { target: 'confirmation' });
        assert.deepEqual(
          loaded.body.preset.userIds.map((u) => getBalances(server.app, u).available),
          [22, 22, 22, 14],
        );
        assert.equal(reputation(server.app, 'u04').manner, 2.5);
        if (preset === 'verification-reversal') {
          await post('/corrections/u04', { note: '현장 코드 인증 장애 확인' });
          for (const userId of loaded.body.preset.userIds)
            assert.deepEqual(getBalances(server.app, userId), { available: 20, escrow: 0 });
          assert.equal(reputation(server.app, 'u04').manner, 3);
        }
      }
      assert.equal(verifyLedger(server.app).ok, true);
    } finally {
      await server.close();
    }
  });
