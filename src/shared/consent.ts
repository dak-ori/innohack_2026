// Consent and the current meeting as exchanged with the client: a group proposal with what a member
// needs to decide (map link data, the game, the deposit terms) and the overview of a meeting.
// Every number shown comes from the API (the current policy or the meeting's stored snapshot).
import type { BaseballGameView } from './baseball.ts';
import type {
  BaseballZone,
  CancelCause,
  CategoryId,
  DistrictId,
  MeetingKind,
  MeetingStatus,
  WeatherState,
} from './domain.ts';
import type { MatchFacts, MatchScore, ProposalView } from './matching.ts';

/** The numbers a member agrees to with the deposit: the policy snapshot a confirmed meeting stores. */
export interface DepositTerms {
  version: number;
  escrowTokens: number;
  freeCancellationHours: number;
  rewardRate: number;
  penaltyPoints: number;
  restrictionDays: number;
  attendance: { beforeMinutes: number; afterMinutes: number };
}

/** The deposit terms as Korean sentences, built only from the numbers the API sent. */
export const depositTermLines = (t: DepositTerms): string[] => [
  `모임이 확정되면 1인 ${t.escrowTokens} 데모 토큰을 예치합니다.`,
  `QR 출석(시작 ${t.attendance.beforeMinutes}분 전부터 시작 ${t.attendance.afterMinutes}분 후까지)이 확인되면 예치한 토큰을 전액 반환합니다.`,
  `노쇼로 확정되면 예치 토큰을 몰수하고 매너 ${t.penaltyPoints}점 감점과 ${t.restrictionDays}일 매칭 제한이 적용됩니다.`,
  `몰수된 토큰의 ${Math.round(t.rewardRate * 100)}%는 참석자에게 균등 보상하고 나머지는 미배분으로 기록합니다.`,
  `시작 ${t.freeCancellationHours}시간 전까지는 무료로 취소할 수 있습니다.`,
  '기상 취소·경기 우천취소는 전액 반환되며 노쇼·감점·매칭 제한이 없습니다.',
];

/** The five terms of the 종합 점수 in words. */
export const scoreLine = (s: MatchScore): string =>
  `종합 ${s.total}점 — 조건 일치 ${s.condition}점 · 숙련도 밸런스 ${s.skillBalance}점 · 이동시간 ${s.travel}점 · 근무표 겹침 ${s.schedule}점 · 활동 가능 점수 ${s.activity}점`;

/** A 포인트 or 구장 with its 집결지 and the public coordinates the map link is built from. */
export interface MeetingPlace {
  id: string;
  name: string;
  district: DistrictId;
  lat: number;
  lng: number;
  meetingPoint: string | null;
}

/** One proposal as its member sees it on the 매칭 screen. */
export interface ProposalCardView {
  proposal: ProposalView;
  place: MeetingPlace;
  /** 일정 고정형 (야구): the game with its 우천 위험. */
  game: BaseballGameView | null;
}

/** GET /api/users/:id/proposals */
export interface ProposalsResponse {
  /** The demo clock. */
  now: string;
  /** The viewer's available demo tokens. */
  available: number;
  /** The deposit terms of a meeting confirmed now (the current policy). */
  terms: DepositTerms;
  /** Proposals waiting for answers, then the most recent closed ones; newest first in each. */
  proposals: ProposalCardView[];
}

/** POST /api/users/:id/proposals/:proposalId/answer — body `{ answer: 'accept' | 'decline' }`. */
export interface ProposalAnswerResponse {
  proposal: ProposalCardView;
}

/** A meeting member as the other members may see them: never a schedule or a balance. */
export interface OverviewMember {
  nickname: string;
  skill: number;
  manner: number;
  travelMinutes: number | null;
  isMe: boolean;
}

/** GET /api/meetings/:id/overview — members only. */
export interface MeetingOverview {
  id: string;
  /** `legacy`: a meeting from before the pivot; it keeps its own screen. */
  kind: MeetingKind;
  category: CategoryId;
  status: MeetingStatus;
  startsAt: string;
  endsAt: string;
  /** Null for an online meeting from before the pivot. */
  place: MeetingPlace | null;
  members: OverviewMember[];
  /** The stored facts behind the match; null for a meeting from before the pivot. */
  facts: MatchFacts | null;
  /** The policy numbers stored at confirmation; null for a meeting from before the pivot. */
  terms: DepositTerms | null;
  /** The viewer's own escrow for this meeting, read from the ledger. */
  escrow: { amount: number; state: 'held' | 'returned' | 'forfeited' };
  cancel: { cause: CancelCause; detail: unknown; cancelledAt: string | null } | null;
  weatherState: WeatherState;
  /** 일정 고정형 (야구). */
  game: BaseballGameView | null;
  zone: BaseballZone | null;
}
