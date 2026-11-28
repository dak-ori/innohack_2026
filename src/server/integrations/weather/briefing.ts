// Weather briefing of the chat bot from before the marine-weather pivot (Open-Meteo, with a sample
// fallback). The server no longer connects it at startup: `app.weather` stays null unless a test
// injects a source. It is not one of the requested public APIs and never feeds an activity
// assessment — that data comes from services/marine-data.ts.
import type { WeatherBriefing, WeatherFailure, WeatherRequest, WeatherValues } from '../../../shared/weather.ts';
import { forecastHour, validateRequest, WeatherError } from './open-meteo.ts';
import type { WeatherClient } from './open-meteo.ts';

export const WEATHER_DEFAULTS = Object.freeze({ cacheMs: 30 * 60 * 1000, timeoutMs: 8000, maxEntries: 128 });

const MESSAGES: Record<WeatherFailure, string> = {
  timeout: '기상정보 요청 시간이 초과되어 샘플을 표시합니다.',
  http: '기상정보 제공자가 요청을 처리하지 못해 샘플을 표시합니다.',
  network: '기상정보 제공자에 연결할 수 없어 샘플을 표시합니다.',
  invalid_data: '모임 시각의 기상정보가 없거나 불완전하여 샘플을 표시합니다.',
};

export interface WeatherOptions {
  client: WeatherClient;
  /** Supply () => app.clock.now().getTime(); no wall clock is read by this module. */
  now: () => number;
  /** Reuse the t04 seeded weather dataset here; never create a second sample dataset. */
  sample: (request: WeatherRequest) => WeatherValues;
  cacheMs?: number;
  timeoutMs?: number;
  maxEntries?: number;
}

function valuesOnly(values: WeatherValues, marine: boolean): WeatherValues {
  if (!Number.isFinite(values.temperatureC) || values.temperatureC < -100 || values.temperatureC > 70 ||
      !Number.isFinite(values.precipitationChancePercent) || values.precipitationChancePercent < 0 || values.precipitationChancePercent > 100 ||
      !Number.isFinite(values.windSpeedMs) || values.windSpeedMs < 0 || values.windSpeedMs > 150 ||
      (marine && (typeof values.waveHeightM !== 'number' || !Number.isFinite(values.waveHeightM) || values.waveHeightM < 0 || values.waveHeightM > 100))) {
    throw new WeatherError('invalid_data');
  }
  return {
    temperatureC: values.temperatureC, precipitationChancePercent: values.precipitationChancePercent,
    windSpeedMs: values.windSpeedMs, ...(marine ? { waveHeightM: values.waveHeightM } : {}),
  };
}

export function createWeatherBriefingSource(options: WeatherOptions) {
  const cacheMs = options.cacheMs ?? WEATHER_DEFAULTS.cacheMs;
  const timeoutMs = options.timeoutMs ?? WEATHER_DEFAULTS.timeoutMs;
  const maxEntries = options.maxEntries ?? WEATHER_DEFAULTS.maxEntries;
  if (!Number.isFinite(cacheMs) || cacheMs <= 0 || !Number.isFinite(timeoutMs) || timeoutMs <= 0 ||
      !Number.isInteger(maxEntries) || maxEntries <= 0) throw new TypeError('기상 캐시·시간 제한 설정이 유효하지 않습니다.');
  const cache = new Map<string, { timestamp: number; result: WeatherBriefing }>();
  const pending = new Map<string, Promise<WeatherBriefing>>();
  let last: WeatherBriefing | null = null;
  let generation = 0;

  async function load(request: WeatherRequest, key: string, version: number): Promise<WeatherBriefing> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Race also bounds injected transports that ignore AbortSignal, including stalled JSON bodies.
      const values = valuesOnly(await Promise.race([
        Promise.resolve().then(() => options.client(request, controller.signal)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { reject(new WeatherError('timeout')); controller.abort(); }, timeoutMs);
        }),
      ]), request.marine);
      const timestamp = options.now();
      const result: WeatherBriefing = {
        source: 'live', label: '실시간 기상정보', provider: 'Open-Meteo',
        attributionUrl: 'https://open-meteo.com/en/licence',
        fetchedAt: new Date(timestamp).toISOString(), forecastHour: forecastHour(request), values,
        cache: 'miss', fallbackReason: null, fallbackMessage: null,
      };
      if (version === generation) {
        for (const [entryKey, entry] of cache) {
          if (timestamp < entry.timestamp || timestamp - entry.timestamp >= cacheMs) cache.delete(entryKey);
        }
        if (cache.size >= maxEntries) cache.delete(cache.keys().next().value!);
        cache.set(key, { timestamp, result });
      }
      return result;
    } catch (error) {
      const reason = error instanceof WeatherError ? error.code : 'network';
      return {
        source: 'sample', label: '샘플 기상정보', provider: null, attributionUrl: null, fetchedAt: null,
        forecastHour: forecastHour(request), values: valuesOnly(options.sample(request), request.marine),
        cache: 'miss', fallbackReason: reason, fallbackMessage: MESSAGES[reason],
      };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  return {
    async get(input: WeatherRequest): Promise<WeatherBriefing> {
      const request = validateRequest(input);
      const key = JSON.stringify([request.latitude, request.longitude, forecastHour(request), request.marine]);
      const timestamp = options.now();
      const cached = cache.get(key);
      const version = generation;
      let result: WeatherBriefing;
      if (cached && timestamp >= cached.timestamp && timestamp - cached.timestamp < cacheMs) {
        result = { ...cached.result, cache: 'hit' };
      } else {
        cache.delete(key);
        let work = pending.get(key);
        if (!work) {
          work = load(request, key, version);
          pending.set(key, work);
          // Only the owner removes this promise; reset may already have installed a newer one.
          const cleanup = () => { if (pending.get(key) === work) pending.delete(key); };
          void work.then(cleanup, cleanup);
        }
        result = await work;
      }
      if (version === generation) last = structuredClone(result);
      return structuredClone(result);
    },
    getStatus(): WeatherBriefing | null { return structuredClone(last); },
    /** Call on demo reset so old requests cannot repopulate a new demo's cache/status. */
    clear(): void { generation++; cache.clear(); pending.clear(); last = null; },
  };
}
