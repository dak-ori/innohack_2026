import type { ProposalAnswerResponse, ProposalsResponse } from '../../shared/consent.ts';
import { validationError } from '../http/errors.ts';
import { ensureSelf, userRoute } from '../http/router.ts';
import { answerProposal, listProposalCards } from '../services/consent.ts';

// A user's own group proposals only: another user's list is 403, a proposal the user is not a
// member of is 403, no session is 401.
export const proposalRoutes = [
  userRoute('GET', '/api/users/:id/proposals', (c): ProposalsResponse => {
    ensureSelf(c, c.params.id ?? '');
    return listProposalCards(c.app, c.session.userId);
  }),
  userRoute('POST', '/api/users/:id/proposals/:proposalId/answer', (c): ProposalAnswerResponse => {
    ensureSelf(c, c.params.id ?? '');
    const id = Number(c.params.proposalId);
    if (!Number.isSafeInteger(id) || id < 1) throw validationError({ proposalId: '제안 id가 올바르지 않습니다.' });
    return answerProposal(c.app, c.session.userId, id, c.body);
  }),
];
