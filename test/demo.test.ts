import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { ApiErrorBody, ClockState, PublicProfile, SessionResponse } from '../src/shared/api.ts';
import { parseDemoMode, readConfig } from '../src/server/config.ts';
import { startTestServer } from './helpers.ts';

const DEMO_ENDPOINTS: [method: 'GET' | 'POST', path: string, body?: unknown][] = [
  ['GET', '/api/demo/users'],
  ['POST', '/api/demo/switch-user', { userId: 'u01' }],
  ['POST', '/api/demo/operator-session', { enabled: true }],
  ['POST', '/api/demo/reset'],
  ['GET', '/api/demo/clock'],
  ['POST', '/api/demo/clock/advance', { minutes: 60 }],
  ['POST', '/api/demo/clock/set', { at: '2026-12-01T00:00:00Z' }],
];

test('DEMO_MODE defaults to on and accepts only on/off values', () => {
  assert.equal(readConfig({}, []).demoMode, true);
  assert.equal(parseDemoMode(''), true);
  assert.equal(parseDemoMode('off'), false);
  assert.equal(parseDemoMode('false'), false);
  assert.equal(parseDemoMode('ON'), true);
  assert.throws(() => parseDemoMode('maybe'));
});

test('config: HOST defaults to localhost, --lan binds all interfaces, PORT is validated', () => {
  assert.deepEqual(readConfig({}, []), { port: 3000, host: 'localhost', demoMode: true, dev: false, lan: false, https: false });
  assert.equal(readConfig({ HOST: '127.0.0.1', PORT: '8080' }, []).host, '127.0.0.1');
  assert.equal(readConfig({ HOST: '127.0.0.1' }, ['--lan']).host, '0.0.0.0');
  assert.throws(() => readConfig({ PORT: 'abc' }, []));
});

test('every control-panel endpoint is refused with 403 when DEMO_MODE is off', async () => {
  const server = await startTestServer({ demoMode: false });
  after(() => server.close());
  const client = server.client();
  await client.login('u01');
  for (const [method, path, body] of DEMO_ENDPOINTS) {
    const res = await client.request<ApiErrorBody>(method, path, body);
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.equal(res.body.error.code, 'demo_mode_off');
  }
  assert.equal(server.app.clock.offsetMs(), 0, 'nothing changed');
  const health = await client.get<{ demoMode: boolean }>('/api/health');
  assert.equal(health.body.demoMode, false);
});

test('control-panel endpoints work without login when DEMO_MODE is on; 운영자 mode needs a session', async () => {
  const server = await startTestServer();
  after(() => server.close());
  const client = server.client();
  assert.equal((await client.post('/api/demo/operator-session', { enabled: true })).status, 401, 'nobody is logged in yet');
  // The list is in order: 사용자 전환 logs the client in before 운영자 mode is switched on.
  for (const [method, path, body] of DEMO_ENDPOINTS) {
    const res = await client.request(method, path, body);
    assert.equal(res.status, 200, `${method} ${path}`);
  }
});

test('사용자 전환 logs in as any seeded user and replaces the current session', async () => {
  const server = await startTestServer();
  after(() => server.close());
  const client = server.client();
  const users = await client.get<{ users: PublicProfile[] }>('/api/demo/users');
  assert.ok(users.body.users.length >= 60);

  await client.login('u01');
  const switched = await client.post<SessionResponse>('/api/demo/switch-user', { userId: 'u42' });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.user.id, 'u42');
  assert.equal(switched.body.operator, false, 'a switched session never starts in 운영자 mode');
  assert.equal((await client.get<SessionResponse>('/api/me')).body.user.id, 'u42');
  assert.equal((server.app.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n, 1);

  assert.equal((await client.post('/api/demo/switch-user', { userId: 'nobody' })).status, 404);
  assert.equal((await client.post('/api/demo/switch-user', {})).status, 400);
});

test('초기화 restores the seed and real time and keeps the presenter logged in', async () => {
  const server = await startTestServer();
  after(() => server.close());
  const client = server.client();
  await client.login('u01');
  const changed = await client.put('/api/users/u01/profile', {
    nickname: '변경됨', birthYear: 1997, gender: 'female', region: 'busan', district: 'busan-jung', departure: 'busan-jung',
    interests: [], work: { workType: 'day', dayWork: null, shifts: [] },
  });
  assert.equal(changed.status, 200);
  await client.post('/api/demo/clock/advance', { minutes: 600 });

  const reset = await client.post<ClockState>('/api/demo/reset');
  assert.equal(reset.status, 200);
  assert.equal(reset.body.offsetMs, 0);
  const me = await client.get<SessionResponse>('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.nickname, '바다타는지수');
});
