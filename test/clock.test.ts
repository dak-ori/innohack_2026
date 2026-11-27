import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { ClockState, HealthResponse } from '../src/shared/api.ts';
import { FIXED_DEMO_EPOCH, createAppContext, createIsolatedContext } from '../src/server/context.ts';
import { startTestServer } from './helpers.ts';

const HOUR = 3_600_000;

test('clock advances, sets and resets relative to real time', () => {
  let real = FIXED_DEMO_EPOCH;
  const app = createIsolatedContext({ realNow: () => real });
  assert.equal(app.clock.now().getTime(), FIXED_DEMO_EPOCH);

  app.clock.advance(2 * HOUR);
  assert.equal(app.clock.now().getTime(), FIXED_DEMO_EPOCH + 2 * HOUR);
  real += 1000; // real time keeps moving under the offset
  assert.equal(app.clock.now().getTime(), FIXED_DEMO_EPOCH + 2 * HOUR + 1000);

  const target = Date.parse('2026-12-24T10:00:00.000Z');
  app.clock.set(new Date(target));
  assert.equal(app.clock.now().getTime(), target);

  app.clock.reset();
  assert.equal(app.clock.offsetMs(), 0);
  assert.equal(app.clock.now().getTime(), real);
  app.db.close();
});

test('clock offset persists across a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'match-demo-clock-'));
  try {
    const dbPath = join(dir, 'app.db');
    const first = createAppContext({ dbPath, realNow: () => FIXED_DEMO_EPOCH, demoMode: true });
    first.clock.advance(3 * HOUR);
    first.db.close();

    const second = createAppContext({ dbPath, realNow: () => FIXED_DEMO_EPOCH, demoMode: true });
    assert.equal(second.clock.offsetMs(), 3 * HOUR);
    assert.equal(second.clock.now().getTime(), FIXED_DEMO_EPOCH + 3 * HOUR);
    second.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('advancing the clock through the control-panel API changes the time the API reports', async () => {
  const server = await startTestServer();
  after(() => server.close());
  const client = server.client();

  const before = await client.get<HealthResponse>('/api/health');
  const advanced = await client.post<ClockState>('/api/demo/clock/advance', { minutes: 90 });
  assert.equal(advanced.status, 200);
  const later = await client.get<HealthResponse>('/api/health');
  assert.equal(Date.parse(later.body.now) - Date.parse(before.body.now), 90 * 60_000);

  // kept across requests
  const again = await client.get<ClockState>('/api/demo/clock');
  assert.equal(again.body.offsetMs, 90 * 60_000);

  const set = await client.post<ClockState>('/api/demo/clock/set', { at: '2026-12-01T09:30:00+09:00' });
  assert.equal(set.body.now, '2026-12-01T00:30:00.000Z');
  assert.equal((await client.get<HealthResponse>('/api/health')).body.now, '2026-12-01T00:30:00.000Z');
});

test('clock API rejects invalid amounts with Korean messages', async () => {
  const server = await startTestServer();
  after(() => server.close());
  const client = server.client();
  for (const minutes of [0, -5, 1.5, 'abc', 60 * 24 * 31]) {
    const res = await client.post<{ error: { fields: Record<string, string> } }>('/api/demo/clock/advance', { minutes });
    assert.equal(res.status, 400, `minutes=${String(minutes)}`);
    assert.match(res.body.error.fields.minutes ?? '', /분/);
  }
  const bad = await client.post<{ error: { fields: Record<string, string> } }>('/api/demo/clock/set', { at: 'not a date' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error.fields.at ?? '', /날짜/);
});
