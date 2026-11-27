import type { AppContext } from '../context.ts';
import { createAiProvider } from '../integrations/ai/provider.ts';
import { aiConfig } from '../integrations/ai/openai.ts';
import { AI_FAILURE_LABELS } from '../integrations/ai/contracts.ts';
import { createWeatherBriefingSource } from '../integrations/weather/briefing.ts';
import { createOpenMeteoClient } from '../integrations/weather/open-meteo.ts';
import { sampleWeather } from '../sample-weather.ts';
import type { DistrictId } from '../../shared/domain.ts';
import { seoulDateKey } from '../../shared/time.ts';

/** Called by the runtime only; tests never read process.env or enable network implicitly. */
export function configureIntegrations(app: AppContext, env: NodeJS.ProcessEnv) {
  app.ai = createAiProvider({ config: aiConfig(env) });
  if (env.WEATHER_MODE === 'sample') return;
  app.weather = createWeatherBriefingSource({
    client: createOpenMeteoClient(fetch),
    now: () => app.clock.now().getTime(),
    sample: (request) => {
      const venue = app.db
        .prepare('SELECT district FROM venues WHERE lat=? AND lng=? LIMIT 1')
        .get(request.latitude, request.longitude) as { district: DistrictId } | undefined;
      if (!venue) throw new Error('기상 요청의 샘플 장소를 찾을 수 없습니다.');
      const values = sampleWeather(venue.district, seoulDateKey(request.meetingStart));
      if (request.marine && values.waveHeightM === null)
        throw new Error('해양 종목은 해안 장소의 샘플 파고가 필요합니다.');
      return {
        temperatureC: values.temperatureC,
        precipitationChancePercent: values.precipitationChancePct,
        windSpeedMs: values.windMs,
        ...(request.marine ? { waveHeightM: values.waveHeightM! } : {}),
      };
    },
  });
}
export function integrationStatus(app: AppContext) {
  const ai = app.ai?.status();
  const weather = app.weather?.getStatus() ?? null;
  return {
    rows: [
      { name: '로그인', mode: '모의', detail: '카카오 · 네이버 · 구글 페르소나' },
      { name: '결제', mode: '모의', detail: '실제 결제 없음' },
      { name: '이동시간', mode: '샘플', detail: '저장된 구·군 간 이동시간' },
      { name: '온라인 세션', mode: '모의', detail: '앱 안 입장·퇴장 기록' },
      { name: '푸시', mode: '모의', detail: '앱 안 실시간 알림' },
      {
        name: '기상·해황',
        mode: app.weather ? '실제 연결' : '샘플',
        detail: weather
          ? `${weather.label}${weather.fallbackMessage ? ` · ${weather.fallbackMessage}` : ''}`
          : '아직 조회하지 않음',
      },
      {
        name: '생성형 AI',
        mode: ai?.configured ? '실제 연결' : '준비된 문장',
        detail: `${ai?.model ?? '미설정'} · ${ai?.lastResult ? `${ai.lastResult.source === 'generated' ? 'AI 생성' : '준비된 문장'}${ai.lastResult.reason ? ` · ${AI_FAILURE_LABELS[ai.lastResult.reason]}` : ''} · ${ai.lastResult.latencyMs}ms` : '아직 생성하지 않음'}`,
      },
    ],
    ai: ai ?? null,
    weather,
  };
}
