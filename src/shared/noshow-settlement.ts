// 노쇼 정산 of a current meeting (policy version 2), as `GET /api/meetings/:id/settlement` returns it
// to the meeting's members. Meetings from before the pivot keep `SettlementView` (settlement.ts).
import type { MeetingStatus } from './domain.ts';

/** `pending` until the member checks in or the attendance window closes. */
export type SettlementOutcome = 'pending' | 'attended' | 'no_show' | 'cancelled';

export interface SettlementMemberView {
  userId: string;
  nickname: string;
  outcome: SettlementOutcome;
  /** Escrow tokens returned to the member (출석·반환, or a cancellation). */
  returned: number;
  /** Escrow tokens the member forfeited as a no-show. */
  forfeited: number;
  /** Reward tokens the member received from the forfeited escrow. */
  reward: number;
}

export interface NoShowSettlementView {
  meetingId: string;
  status: MeetingStatus;
  /** 출석 마감: members who have not checked in strictly after this instant are no-shows. */
  attendanceClosesAt: string;
  settledAt: string | null;
  members: SettlementMemberView[];
  /** Forfeited tokens of this meeting left in the 미배분 account. */
  unallocated: number;
  /** End of the viewer's own 매칭 제한, or null when the viewer is not restricted. */
  restrictedUntil: string | null;
}
