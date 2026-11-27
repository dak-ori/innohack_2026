import type { MeetingStatus, LedgerEntryType } from './domain.ts';
export interface SettlementView {
  status: MeetingStatus;
  confirmationEndsAt: string;
  cancellationDeadline: string;
  objections: {
    userId: string;
    nickname: string;
    body: string;
    ruling: string | null;
    note: string | null;
    ruledAt: string | null;
    confirmations: { userId: string; nickname: string }[];
  }[];
  corrections: { userId: string; tokensRestored: number; unreturned: number; note: string }[];
  entries: {
    id: number;
    type: LedgerEntryType;
    amount: number;
    userId: string | null;
    nickname: string | null;
    correctsEntryId: number | null;
  }[];
  unallocated: number;
}
export interface ReputationView {
  baseManner: number;
  punctuality: number;
  ratingCount: number;
  skillFit: number;
  manner: number;
  attended: number;
  noShow: number;
  penalties: {
    meetingId: string;
    reason: string;
    points: number;
    status: 'active' | 'reversed';
    createdAt: string;
    reversedAt: string | null;
  }[];
}
