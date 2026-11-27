import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { WeatherRequest, WeatherValues } from '../src/shared/weather.ts';
import { createWeatherBriefingSource, WEATHER_DEFAULTS } from '../src/server/integrations/weather/briefing.ts';
import { createOpenMeteoClient, forecastHour, WeatherError } from '../src/server/integrations/weather/open-meteo.ts';
import type { WeatherClient, WeatherFetch } from '../src/server/integrations/weather/open-meteo.ts';

function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`./fixtures/weather/${name}.json`, import.meta.url), 'utf8'));
}
const recording = fixture('recording') as { request: WeatherRequest; values: WeatherValues; date: string };
const request = recording.request;
const sampleValues = { temperatureC: 20, precipitationChancePercent: 30, windSpeedMs: 2, waveHeightM: 0.5 };
const fixedNow = Date.parse(recording.date);
const offlineFetch: WeatherFetch = async (url) => ({
  ok: true, json: async () => fixture(url.hostname.startsWith('marine-') ? 'marine' : 'forecast'),
});
const offlineClient = createOpenMeteoClient(offlineFetch);
function source(client: WeatherClient = offlineClient, extra = {}) {
  return createWeatherBriefingSource({ client, now: () => fixedNow, sample: () => sampleValues, ...extra });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test('recorded forecast and marine responses yield a labeled live briefing with units and provenance', async () => {
  const weather = source();
  const result = await weather.get(request);
  assert.deepEqual(result.values, recording.values);
  assert.equal(result.source, 'live');
  assert.equal(result.label, '실시간 기상정보');
  assert.equal(result.provider, 'Open-Meteo');
  assert.equal(result.fetchedAt, recording.date);
  assert.equal(result.attributionUrl, 'https://open-meteo.com/en/licence');
  assert.equal(result.fallbackReason, null);
  assert.deepEqual(weather.getStatus(), result);
});

test('provider requests use only venue coordinates and Seoul meeting date; terrestrial meetings skip marine', async () => {
  const urls: URL[] = [];
  const client = createOpenMeteoClient(async (url, init) => {
    urls.push(url);
    assert.ok(init.signal instanceof AbortSignal);
    return offlineFetch(url, init);
  });
  const result = await source(client).get({ ...request, marine: false, nickname: 'private', sessionToken: 'secret' } as WeatherRequest);
  assert.equal(urls.length, 1);
  assert.equal(result.values.waveHeightM, undefined);
  const url = urls[0]!;
  assert.equal(url.origin, 'https://api.open-meteo.com');
  assert.equal(url.searchParams.get('latitude'), String(request.latitude));
  assert.equal(url.searchParams.get('longitude'), String(request.longitude));
  assert.equal(url.searchParams.get('start_date'), forecastHour(request).slice(0, 10));
  assert.equal(url.searchParams.get('end_date'), forecastHour(request).slice(0, 10));
  assert.equal(url.searchParams.get('timezone'), 'Asia/Seoul');
  assert.equal(url.searchParams.get('wind_speed_unit'), 'ms');
  assert.deepEqual([...url.searchParams.keys()].sort(), [
    'latitude', 'longitude', 'start_date', 'end_date', 'timezone', 'hourly', 'temperature_unit', 'wind_speed_unit',
  ].sort());
  assert.ok(!url.href.includes('secret') && !url.href.includes('private'));
});

test('start hour uses Seoul date across UTC midnight and equivalent time zone offsets', () => {
  assert.equal(forecastHour({ ...request, meetingStart: '2026-11-27T15:31:00Z' }), '2026-11-28T00:00');
  assert.equal(forecastHour({ ...request, meetingStart: '2026-11-28T00:31:00+09:00' }), '2026-11-28T00:00');
});

test('30 minute cache expires exactly at its boundary; failed refresh returns the original sample', async () => {
  let now = fixedNow;
  let calls = 0;
  const weather = source(async () => {
    calls++;
    if (calls > 1) throw new WeatherError('network');
    return recording.values;
  }, { now: () => now });
  await weather.get(request);
  now += WEATHER_DEFAULTS.cacheMs - 1;
  const hit = await weather.get(request);
  assert.equal(hit.cache, 'hit');
  assert.equal(hit.fetchedAt, recording.date);
  assert.equal(calls, 1);
  now++;
  const expired = await weather.get(request);
  assert.equal(expired.source, 'sample');
  assert.equal(expired.fetchedAt, null);
  assert.deepEqual(expired.values, sampleValues);
  assert.equal(calls, 2);
  await weather.get(request);
  assert.equal(calls, 3, 'fallbacks are not cached; provider recovery can be observed immediately');
});

test('cache keys separate location, meeting hour and marine requirement', async () => {
  let calls = 0;
  const weather = source(async () => { calls++; return recording.values; });
  await weather.get(request);
  await weather.get({ ...request, meetingStart: new Date(Date.parse(request.meetingStart) + 1000).toISOString() });
  assert.equal(calls, 1);
  await weather.get({ ...request, latitude: request.latitude + 0.01 });
  await weather.get({ ...request, longitude: request.longitude + 0.01 });
  await weather.get({ ...request, marine: false });
  await weather.get({ ...request, meetingStart: new Date(Date.parse(request.meetingStart) + 3600000).toISOString() });
  assert.equal(calls, 5);
});

test('parallel requests coalesce and neither a caller nor status consumer can mutate cached data', async () => {
  const gate = deferred<WeatherValues>();
  let calls = 0;
  const weather = source(async () => { calls++; return gate.promise; });
  const first = weather.get(request);
  const second = weather.get(request);
  await Promise.resolve();
  assert.equal(calls, 1);
  gate.resolve(recording.values);
  const [a, b] = await Promise.all([first, second]);
  a.values.temperatureC = 999;
  weather.getStatus()!.values.temperatureC = 888;
  assert.equal(b.values.temperatureC, recording.values.temperatureC);
  assert.equal((await weather.get(request)).values.temperatureC, recording.values.temperatureC);
});

for (const failure of ['network', 'http', 'invalid_data'] as const) {
  test(`${failure} returns a labeled sample and safe reason without exposing upstream errors`, async () => {
    const client = createOpenMeteoClient(async () => {
      if (failure === 'network') throw new Error('secret-from-transport');
      return { ok: failure !== 'http', json: async () => { throw new Error('secret-from-body'); } };
    });
    const weather = source(client);
    const result = await weather.get(request);
    assert.equal(result.source, 'sample');
    assert.equal(result.label, '샘플 기상정보');
    assert.equal(result.fallbackReason, failure);
    assert.ok(result.fallbackMessage?.includes('샘플'));
    assert.equal(result.provider, null);
    assert.deepEqual(result.values, sampleValues);
    assert.ok(!JSON.stringify(weather.getStatus()).includes('secret'));
  });
}

for (const invalid of ['null-temperature', 'missing-wave', 'wrong-unit', 'wrong-hour', 'wrong-offset', 'short-array', 'out-of-range', 'duplicate-hour']) {
  test(`incomplete provider data (${invalid}) never gets a live label`, async () => {
    const client = createOpenMeteoClient(async (url) => ({
      ok: true,
      async json() {
        const marine = url.hostname.startsWith('marine-');
        const body = fixture(marine ? 'marine' : 'forecast');
        const index = body.hourly.time.indexOf(forecastHour(request));
        if (invalid === 'null-temperature' && !marine) body.hourly.temperature_2m[index] = null;
        if (invalid === 'missing-wave' && marine) delete body.hourly.wave_height;
        if (invalid === 'wrong-unit' && !marine) body.hourly_units.wind_speed_10m = 'km/h';
        if (invalid === 'wrong-hour') body.hourly.time[index] = '2000-01-01T00:00';
        if (invalid === 'wrong-offset') body.utc_offset_seconds = 0;
        if (invalid === 'short-array' && !marine) body.hourly.temperature_2m.pop();
        if (invalid === 'out-of-range' && !marine) body.hourly.precipitation_probability[index] = 101;
        if (invalid === 'duplicate-hour') body.hourly.time[(index + 1) % body.hourly.time.length] = body.hourly.time[index];
        return body;
      },
    }));
    const result = await source(client).get(request);
    assert.equal(result.source, 'sample');
    assert.equal(result.fallbackReason, 'invalid_data');
  });
}

test('timeout bounds even a transport ignoring abort; late response cannot populate the cache', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = deferred<WeatherValues>();
  let signal: AbortSignal | undefined;
  const weather = source(async (_, abort) => { signal = abort; return gate.promise; });
  const pending = weather.get(request);
  await Promise.resolve();
  t.mock.timers.tick(WEATHER_DEFAULTS.timeoutMs);
  const result = await pending;
  assert.equal(result.fallbackReason, 'timeout');
  assert.equal(signal?.aborted, true);
  gate.resolve(recording.values);
  await Promise.resolve();
  assert.equal(weather.getStatus()!.source, 'sample');
  assert.equal((await weather.get(request)).cache, 'miss');
});

