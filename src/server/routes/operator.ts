import type { TokenGrantResponse, TokenGrantsResponse } from '../../shared/api.ts';
import { operatorRoute } from '../http/router.ts';
import { grantTokensByOperator, listTokenGrants } from '../services/wallet.ts';

// 운영자 전용: every route here needs DEMO_MODE on and a session switched to 운영자 mode.
export const operatorRoutes = [
  operatorRoute('GET', '/api/operator/token-grants', ({ app }): TokenGrantsResponse => listTokenGrants(app)),
  // 관리자 재지급: the 처리자 is the operator session's user, never a value from the request.
  operatorRoute(
    'POST',
    '/api/operator/token-grants',
    ({ app, session, body }): TokenGrantResponse => grantTokensByOperator(app, session.userId, body),
  ),
];
