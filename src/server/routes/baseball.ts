import type { BaseballGamesResponse, RainoutResult } from '../../shared/baseball.ts';
import { operatorRoute, userRoute } from '../http/router.ts';
import { declareRainout, gamesResponse } from '../services/baseball.ts';

export const baseballRoutes = [
  // 합성 야구 일정: every game with its 구장, time, status, 우천 위험 and a recorded 우천취소 (never the 처리자).
  userRoute('GET', '/api/baseball/games', ({ app }): BaseballGamesResponse => gamesResponse(app)),
  // 운영자의 우천취소 입력: the 처리자 is the operator session's user, never a value from the request.
  operatorRoute(
    'POST',
    '/api/operator/baseball/games/:gameId/rainout',
    ({ app, session, params, body }): RainoutResult => declareRainout(app, session.userId, params.gameId ?? '', body),
  ),
];
