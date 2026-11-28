import type { DataModeResponse, MeetingWeatherView, RecheckResponse } from '../../shared/weather-watch.ts';
import { operatorRoute, userRoute } from '../http/router.ts';
import { meetingWeather, recheckWeather, switchDataScenario } from '../services/weather-watch.ts';

export const weatherWatchRoutes = [
  // Members only: the weather state and, after a 기상 취소, its evidence.
  userRoute('GET', '/api/meetings/:id/weather', ({ app, params, session }): MeetingWeatherView =>
    meetingWeather(app, params.id ?? '', session.userId),
  ),
  // 운영자 (demo panel): switch the 합성 데이터 scenario; answers once the new readings are stored.
  operatorRoute('POST', '/api/operator/data-mode', ({ app, body }): Promise<DataModeResponse> => switchDataScenario(app, body)),
  // 운영자 (demo panel): re-assess every confirmed 조건 탐색형 meeting now.
  operatorRoute('POST', '/api/operator/weather/recheck', ({ app, session }): RecheckResponse => ({
    checkedAt: app.clock.now().toISOString(),
    results: recheckWeather(app, session.userId),
  })),
];
