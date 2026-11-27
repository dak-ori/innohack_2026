// Manual aid only. Never imported by an automated test or scenario; never loads .env.
import { mkdir, writeFile } from 'node:fs/promises';
import { createOpenMeteoClient, WeatherError } from '../src/server/integrations/weather/open-meteo.ts';
import type { WeatherRequest } from '../src/shared/weather.ts';

const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--record-fixtures')) {
  console.error('사용법: node scripts/check-weather.ts [--record-fixtures]');
  process.exitCode = 1;
} else {
  const started = Date.now();
  const request: WeatherRequest = {
    // Songjeong beach venue coordinates, never a user's location.
    latitude: 35.1786, longitude: 129.1997,
    meetingStart: new Date(started).toISOString(), marine: true,
  };
  const bodies = new Map<string, unknown>();
  const client = createOpenMeteoClient(async (url, init) => {
    const response = await fetch(url, init);
    return {
      ok: response.ok,
      async json() {
        const body: unknown = await response.json();
        bodies.set(url.hostname.startsWith('marine-') ? 'marine' : 'forecast', body);
        return body;
      },
    };
  });
  try {
    const values = await client(request, AbortSignal.timeout(8000));
    const result = {
      date: new Date(started).toISOString(), provider: 'Open-Meteo', outcome: 'success',
      latencyMs: Date.now() - started, request, values,
    };
    console.log(JSON.stringify(result));
    if (args.includes('--record-fixtures')) {
      const directory = new URL('../test/fixtures/weather/', import.meta.url);
      await mkdir(directory, { recursive: true });
      for (const [name, body] of bodies) {
        await writeFile(new URL(`${name}.json`, directory), JSON.stringify(body, null, 2) + '\n');
      }
      await writeFile(new URL('recording.json', directory), JSON.stringify({
        ...result, origin: 'Recorded public Open-Meteo API responses; not synthetic observations.',
        attribution: 'Open-Meteo and its weather model providers, CC BY 4.0',
        licence: 'https://open-meteo.com/en/licence',
      }, null, 2) + '\n');
    }
  } catch (error) {
    console.log(JSON.stringify({
      date: new Date(started).toISOString(), provider: 'Open-Meteo', outcome: 'failure',
      errorClass: error instanceof WeatherError ? error.code : 'network', latencyMs: Date.now() - started,
    }));
    process.exitCode = 1;
  }
}
