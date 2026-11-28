import type { MatchRequestResponse, MatchRequestsResponse } from '../../shared/api.ts';
import type { MatchingRunResponse, MatchOptions, ParseResponse } from '../../shared/matching.ts';
import { validationError } from '../http/errors.ts';
import { ensureSelf, operatorRoute, userRoute, type UserContext } from '../http/router.ts';
import { matchOptions } from '../services/match-conditions.ts';
import { parseMatchText } from '../services/match-parse.ts';
import { listRequests, registerRequest, resumeRequest, withdrawRequest } from '../services/match-requests.ts';
import { runMatching } from '../services/matching.ts';

function requestId(c: UserContext): number {
  const id = Number(c.params.requestId);
  if (!Number.isSafeInteger(id) || id < 1) throw validationError({ requestId: '매칭 요청 id가 올바르지 않습니다.' });
  return id;
}

// The logged-in user's own match requests only: another user's list is 403, another user's request is 403, no session is 401.
// A group (meeting) is visible only inside its members' own requests.
export const matchRoutes = [
  // What the condition form starts from, for the logged-in user.
  userRoute('GET', '/api/match/options', (c): MatchOptions => matchOptions(c.app, c.session.userId)),
  // 자연어 → draft. Stores nothing; the user still edits and confirms the form.
  userRoute('POST', '/api/match/parse', (c): Promise<ParseResponse> => parseMatchText(c.app, c.session.userId, c.body)),
  userRoute('GET', '/api/users/:id/match-requests', (c): MatchRequestsResponse => {
    ensureSelf(c, c.params.id ?? '');
    return listRequests(c.app, c.session.userId);
  }),
  // Registration of confirmed conditions: `{ conditions, source, confirmed: true }`.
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
  // 운영자: one matching run now. Its grouping step has no pause, so it never interleaves with a queued run.
  operatorRoute('POST', '/api/operator/matching/run', async (c): Promise<MatchingRunResponse> => {
    const proposalIds = await runMatching(c.app);
    return { created: proposalIds.length, proposalIds };
  }),
];