test('timeout includes reading a stalled JSON body', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = createOpenMeteoClient(async () => ({ ok: true, json: () => new Promise(() => {}) }));
  const pending = source(client).get(request);
  await Promise.resolve();
  t.mock.timers.tick(WEATHER_DEFAULTS.timeoutMs);
  assert.equal((await pending).fallbackReason, 'timeout');
});

test('demo clock rewind invalidates cached future results', async () => {
  let now = fixedNow;
  let calls = 0;
  const weather = source(async () => { calls++; return recording.values; }, { now: () => now });
  await weather.get(request);
  now--;
  assert.equal((await weather.get(request)).cache, 'miss');
  assert.equal(calls, 2);
});

test('reset clears status and prevents an earlier in-flight request from restoring it', async () => {
  const gate = deferred<WeatherValues>();
  let calls = 0;
  const weather = source(async () => { calls++; return calls === 1 ? gate.promise : recording.values; });
  const old = weather.get(request);
  await Promise.resolve();
  weather.clear();
  assert.equal(weather.getStatus(), null);
  gate.resolve(recording.values);
  await old;
  assert.equal(weather.getStatus(), null);
  assert.equal((await weather.get(request)).cache, 'miss');
  assert.equal(calls, 2);
});

test('bounded cache evicts entries rather than growing for every venue', async () => {
  const weather = source(async () => recording.values, { maxEntries: 1 });
  await weather.get(request);
  await weather.get({ ...request, latitude: request.latitude + 1 });
  assert.equal((await weather.get(request)).cache, 'miss');
});

test('invalid request is rejected before the client or sample provider is invoked', async () => {
  let calls = 0;
  const weather = source(async () => { calls++; return recording.values; });
  for (const change of [
    { latitude: NaN }, { longitude: 181 }, { meetingStart: 'not-a-date' },
    { meetingStart: '2026-11-27T12:00:00' }, { marine: 'yes' },
  ]) {
    await assert.rejects(weather.get({ ...request, ...change } as WeatherRequest), TypeError);
  }
  assert.equal(calls, 0);
});

test('existing sample provider receives only meeting fields and its result is not mutated', async () => {
  let sampleInput: WeatherRequest | undefined;
  const original = structuredClone(sampleValues);
  const weather = source(async () => { throw new Error('private'); }, {
    sample: (input: WeatherRequest) => { sampleInput = input; return original; },
  });
  const result = await weather.get({ ...request, sessionToken: 'private' } as WeatherRequest);
  assert.deepEqual(sampleInput, request);
  result.values.windSpeedMs = 77;
  assert.deepEqual(original, sampleValues);
});
