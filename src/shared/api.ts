// JSON shapes exchanged between the HTTP API and the client.
import type {
  CategoryId,
  DistrictId,
  Gender,
  GenderMix,
  LedgerEntryType,
  LoginProvider,
  MatchFormat,
  MeetingStatus,
  RefundStatus,
  RegionId,
  RequestStatus,
  SkillLevel,
  WaitingReason,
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

// ---------- Matching (FR-03, FR-04, FR-05) ----------

/** One availability window as entered: Seoul date "YYYY-MM-DD" and times "HH:MM". */
export interface WindowInput {
  date: string;
  start: string;
  end: string;
}

/** The condition form (FR-04). Offline-only fields are null for online requests. */
export interface MatchConditionsInput {
  format: MatchFormat;
  category: CategoryId;
  windows: WindowInput[];
  /** Acceptable age range of the other members. */
  ageMin: number;
  ageMax: number;
  ageRequired: boolean;
  genderMix: GenderMix;
  genderRequired: boolean;
  sizeMin: number;
  sizeMax: number;
  /** Own 숙련도 for the category (1–4). */
  skill: SkillLevel;
  skillRequired: boolean;
  departure: DistrictId | null;
  maxTravelMinutes: number | null;
  /** Per-person extra cost cap in KRW. */
  maxExtraCostKrw: number | null;
}

export interface MatchRegistrationInput extends MatchConditionsInput {
  /** The user ticked the consent box under the summary. */
  consent: boolean;
}

/** Stored, validated conditions; windows are ISO 8601 UTC instants. */
export interface MatchConditions extends Omit<MatchConditionsInput, 'windows'> {
  windows: { start: string; end: string }[];
}

/** What the user agreed to when joining the queue (or when confirming a suggested change). */
export interface ConsentSnapshot {
  consentedAt: string;
  escrowTokens: number;
  /** The summary lines exactly as shown above the consent box. */
  terms: string[];
}

export type SuggestionKind = 'time' | 'size' | 'travel' | 'cost' | 'age' | 'gender' | 'skill';

/** A single-condition change that would form a group with the current pool. Applied only after confirmation. */
export interface MatchSuggestion {
  id: string;
  kind: SuggestionKind;
  /** Korean description of the change. */
  label: string;
  /** Size of the group the change would form now. */
  groupSize: number;
  /** The conditions after the change, for the confirmation summary. */
  conditions: MatchConditions;
}

export interface WaitingInfo {
  /** Null while a group is possible and the matching job has not run yet. */
  reason: WaitingReason | null;
  /** Waiting users compatible with this request, including its owner. */
  compatible: number;
  /** The request's minimum group size. */
  needed: number;
  suggestions: MatchSuggestion[];
}

export interface VenueView {
  id: string;
  name: string;
  district: DistrictId;
  costKrw: number;
}

export interface MeetingMemberView {
  punctuality?: number;
  attended?: number;
  noShow?: number;
  nickname: string;
  skill: number;
  manner: number;
  /** "20대 후반" — never the birth year. */
  ageBand: string;
  /** 샘플 이동시간 to the venue (offline). */
  travelMinutes: number | null;
  team: 1 | 2 | null;
  isMe: boolean;
}

/** Why the group was chosen, built only from computed values. */
export interface MatchReasons {
  commonTime: { windowStart: string; windowEnd: string; start: string; end: string; minutes: number };
  travel: { nickname: string; minutes: number }[] | null;
  skill: { min: number; max: number; spread: number };
  averageManner: number;
  teams: { sums: [number, number]; diff: number } | null;
  score: number;
}

export interface MeetingView {
  aiSummary?: { body: string; source: string; label: string; reason: string | null } | null;
  id: string;
  status: MeetingStatus;
  category: CategoryId;
  startsAt: string;
  endsAt: string;
  venue: VenueView | null;
  members: MeetingMemberView[];
  reasons: MatchReasons;
  escrow: { amount: number; held: boolean };
}

export interface MatchRequestView {
  id: number;
  status: RequestStatus;
  category: CategoryId;
  conditions: MatchConditions;
  consent: ConsentSnapshot;
  createdAt: string;
  /** For `waiting` requests. */
  waiting: WaitingInfo | null;
  /** For `matched` requests. */
  meeting: MeetingView | null;
  /** The latest group attempt that failed because a member's escrow could not be held. */
  escrowFailure: { meetingId: string; mine: boolean; missing: number | null } | null;
}

export interface MatchRequestsResponse {
  /** Newest first. */
  requests: MatchRequestView[];
  /** A matching run is queued or running; the client keeps refreshing. */
  matchingPending: boolean;
}

export interface MatchRequestResponse {
  request: MatchRequestView;
}

/** Settings and defaults for the condition form. */
export interface MatchOptions {
  escrowTokens: number;
  tokenPriceKrw: number;
  freeCancellationHours: number;
  noShowPenaltyPoints: number;
  meetingMinutes: Record<CategoryId, number>;
  limits: {
    sizeMin: number;
    sizeMax: number;
    ageMin: number;
    ageMax: number;
    travelMax: number;
    costMax: number;
    windowsMax: number;
  };
  /** Today in Asia/Seoul by the demo clock ("YYYY-MM-DD"): the earliest selectable date. */
  today: string;
  /** Form defaults per category for the logged-in user. */
  defaults: Record<CategoryId, MatchConditionsInput>;
  available: number;
}

// ---------- Chat, notifications and the realtime socket (FR-06, FR-07, NFR-02) ----------

/** A room member as other members see them: 닉네임, 숙련도, manner rating and age band only. */
export interface ChatMemberView {
  nickname: string;
  skill: number;
  manner: number;
  ageBand: string;
}

export type ChatMessageKind = 'member' | 'bot';

export interface ChatMessageView {
  /** Server-assigned order inside the room (1, 2, 3, …). */
  seq: number;
  kind: ChatMessageKind;
  /** Sender's nickname; null for the AI manager bot. */
  sender: string | null;
  /** Sent by the viewer. */
  mine: boolean;
  body: string;
  /** Source labels shown with the message, e.g. "준비된 문장", "샘플 기상정보". */
  labels: string[];
  createdAt: string;
}

/** The header summary of a room: 종목, 일시, 장소 or 온라인, 인원, 예치 상태. */
export interface ChatRoomSummary {
  id: string;
  category: CategoryId;
  meetingStatus: MeetingStatus;
  startsAt: string;
  endsAt: string;
  /** Null for an online meeting. */
  venue: { name: string; district: DistrictId } | null;
  memberCount: number;
  escrow: { amount: number; held: boolean };
}

export interface ChatRoomListItem extends ChatRoomSummary {
  lastMessage: ChatMessageView | null;
  unread: number;
}

export interface ChatRoomsResponse {
  /** Most recent activity first. */
  rooms: ChatRoomListItem[];
}

export interface ChatRoomResponse {
  room: ChatRoomSummary;
  members: ChatMemberView[];
  /** The whole history, oldest first. */
  messages: ChatMessageView[];
  lastReadSeq: number;
}

export interface ChatMembersResponse {
  members: ChatMemberView[];
}

export interface ChatMessagesResponse {
  messages: ChatMessageView[];
}

export interface ChatMessageResponse {
  message: ChatMessageView;
}

export interface ChatReadResponse {
  lastReadSeq: number;
}

/** One in-app notification (앱 안 알림, standing in for push). `type` is open: later tasks add event types. */
export interface NotificationView {
  id: number;
  type: string;
  title: string;
  body: string;
  /** In-app path to open, e.g. "/chat/m1". */
  link: string | null;
  createdAt: string;
  read: boolean;
}

export interface NotificationsResponse {
  /** Newest first. */
  notifications: NotificationView[];
  unread: number;
}

/** Frames the browser sends over the WebSocket at /api/ws. */
export type ClientFrame =
  /** Join a room's live feed; the reply carries every message after `afterSeq` (missed while away). */
  { type: 'subscribe'; roomId: string; afterSeq: number } | { type: 'unsubscribe'; roomId: string };

/** Frames the server pushes over the WebSocket. */
export type ServerFrame =
  | { type: 'subscribed'; roomId: string; messages: ChatMessageView[] }
  | { type: 'subscribe_denied'; roomId: string; code: string; message: string }
  | { type: 'message'; roomId: string; message: ChatMessageView }
  | { type: 'notification'; notification: NotificationView; unread: number }
  | { type: 'error'; code: string; message: string };
