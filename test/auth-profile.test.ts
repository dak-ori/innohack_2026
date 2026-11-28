import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ApiErrorBody, PersonasResponse, SessionResponse, UserProfile } from '../src/shared/api.ts';
import { startTestServer, type TestServer } from './helpers.ts';

let server: TestServer;
before(async () => {
  server = await startTestServer();
});
after(() => server.close());

const validProfile = {
  nickname: '새닉네임',
  birthYear: 1996,
  gender: 'female',
  region: 'gyeongnam',
  district: 'gyeongnam-geoje',
  departure: 'gyeongnam-geoje',
  interests: [{ category: 'fishing', skill: 2 }],
  work: { workType: 'day', dayWork: { weekdays: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' }, shifts: [] },
};

test('the account picker lists the 8 featured demo accounts without login', async () => {
  const res = await server.client().get<PersonasResponse>('/api/auth/personas');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.personas.map((p) => p.id), ['u01', 'u02', 'u03', 'u04', 'u05', 'u06', 'u07', 'u08']);
  assert.ok(res.body.personas.every((p) => p.featured && p.intro.length > 0 && p.interests.length > 0));
});

test('picking a demo account creates a server-side session without a provider; logout ends it', async () => {
  const client = server.client();
  assert.equal((await client.get('/api/me')).status, 401);

  const login = await client.post<SessionResponse>('/api/auth/demo-login', { userId: 'u03' });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.id, 'u03');
  assert.equal(login.body.operator, false);
  assert.deepEqual(Object.keys(login.body).sort(), ['operator', 'user'], 'no social provider in the session');
  assert.match(login.headers.get('set-cookie') ?? '', /^sid=[^;]+; Path=\/; HttpOnly; SameSite=Lax/);
  const sessions = () =>
    server.app.db.prepare("SELECT provider, operator FROM sessions WHERE user_id = 'u03'").all().map((row) => ({ ...row }));
  assert.deepEqual(sessions(), [{ provider: null, operator: 0 }]);

  const me = await client.get<SessionResponse>('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.nickname, '창원직관하나');

  const out = await client.post('/api/auth/logout');
  assert.equal(out.status, 200);
  assert.equal((await client.get('/api/me')).status, 401);
  assert.deepEqual(sessions(), []);
});

test('the login refuses a missing choice, unknown users and accounts outside the picker; the mock social login is gone', async () => {
  const client = server.client();
  const missing = await client.post<ApiErrorBody>('/api/auth/demo-login', {});
  assert.equal(missing.status, 400);
  assert.match(missing.body.error.fields?.userId ?? '', /데모 계정을 선택/);
  assert.equal((await client.post('/api/auth/demo-login', { userId: 'nobody' })).status, 404);
  const generated = await client.post<ApiErrorBody>('/api/auth/demo-login', { userId: 'u30' });
  assert.equal(generated.status, 403);
  assert.match(generated.body.error.message, /데모 계정만 선택/);
  assert.equal((await client.post('/api/auth/mock-login', { provider: 'kakao', userId: 'u01' })).status, 404);
  assert.equal((await client.get('/api/me')).status, 401);
});

test('unauthenticated profile calls get 401', async () => {
  const client = server.client();
  assert.equal((await client.get('/api/users/u01/profile')).status, 401);
  const res = await client.put<ApiErrorBody>('/api/users/u01/profile', validProfile);
  assert.equal(res.status, 401);
  assert.equal(res.body.error.message, '로그인이 필요합니다.');
});

test("a user cannot read or update another user's profile (403)", async () => {
  const client = server.client();
  await client.login('u01');
  assert.equal((await client.get('/api/users/u02/profile')).status, 403);
  const res = await client.put<ApiErrorBody>('/api/users/u02/profile', validProfile);
  assert.equal(res.status, 403);
  assert.match(res.body.error.message, /본인/);
  const other = server.app.db.prepare("SELECT nickname FROM users WHERE id = 'u02'").get() as { nickname: string };
  assert.equal(other.nickname, '교대근무민호', 'the other profile is unchanged');
});

test('a user reads and updates their own profile', async () => {
  const client = server.client();
  await client.login('u04');
  const read = await client.get<{ user: UserProfile }>('/api/users/u04/profile');
  assert.equal(read.status, 200);
  assert.equal(read.body.user.nickname, '사직직관준서');
  assert.equal(read.body.user.departure, 'busan-dongnae');
  assert.deepEqual(read.body.user.work, { workType: 'day', dayWork: null, shifts: [] });

  const res = await client.put<{ user: UserProfile }>('/api/users/u04/profile', { ...validProfile, nickname: '  준서2  ', departure: 'gyeongnam-tongyeong' });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.nickname, '준서2');
  assert.equal(res.body.user.district, 'gyeongnam-geoje');
  assert.equal(res.body.user.region, 'gyeongnam');
  assert.equal(res.body.user.departure, 'gyeongnam-tongyeong', '출발지 may differ from the home district');
  assert.deepEqual(res.body.user.interests, [{ category: 'fishing', skill: 2 }]);
  assert.deepEqual(res.body.user.work, validProfile.work);
  assert.equal((await client.get<SessionResponse>('/api/me')).body.user.nickname, '준서2');
});

test('profile validation errors are reported per field in Korean and change nothing', async () => {
  const client = server.client();
  await client.login('u05');
  const cases: [Record<string, unknown>, string][] = [
    [{ nickname: 'a' }, 'nickname'],
    [{ nickname: '열세글자가넘는아주긴닉네임입니다' }, 'nickname'],
    [{ birthYear: 1939 }, 'birthYear'],
    [{ birthYear: 2013 }, 'birthYear'], // demo year 2026 − 14 = 2012 is the youngest allowed
    [{ birthYear: '1990' }, 'birthYear'],
    [{ gender: 'x' }, 'gender'],
    [{ region: 'seoul' }, 'region'],
    [{ region: 'busan', district: 'ulsan-nam' }, 'district'],
    [{ departure: 'jeju' }, 'departure'],
    [{ interests: [{ category: 'running', skill: 2 }] }, 'interests.0'],
    [{ work: { workType: 'day', dayWork: { weekdays: [], start: '09:00', end: '18:00' }, shifts: [] } }, 'work.dayWork'],
  ];
  for (const [patch, field] of cases) {
    const res = await client.put<ApiErrorBody>('/api/users/u05/profile', { ...validProfile, ...patch });
    assert.equal(res.status, 400, JSON.stringify(patch));
    assert.equal(res.body.error.code, 'validation');
    const message = res.body.error.fields?.[field] ?? '';
    assert.match(message, /[가-힣]/, `Korean message for ${field}`);
  }
  const row = server.app.db.prepare("SELECT nickname FROM users WHERE id = 'u05'").get() as { nickname: string };
  assert.equal(row.nickname, '진주에서서연');
});

test('a body-less POST without Content-Type: application/json is refused (cross-site protection)', async () => {
  const client = server.client();
  await client.post('/api/demo/clock/advance', { minutes: 60 });
  for (const headers of [{}, { 'content-type': 'text/plain' }]) {
    const res = await fetch(`${client.base}/api/demo/reset`, { method: 'POST', headers });
    assert.equal(res.status, 415);
  }
  assert.equal(server.app.clock.offsetMs(), 3_600_000, 'reset did not run');
  await client.post('/api/demo/reset');
  assert.equal(server.app.clock.offsetMs(), 0);
});

test('write requests must be JSON', async () => {
  const client = server.client();
  await client.login('u06');
  const res = await fetch(`${client.base}/api/auth/demo-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'userId=u01',
  });
  assert.equal(res.status, 415);
});
