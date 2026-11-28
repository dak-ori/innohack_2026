// Consent and deposit: each member of a group proposal agrees or declines. One decline releases
// the proposal and nobody is charged. The last acceptance confirms the meeting through
// `confirmMeeting` — escrow of every member, chat room and attendance rows — in the same
// transaction that records the answer, so a replayed or concurrent acceptance finds the proposal
// already closed and can never create a second meeting, hold or room.
import type { DepositTerms, MeetingPlace, ProposalAnswerResponse, ProposalCardView, ProposalsResponse } from '../../shared/consent.ts';
import { categoryLabel, type DistrictId } from '../../shared/domain.ts';
import type { ProposalView } from '../../shared/matching.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { forbidden, validationError } from '../http/errors.ts';
import { meetingPolicy } from '../policy.ts';
import { getGame } from './baseball.ts';
import { getBalances } from './ledger.ts';
import { confirmMeeting } from './meetings.ts';
import { notify } from './notifications.ts';
import {
  getProposal,
  listUserProposals,
  markConfirmed,
  meetingPlanOf,
  proposalView,
  recordAnswer,
  releaseProposal,
  type StoredProposal,
} from './proposals.ts';
import { getUser } from './users.ts';

/** Closed proposals listed after the ones still waiting for answers. */
const RECENT_CLOSED = 5;

const STORED_ANSWER = { accept: 'accepted', decline: 'declined' } as const;

/** The deposit terms of a meeting confirmed now. */
export const currentTerms = (app: AppContext): DepositTerms => meetingPolicy(app.policy);

/** A place with its 집결지 and public coordinates. */
export function meetingPlace(app: AppContext, placeId: string): MeetingPlace {
  const place = app.db
    .prepare('SELECT id, name, district, lat, lng, meeting_point AS meetingPoint FROM venues WHERE id = ?')
    .get(placeId) as
    | { id: string; name: string; district: DistrictId; lat: number; lng: number; meetingPoint: string | null }
    | undefined;
  if (!place) throw new Error(`place ${placeId} does not exist`);
  return { ...place };
}

const toCard = (app: AppContext, proposal: ProposalView): ProposalCardView => ({
  proposal,
  place: meetingPlace(app, proposal.place.id),
  game: proposal.gameId === null ? null : getGame(app, proposal.gameId),
});

/** The user's own proposals: every pending one, then the most recent closed ones. */
export function listProposalCards(app: AppContext, userId: string): ProposalsResponse {
  getUser(app, userId);
  const all = listUserProposals(app, userId);
  const shown = [
    ...all.filter((p) => p.status === 'pending'),
    ...all.filter((p) => p.status !== 'pending').slice(0, RECENT_CLOSED),
  ];
  return {
    now: app.clock.now().toISOString(),
    available: getBalances(app, userId).available,
    terms: currentTerms(app),
    proposals: shown.map((p) => toCard(app, p)),
  };
}

/** The others learn once that the proposal is off; no token moved, so nothing else is announced. */
function declined(app: AppContext, proposal: StoredProposal, userId: string): void {
  releaseProposal(app, proposal.id, 'declined');
  for (const member of proposal.members) {
    if (member.userId === userId) continue;
    notify(app, member.userId, {
      type: 'proposal_declined',
      title: '제안이 거절되어 대기로 돌아갔습니다',
      body: `${categoryLabel(proposal.category)} ${formatSeoulDateTime(proposal.startsAt)} 제안을 한 멤버가 거절했습니다. 토큰은 움직이지 않았고, 요청은 처음 등록한 순서 그대로 대기열에 있습니다.`,
      link: '/match',
    });
  }
}

/**
 * Every member agreed: confirm the meeting. When somebody's balance is below the escrow, nobody
 * was debited (`confirmMeeting` guarantees it); the proposal is released, the short members'
 * requests stop as `needs_charge` until their owner resumes them after a 관리자 재지급, and the
 * others are back in the queue at their original place.
 */
function confirm(app: AppContext, proposal: StoredProposal): void {
  const outcome = confirmMeeting(app, meetingPlanOf(proposal));
  if (outcome.ok) {
    markConfirmed(app, proposal.id, outcome.meetingId);
    return;
  }
  releaseProposal(app, proposal.id, 'invalidated');
  const short = new Set(outcome.shortfalls.map((s) => s.userId));
  const park = app.db.prepare(
    "UPDATE match_requests SET status = 'needs_charge', updated_at = ? WHERE id = ? AND status = 'waiting'",
  );
  const now = app.clock.now().toISOString();
  const when = `${categoryLabel(proposal.category)} ${formatSeoulDateTime(proposal.startsAt)}`;
  for (const member of proposal.members) {
    if (short.has(member.userId)) {
      park.run(now, member.requestId);
      notify(app, member.userId, {
        type: 'proposal_short',
        title: '데모 토큰 부족',
        body: `${when} 모임을 확정하지 못했습니다. 예치할 데모 토큰이 부족해 요청이 멈췄습니다. 관리자 재지급 뒤 '내 매칭 요청'에서 다시 대기열에 넣을 수 있습니다. 아무도 차감되지 않았습니다.`,
        link: '/match',
      });
    } else {
      notify(app, member.userId, {
        type: 'proposal_short',
        title: '제안이 확정되지 않아 대기로 돌아갔습니다',
        body: `${when} 제안은 다른 멤버의 데모 토큰 부족으로 확정되지 않았습니다. 아무도 차감되지 않았고, 요청은 처음 등록한 순서 그대로 대기열에 있습니다.`,
        link: '/match',
      });
    }
  }
}

/**
 * A member's answer `{ answer: 'accept' | 'decline' }` to a pending proposal (403 for anyone else,
 * 409 once it is closed or answered differently). The answer and everything that follows from it
 * commit together. Repeating the answer already given changes nothing and returns the proposal as
 * it is now — also after it was confirmed.
 */
export function answerProposal(app: AppContext, userId: string, proposalId: number, input: unknown): ProposalAnswerResponse {
  const raw = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).answer : undefined;
  if (raw !== 'accept' && raw !== 'decline') throw validationError({ answer: '동의 또는 거절을 선택해 주세요.' });
  const answer = STORED_ANSWER[raw];
  transaction(app.db, () => {
    const before = getProposal(app, proposalId);
    const me = before.members.find((m) => m.userId === userId);
    if (!me) throw forbidden('본인이 포함된 제안에만 응답할 수 있습니다.');
    // The same answer sent again after it already closed the proposal: nothing is left to do.
    if (before.status !== 'pending' && me.answer === answer) return;
    const proposal = recordAnswer(app, proposalId, userId, answer);
    if (answer === 'declined') declined(app, proposal, userId);
    else if (proposal.members.every((m) => m.answer === 'accepted')) confirm(app, proposal);
  });
  return { proposal: toCard(app, proposalView(app, userId, proposalId)) };
}
