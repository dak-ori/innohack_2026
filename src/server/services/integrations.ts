// Startup configuration of the server-only integrations and their status for the control panel.
import type { AppContext } from '../context.ts';
import { createAiProvider } from '../integrations/ai/provider.ts';
import { aiConfig } from '../integrations/ai/openai.ts';
import { AI_FAILURE_LABELS } from '../integrations/ai/contracts.ts';
import { DATA_ORIGIN_LABELS } from '../../shared/marine.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { marineDataStatus, startupDataMode } from './marine-data.ts';

/**
 * Called by the runtime only; tests never read process.env or enable network implicitly.
 * Sea, weather and travel data start in the mode `DATA_MODE` names (합성 데이터 when unset). No
 * weather service is called from here: the Open-Meteo briefing of earlier records
 * (integrations/weather) stays unconnected and never stands in for the public data.
 */
export function configureIntegrations(app: AppContext, env: NodeJS.ProcessEnv) {
  app.ai = createAiProvider({ config: aiConfig(env) });
  app.marine.defaultMode = startupDataMode(env.DATA_MODE);
}

const when = (at: string | null): string => (at ? formatSeoulDateTime(at) : '없음');

export function integrationStatus(app: AppContext) {
  const ai = app.ai?.status();
  const marine = marineDataStatus(app);
  const dataMode = marine.connected ? DATA_ORIGIN_LABELS[marine.mode.mode === 'fixed' ? 'fixed' : 'live'] : '미연결';
  return {
    rows: [
      { name: '로그인', mode: '데모', detail: '데모 계정 선택 (소셜 로그인 없음)' },
      { name: '토큰', mode: '데모', detail: '데모 토큰 (결제 없음)' },
      ...(marine.connected
        ? marine.datasets.map((dataset) => ({
            name: dataset.label,
            // A dataset that has never succeeded is not shown as data, whatever the mode.
            mode: dataset.lastSuccessAt ? dataMode : '미수집',
            detail:
              `${dataset.provider} · 마지막 수집 ${when(dataset.lastSuccessAt)} · ${dataset.readings}건` +
              (dataset.lastFailure ? ` · 마지막 실패 ${when(dataset.lastFailureAt)} (${dataset.lastFailure})` : ''),
          }))
        : [{ name: '해양·기상 공공데이터', mode: '미연결', detail: marine.note ?? '' }]),
      {
        name: '이동시간·지도',
        mode: marine.connected ? dataMode : '미연결',
        detail:
          `${marine.travel.provider} · 저장 ${marine.travel.stored}건` +
          (marine.travel.failed > 0 ? ` · 실패 ${marine.travel.failed}건` : '') +
          ' · 집결지는 좌표 지도 링크',
      },
      {
        name: '생성형 AI',
        mode: ai?.configured ? '키 설정됨 · 호출 성공 미확인' : '직접 조건 입력',
        detail: `${ai?.model ?? '미설정'} · 자연어 조건 정리에만 사용. 실패 시 직접 입력하며, 매칭 이유와 채팅 브리핑은 저장된 값의 고정 문장입니다.`,
      },
    ],
    ai: ai ?? null,
    /** Last briefing of the pre-pivot weather source, set only when a test injects one. */
    weather: app.weather?.getStatus() ?? null,
    marine,
  };
}
