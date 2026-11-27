import type { MatchOptions, MatchRequestResponse, MatchRequestsResponse } from '../../shared/api.ts';
import { validationError } from '../http/errors.ts';
import { ensureSelf, userRoute, type UserContext } from '../http/router.ts';
import {
  applySuggestion,
  listRequests,
  matchOptions,
  registerRequest,
  resumeRequest,
  withdrawRequest,
} from '../services/match-requests.ts';

function requestId(c: UserContext): number {
  const id = Number(c.params.requestId);
  if (!Number.isSafeInteger(id) || id < 1) throw validationError({ requestId: '매칭 요청 id가 올바르지 않습니다.' });
  return id;
}

// The logged-in user's own match requests only: another user's list is 403, another user's request is 403, no session is 401.
// A group (meeting) is visible only inside its members' own requests.
export const matchRoutes = [
  userRoute('GET', '/api/match/options', (c): MatchOptions => matchOptions(c.app, c.session.userId)),
  userRoute('GET', '/api/users/:id/match-requests', (c): MatchRequestsResponse => {
    ensureSelf(c, c.params.id ?? '');
    return listRequests(c.app, c.session.userId);
  }),
  userRoute('POST', '/api/users/:id/match-requests', (c): MatchRequestResponse => {
    ensureSelf(c, c.params.id ?? '');
    return { request: registerRequest(c.app, c.session.userId, c.body) };
  }),
  userRoute('POST', '/api/users/:id/match-requests/:requestId/withdraw', (c): MatchRequestResponse => {
    ensureSelf(c, c.params.id ?? '');
    return { request: withdrawRequest(c.app, c.session.userId, requestId(c)) };
  }),
  userRoute('POST', '/api/users/:id/match-requests/:requestId/resume', (c): MatchRequestResponse => {
    ensureSelf(c, c.params.id ?? '');
    return { request: resumeRequest(c.app, c.session.userId, requestId(c)) };
  }),
  userRoute('POST', '/api/users/:id/match-requests/:requestId/apply-suggestion', (c): MatchRequestResponse => {
    ensureSelf(c, c.params.id ?? '');
    return { request: applySuggestion(c.app, c.session.userId, requestId(c), c.body) };
  }),
];
