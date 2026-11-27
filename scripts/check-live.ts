// Manual integration probe. Tests inject clients; importing this module makes no call.
import { pathToFileURL } from 'node:url';
import { aiConfig } from '../src/server/integrations/ai/openai.ts';
import type { AiClient } from '../src/server/integrations/ai/contracts.ts';
import { probeAi } from './check-ai.ts';
import {
  createOpenMeteoClient,
  WeatherError,
  type WeatherClient,
} from '../src/server/integrations/weather/open-meteo.ts';

export async function checkLive(
  env: NodeJS.ProcessEnv,
  options: { aiClient?: AiClient; weatherClient?: WeatherClient; emit?: (report: unknown) => void } = {},
): Promise<number> {
  const emit = options.emit ?? ((report) => console.log(JSON.stringify(report)));
  let failed = false;
  try {
    const ai = await probeAi(aiConfig(env), options.aiClient);
    emit(ai);
    failed = ai.outcome !== 'success';
  } catch {
    failed = true;
    emit({ integration: 'ai', outcome: 'failure', errorClass: 'configuration_or_probe' });
  }
  // Weather does not need an AI key. Always report its configured check independently.
  if (env.WEATHER_MODE === 'sample') {
    emit({ integration: 'weather', outcome: 'sample', message: '샘플 모드로 설정됨' });
    return failed ? 1 : 0;
  }
  const start = Date.now();
  try {
    await (options.weatherClient ?? createOpenMeteoClient(fetch))(
      { latitude: 35.1786, longitude: 129.1997, meetingStart: new Date(start).toISOString(), marine: true },
      AbortSignal.timeout(8000),
    );
    emit({
      integration: 'weather',
      provider: 'Open-Meteo',
      checkedAt: new Date().toISOString(),
      outcome: 'success',
      latencyMs: Date.now() - start,
    });
  } catch (error) {
    failed = true;
    emit({
      integration: 'weather',
      provider: 'Open-Meteo',
      outcome: 'failure',
      errorClass: error instanceof WeatherError ? error.code : 'network',
      latencyMs: Date.now() - start,
    });
  }
  return failed ? 1 : 0;
}

async function main(args: string[]): Promise<number> {
  if (args.length !== 0 && (args.length !== 2 || args[0] !== '--env' || !args[1])) {
    console.log('사용법: npm run check:live -- --env <환경 파일 경로>');
    return 1;
  }
  if (args[1])
    try {
      process.loadEnvFile(args[1]);
    } catch {
      console.log(
        JSON.stringify({
          integration: 'ai',
          outcome: 'failure',
          errorClass: 'env_unavailable',
          message: '환경 파일을 불러올 수 없습니다.',
        }),
      );
      return 1;
    }
  return checkLive(process.env);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  process.exitCode = await main(process.argv.slice(2));
