import type { WeatherFailure, WeatherRequest, WeatherValues } from '../../../shared/weather.ts';

export type WeatherFetch = (url: URL, init: { signal: AbortSignal }) => Promise<{
  ok: boolean;
  json(): Promise<unknown>;
}>;

export type WeatherClient = (request: WeatherRequest, signal: AbortSignal) => Promise<WeatherValues>;

export class WeatherError extends Error {
  readonly code: WeatherFailure;
  constructor(code: WeatherFailure) {
    // Never retain an upstream response, URL or exception in a client-visible error.
    super(code);
    this.name = 'WeatherError';
    this.code = code;
  }
}

export function validateRequest(request: WeatherRequest): WeatherRequest {
  const { latitude, longitude, meetingStart, marine } = request;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
      typeof meetingStart !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(meetingStart) ||
      !Number.isFinite(Date.parse(meetingStart)) || typeof marine !== 'boolean') {
    throw new TypeError('기상 조회에는 유효한 장소 좌표와 시간대가 포함된 모임 시각이 필요합니다.');
  }
  // Deliberately project fields: callers may pass richer meeting objects.
  return { latitude, longitude, meetingStart, marine };
}

/** Seoul has no daylight-saving offset. Select the start hour, never the current hour. */
export function forecastHour(request: WeatherRequest): string {
  return new Date(Date.parse(request.meetingStart) + 9 * 60 * 60 * 1000)
    .toISOString().slice(0, 13) + ':00';
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new WeatherError('invalid_data');
  }
  return value as Record<string, unknown>;
}

function readHourly(payload: unknown, hour: string, fields: [string, string, number, number][]): number[] {
  const body = object(payload);
  const hourly = object(body.hourly);
  const units = object(body.hourly_units);
  const times = hourly.time;
  if (body.error || body.utc_offset_seconds !== 32400 || !Array.isArray(times)) {
    throw new WeatherError('invalid_data');
  }
  const index = times.indexOf(hour);
  if (index < 0 || times.lastIndexOf(hour) !== index) throw new WeatherError('invalid_data');
  return fields.map(([field, unit, minimum, maximum]) => {
    const series = hourly[field];
    const value: unknown = Array.isArray(series) ? series[index] : undefined;
    if (units[field] !== unit || !Array.isArray(series) || series.length !== times.length ||
        typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
      throw new WeatherError('invalid_data');
    }
    return value;
  });
}

function endpoint(request: WeatherRequest, marine: boolean): URL {
  const url = new URL(marine ? 'https://marine-api.open-meteo.com/v1/marine' : 'https://api.open-meteo.com/v1/forecast');
  const date = forecastHour(request).slice(0, 10);
  url.search = new URLSearchParams({
    latitude: String(request.latitude), longitude: String(request.longitude),
    start_date: date, end_date: date, timezone: 'Asia/Seoul',
    hourly: marine ? 'wave_height' : 'temperature_2m,precipitation_probability,wind_speed_10m',
    ...(marine ? { cell_selection: 'sea' } : { temperature_unit: 'celsius', wind_speed_unit: 'ms' }),
  }).toString();
  return url;
}

/** Transport is mandatory and injected; importing this module never starts a request. */
export function createOpenMeteoClient(fetchWeather: WeatherFetch): WeatherClient {
  return async (input, signal) => {
    const request = validateRequest(input);
    async function read(marine: boolean): Promise<unknown> {
      let response: Awaited<ReturnType<WeatherFetch>>;
      try {
        response = await fetchWeather(endpoint(request, marine), { signal });
      } catch {
        throw new WeatherError(signal.aborted ? 'timeout' : 'network');
      }
      if (!response.ok) throw new WeatherError('http');
      try { return await response.json(); }
      catch { throw new WeatherError('invalid_data'); }
    }
    const [weather, sea] = await Promise.all([read(false), request.marine ? read(true) : undefined]);
    const hour = forecastHour(request);
    const [temperatureC, precipitationChancePercent, windSpeedMs] = readHourly(weather, hour, [
      ['temperature_2m', '°C', -100, 70],
      ['precipitation_probability', '%', 0, 100],
      ['wind_speed_10m', 'm/s', 0, 150],
    ]) as [number, number, number];
    const values: WeatherValues = { temperatureC, precipitationChancePercent, windSpeedMs };
    if (request.marine) values.waveHeightM = readHourly(sea, hour, [['wave_height', 'm', 0, 100]])[0]!;
    return values;
  };
}
