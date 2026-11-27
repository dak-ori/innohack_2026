import { readFileSync } from 'node:fs';
import { createWeatherBriefingSource, WEATHER_DEFAULTS } from '../server/integrations/weather/briefing.ts';
import { createOpenMeteoClient, WeatherError } from '../server/integrations/weather/open-meteo.ts';
import type { WeatherRequest, WeatherValues } from '../shared/weather.ts';
import { factLedger } from './match-fixtures.ts';
import { check, type Scenario } from './harness.ts';

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/weather/${name}.json`, import.meta.url), 'utf8'));
export const liveData: Scenario = {
  id: 'live-data',
  title: '기상·해황 성공, 캐시, 샘플 대체',
  async run(run) {
    const recording = fixture('recording') as { date: string; request: WeatherRequest; values: WeatherValues };
    let now = Date.parse(recording.date),
      calls = 0,
      fail = false;
    const client = createOpenMeteoClient(async (url) => {
      calls++;
      if (fail) throw new WeatherError('network');
      return { ok: true, json: async () => fixture(url.hostname.startsWith('marine-') ? 'marine' : 'forecast') };
    });
    const weather = createWeatherBriefingSource({
      client,
      now: () => now,
      sample: () => ({ temperatureC: 20, precipitationChancePercent: 30, windSpeedMs: 2, waveHeightM: 0.5 }),
    });
    const live = await weather.get(recording.request);
    check(
      live.source === 'live' && live.values.waveHeightM === recording.values.waveHeightM,
      'recorded marine briefing failed',
    );
    const count = calls;
    const cached = await weather.get(recording.request);
    check(cached.cache === 'hit' && calls === count, 'cache made a provider request');
    now += WEATHER_DEFAULTS.cacheMs;
    fail = true;
    const fallback = await weather.get(recording.request);
    check(
      fallback.source === 'sample' && fallback.fallbackReason !== null && fallback.values.waveHeightM === 0.5,
      'failure did not use labeled sample',
    );
    run.fact('weather_success', live.source);
    run.fact('weather_failure', fallback.source);
    run.fact('weather_cache', cached.cache);
    run.fact('marine_wave_height', 'included');
    factLedger(run);
  },
};
