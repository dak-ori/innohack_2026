// The operator buttons of the demo panel, pressed over HTTP in the order the guide's 정상 참석,
// 노쇼 and 판정 정정 sections describe, on a meeting recorded before the pivot. Such a meeting keeps
// the terms it was confirmed under: a 6-token escrow, the whole forfeit shared among attendees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MeetingAttendance } from '../src/shared/attendance.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { reputation } from '../src/server/services/reputation.ts';
import { startTestServer } from './helpers.ts';
import { installLegacyPlaces, legacyMeeting, legacyUser } from './retire-fixtures.ts';

const USERS = ['g1', 'g2', 'g3', 'g4'] as const;
const LAST = 'g4';

for (const flow of ['offline-normal', 'no-show', 'verification-reversal'] as const)
  test(`guide HTTP buttons in order on a legacy meeting: ${flow}`, async () => {
    const server = await startTestServer();
    try {
      const { app } = server;
      installLegacyPlaces(app);
      for (const id of USERS) legacyUser(app, id, { tokens: 20 });
      const { meetingId: id } = legacyMeeting(app, {
        category: 'futsal',
        startsAt: '2026-12-01T10:00:00.000Z',
        minutes: 120,
        venueId: 'lv-futsal-haeundae',
        members: USERS.map((userId, i) => ({ userId, travelMinutes: 15, team: i % 2 === 0 ? 1 : 2 })),
      });
      await app.jobs.idle();
      for (const userId of USERS) assert.deepEqual(getBalances(app, userId), { available: 14, escrow: 6 });

      const client = server.client();
      await client.switchUser('g1');
      const base = `/api/demo/meetings/${id}`;
      const post = async (path: string, body: unknown) =>
        assert.equal((await client.post(base + path, body)).status, 200);
      await post('/clock', { target: 'open' });
      if (flow === 'offline-normal') {
        for (const userId of USERS) await post('/verify', { userId });
        for (const userId of USERS) assert.deepEqual(getBalances(app, userId), { available: 20, escrow: 0 });
        await post('/clock', { target: 'end' });
        assert.equal((await client.get<{ available: boolean }>(`/api/meetings/${id}/ratings`)).body.available, true);
      } else {
        if (flow === 'verification-reversal') {
          await post('/clock', { target: 'start' });
          await client.switchUser(LAST);
          const view = await client.get<MeetingAttendance>(`/api/meetings/${id}/attendance`);
          assert.equal(
            (
              await client.post(`/api/meetings/${id}/users/${LAST}/checkin`, {
                factor: 'location',
                source: 'demo',
                lat: view.body.venue!.lat,
                lng: view.body.venue!.lng,
              })
            ).status,
            200,
          );
        }
        await post('/no-show', { userIds: [LAST] });
        assert.deepEqual(getBalances(app, LAST), { available: 14, escrow: 6 });
        await post('/clock', { target: 'confirmation' });
        assert.deepEqual(
          USERS.map((u) => getBalances(app, u).available),
          [22, 22, 22, 14],
        );
        assert.equal(reputation(app, LAST).manner, 2.5);
        if (flow === 'verification-reversal') {
          await post(`/corrections/${LAST}`, { note: '현장 코드 인증 장애 확인' });
          for (const userId of USERS) assert.deepEqual(getBalances(app, userId), { available: 20, escrow: 0 });
          assert.equal(reputation(app, LAST).manner, 3);
        }
      }
      assert.equal(verifyLedger(app).ok, true);
    } finally {
      await server.close();
    }
  });
