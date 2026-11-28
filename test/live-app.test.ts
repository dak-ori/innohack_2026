import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createIsolatedContext } from '../src/server/context.ts';
import { createWeatherBriefingSource } from '../src/server/integrations/weather/briefing.ts';
import { WeatherError } from '../src/server/integrations/weather/open-meteo.ts';
import { getAttendance } from '../src/server/services/attendance.ts';
import { runBot } from '../src/server/services/chat-bot.ts';
import { integrationStatus } from '../src/server/services/integrations.ts';
import { verifyLedger } from '../src/server/services/ledger.ts';
import { cancelMeeting } from '../src/server/services/settlement.ts';
import { checkLive } from '../scripts/check-live.ts';
import { formLegacyGroup } from './legacy-fixtures.ts';

test('weather integration stores venue briefing, reuses cache and exposes fallback without touching tokens', async () => {
  const app = createIsolatedContext();
  let calls = 0,
    fail = false;
  try {
    app.weather = createWeatherBriefingSource({
      now: () => app.clock.now().getTime(),
      sample: () => ({ temperatureC: 20, precipitationChancePercent: 30, windSpeedMs: 2, waveHeightM: 0.5 }),
      client: async (request) => {
        calls++;
        assert.equal(request.marine, true);
        assert.deepEqual(Object.keys(request).sort(), ['latitude', 'longitude', 'marine', 'meetingStart']);
        const venue = app.db
          .prepare('SELECT v.lat,v.lng FROM venues v JOIN meetings m ON m.venue_id=v.id WHERE m.starts_at=?')
          .get(request.meetingStart)!;
        assert.equal(request.latitude, venue.lat);
        assert.equal(request.longitude, venue.lng);
        if (fail) throw new WeatherError('network');
        return { temperatureC: 15.5, precipitationChancePercent: 0, windSpeedMs: 3.77, waveHeightM: 0.64 };
      },
    });
    const { meetingId: id, users } = await formLegacyGroup(app, 'surfing');
    assert.equal(getAttendance(app, id, users[0]!.id).weather?.source, 'live');
    await runBot(app, id);
    assert.equal(calls, 1);
    assert.equal(getAttendance(app, id, users[0]!.id).weather?.cache, 'hit');
    app.clock.advance(30 * 60_000);
    fail = true;
    await runBot(app, id);
    const view = getAttendance(app, id, users[0]!.id);
    assert.equal(view.weather?.source, 'sample');
    assert.equal(view.weather?.values.waveHeightM, 0.5);
    assert.equal(integrationStatus(app).weather?.fallbackReason, 'network');
    assert.equal(verifyLedger(app).ok, true);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
});

test('manual live CLI with no key and sample weather reports both without network', () => {
  const env = { ...process.env, OPENAI_API_KEY: '', OPENAI_MODEL: '', WEATHER_MODE: 'sample' };
  const result = spawnSync(process.execPath, ['scripts/check-live.ts'], {
    cwd: new URL('..', import.meta.url),
    env,
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /no_key/);
  assert.match(result.stdout, /"integration":"weather","outcome":"sample"/);
});

test('live probe checks weather independently of a missing AI key and retains nonzero result', async () => {
  const reports: unknown[] = [];
  let calls = 0;
  const code = await checkLive(
    { OPENAI_API_KEY: '', WEATHER_MODE: 'live' },
    {
      emit: (r) => reports.push(r),
      weatherClient: async (request) => {
        calls++;
        assert.equal(request.marine, true);
        return { temperatureC: 20, precipitationChancePercent: 0, windSpeedMs: 2, waveHeightM: 0.5 };
      },
    },
  );
  assert.equal(code, 1);
  assert.equal(calls, 1);
  assert.match(JSON.stringify(reports), /no_key/);
  assert.match(JSON.stringify(reports), /"integration":"weather".*"outcome":"success"/);
  const failed: unknown[] = [];
  assert.equal(
    await checkLive(
      { OPENAI_API_KEY: '', WEATHER_MODE: 'live' },
      {
        emit: (r) => failed.push(r),
        weatherClient: async () => {
          throw new WeatherError('network');
        },
      },
    ),
    1,
  );
  assert.match(JSON.stringify(failed), /"integration":"weather".*"errorClass":"network"/);
});

test('late weather for a replaced venue cannot overwrite the new venue briefing', async () => {
  const app = createIsolatedContext();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  try {
    app.weather = createWeatherBriefingSource({
      now: () => app.clock.now().getTime(),
      sample: () => ({ temperatureC: 0, precipitationChancePercent: 0, windSpeedMs: 0 }),
      client: async () => {
        const call = ++calls;
        if (call === 1) await gate;
        return { temperatureC: call === 1 ? 5 : 20, precipitationChancePercent: 0, windSpeedMs: 2 };
      },
    });
    const { meetingId: id, users } = await formLegacyGroup(app, 'futsal', ['A', 'B', 'C', 'D'], { settle: false });
    for (let n = 0; calls === 0; n++) {
      assert.ok(n < 100);
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(cancelMeeting(app, id, { reason: '장소 이용 불가' }).status, 'venue_changed');
    for (let n = 0; calls < 2; n++) {
      assert.ok(n < 100);
      await new Promise((r) => setImmediate(r));
    }
    release();
    await app.jobs.idle();
    assert.equal(getAttendance(app, id, users[0]!.id).weather?.values.temperatureC, 20);
  } finally {
    release();
    await app.jobs.idle();
    app.db.close();
  }
});
