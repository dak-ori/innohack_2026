// JSON shapes exchanged between the HTTP API and the client.
import type {
  CategoryId,
  DistrictId,
  Gender,
  LedgerEntryType,
  LoginProvider,
  RefundStatus,
  RegionId,
  SkillLevel,
} from './domain.ts';

export interface Interest {
  category: CategoryId;
  skill: SkillLevel;
}

export interface UserProfile {
  id: string;
  nickname: string;
  birthYear: number;
  gender: Gender;
  region: RegionId;
  district: DistrictId;
  featured: boolean;
  intro: string;
  interests: Interest[];
}

/** Editable fields of the profile screen (FR-01). */
export interface ProfileInput {
  nickname: string;
  birthYear: number;
  gender: Gender;
  region: RegionId;
  district: DistrictId;
}

export interface HealthResponse {
  ok: true;
  demoMode: boolean;
  /** Current demo time, ISO 8601 UTC. */
  now: string;
}

export interface SessionResponse {
  user: UserProfile;
  provider: LoginProvider | null;
}

export interface ClockState {
  now: string;
  offsetMs: number;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    /** Field name → Korean validation message. */
    fields?: Record<string, string>;
  };
}

/** One append-only token ledger entry. `from`/`to` are account ids; null is outside the ledger (top-up source, refund destination). */
export interface LedgerEntry {
  id: number;
  type: LedgerEntryType;
  amount: number;
  from: string | null;
  to: string | null;
  userId: string | null;
  meetingId: string | null;
  /** For a `correction`: the entry it undoes. */
  correctsEntryId: number | null;
  createdAt: string;
}

/** Result of a ledger operation; a repeated idempotency key returns this original value. */
export interface LedgerResult {
  entries: LedgerEntry[];
}

export interface WalletHistoryItem {
  id: number;
  type: LedgerEntryType;
  amount: number;
  /** Change to this user's 사용 가능 / 예치 중 balances. */
  availableDelta: number;
  escrowDelta: number;
  meetingId: string | null;
  createdAt: string;
}

export interface RefundView {
  id: number;
  userId: string;
  amount: number;
  status: RefundStatus;
  requestedAt: string;
  resolvedAt: string | null;
}

export interface TopUpPackage {
  tokens: number;
  priceKrw: number;
}

export interface WalletView {
  available: number;
  escrow: number;
  /** min(available, top-ups − refunds − forfeits); reward tokens are never refundable. */
  refundable: number;
  tokenPriceKrw: number;
  packages: TopUpPackage[];
  /** Newest first. */
  history: WalletHistoryItem[];
  /** Newest first. */
  refunds: RefundView[];
}

export interface WalletResponse {
  wallet: WalletView;
}

export interface TopUpResponse extends WalletResponse {
  result: LedgerResult;
}

export interface RefundResponse extends WalletResponse {
  refund: RefundView;
}

export interface LedgerVerification {
  ok: boolean;
  /** Korean description of the first discrepancy, or null when consistent. */
  discrepancy: string | null;
  totals: {
    available: number;
    escrow: number;
    pools: number;
    /** The "미배분" system account. */
    unallocated: number;
    /** Net of corrections. */
    topups: number;
    refunds: number;
  };
  entries: number;
}

export interface DemoLedgerResponse {
  verification: LedgerVerification;
  /** Refunds waiting for the mock processor, oldest first. */
  pendingRefunds: (RefundView & { nickname: string })[];
}
