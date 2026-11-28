// JSON shapes exchanged between the HTTP API and the client.
import type {
  CategoryId,
  DistrictId,
  Gender,
  GenderMix,
  LedgerEntryType,
  MatchFormat,
  MeetingStatus,
  RefundStatus,
  RegionId,
  RequestStatus,
  SelectableCategoryId,
  SkillLevel,
  TokenGrantKind,
  WorkType,
} from './domain.ts';
import type { CurrentRequestView } from './matching.ts';

/** 종목별 숙련도. Stored interests may still carry a category from before the pivot (read-only). */
export interface Interest {
  category: CategoryId;
  skill: SkillLevel;
}

/**
 * 주간 근무: the same hours on each listed weekday (0 = 일요일 … 6 = 토요일), Asia/Seoul "HH:MM".
 * `end` at or before `start` means the work ends on the next day.
 */
export interface DayWork {
  weekdays: number[];
  start: string;
  end: string;
}

/**
 * One shift of a 교대 근무표, keyed by the Seoul date it starts on ("YYYY-MM-DD"). `end` at or
 * before `start` means the shift ends on the next day (자정을 넘는 근무).
 */
export interface ShiftEntry {
  date: string;
  start: string;
  end: string;
  /** Free text such as "야간"; may be empty. */
  label: string;
}

/**
 * 근무 형태와 근무표. `dayWork` applies to 주간, `shifts` to 교대; both empty means no work time was
 * entered. The schedule is private: only its owner reads it, and matching uses it without ever
 * showing it to other members.
 */
export interface WorkSchedule {
  workType: WorkType;
  dayWork: DayWork | null;
  /** Ordered by date, then start. */
  shifts: ShiftEntry[];
}

/** What anyone may see of a user (login picker, operator lists): no birth year, no schedule, no balance. */
export interface PublicProfile {
  id: string;
  nickname: string;
  region: RegionId;
  district: DistrictId;
  featured: boolean;
  intro: string;
  interests: Interest[];
}

/** The owner's own profile (FR-01). */
export interface UserProfile extends PublicProfile {
  birthYear: number;
  gender: Gender;
  /** 출발지: travel time to a point is counted from here. */
  departure: DistrictId;
  work: WorkSchedule;
}

/** Editable fields of the profile screen (FR-01). The server validates every one. */
export interface ProfileInput {
  nickname: string;
  birthYear: number;
  gender: Gender;
  /** 주 활동 권역 and a 구·군 inside it. */
  region: RegionId;
  district: DistrictId;
  departure: DistrictId;
  /** 종목별 숙련도 of the selectable categories; replaces the stored selectable ones. */
  interests: { category: SelectableCategoryId; skill: SkillLevel }[];
  work: WorkSchedule;
}

export interface HealthResponse {
  ok: true;
  demoMode: boolean;
  /** Current demo time, ISO 8601 UTC. */
  now: string;
}

export interface SessionResponse {
  user: UserProfile;
  /** This session was switched to 운영자 mode from the demo control panel. */
  operator: boolean;
}

export interface PersonasResponse {
  personas: PublicProfile[];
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
  /**
   * Korean label of the entry as the wallet shows it: "가입 지급", "관리자 재지급", "예치", "반환",
   * "몰수", "보상", "정정", and for records from before the pivot "이전 모의 충전" / "이전 모의 환불".
   */
  label: string;
  amount: number;
  /** Change to this user's 사용 가능 / 예치 중 balances. */
  availableDelta: number;
  escrowDelta: number;
  meetingId: string | null;
  createdAt: string;
}

/** A mock refund recorded before the pivot. No new refund can be requested: demo tokens are not money. */
export interface RefundView {
  id: number;
  userId: string;
  amount: number;
  status: RefundStatus;
  requestedAt: string;
  resolvedAt: string | null;
}

/** The demo-token wallet (FR-02). Demo tokens only: no charge, no price, no cash refund. */
export interface WalletView {
  available: number;
  escrow: number;
  /** Tokens a new meeting escrows per member, from the policy. */
  escrowTokens: number;
  /** Tokens a new account receives once, from the policy. */
  signupGrant: number;
  /** Newest first. */
  history: WalletHistoryItem[];
  /** Mock refunds from before the pivot, newest first (read-only). */
  legacyRefunds: RefundView[];
}

export interface WalletResponse {
  wallet: WalletView;
}

/** One demo-token grant. `operatorId` is the 처리자 of a 관리자 재지급; null for a 가입 지급. */
export interface TokenGrantView {
  id: number;
  userId: string;
  nickname: string;
  kind: TokenGrantKind;
  amount: number;
  reason: string;
  operatorId: string | null;
  createdAt: string;
}

/** 관리자 재지급 request (operator session, DEMO_MODE on). The same `idempotencyKey` is processed once. */
export interface TokenGrantInput {
  userId: string;
  /** A positive whole number of tokens. */
  amount: number;
  reason: string;
  idempotencyKey: string;
}

export interface TokenGrantResponse {
  grant: TokenGrantView;
  /** The recipient's balances after the grant. */
  balances: { available: number; escrow: number };
}

/** Operator view of grants: the form's default amount and the recorded grants, newest first. */
export interface TokenGrantsResponse {
  defaultAmount: number;
  grants: TokenGrantView[];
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

// ---------- Match requests ----------
// The intake and view types of current requests (조건 탐색형·일정 고정형) are in ./matching.ts.

/** Conditions of a request stored before the pivot (the old condition form), shown read-only. */
export interface LegacyRequestConditions {
  format: MatchFormat;
  category: CategoryId;
  /** ISO 8601 UTC instants. */
  windows: { start: string; end: string }[];
  ageMin: number;
  ageMax: number;
  ageRequired: boolean;
  genderMix: GenderMix;
  genderRequired: boolean;
  sizeMin: number;
  sizeMax: number;
  skill: SkillLevel;
  skillRequired: boolean;
  /** Null for an online request. */
  departure: DistrictId | null;
  maxTravelMinutes: number | null;
  /** Per-person extra cost cap in KRW. */
  maxExtraCostKrw: number | null;
}

/** What the user confirmed when joining the queue. */
export interface ConsentSnapshot {
  consentedAt: string;
  escrowTokens: number;
  /** The summary lines exactly as confirmed. */
  terms: string[];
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

/** A request stored before the pivot (이전 기록): listed read-only with its legacy meeting. */
export interface LegacyRequestView {
  id: number;
  kind: 'legacy';
  status: RequestStatus;
  category: CategoryId;
  conditions: LegacyRequestConditions;
  consent: ConsentSnapshot;
  createdAt: string;
  /** Nothing diagnoses a legacy request. */
  waiting: null;
  /** For `matched` requests. */
  meeting: MeetingView | null;
  /** The latest group attempt that failed because a member's escrow could not be held. */
  escrowFailure: { meetingId: string; mine: boolean; missing: number | null } | null;
}

/** A current request carries the new conditions; a record from before the pivot keeps the legacy ones. */
export type MatchRequestView = CurrentRequestView | LegacyRequestView;

export interface MatchRequestsResponse {
  /** Newest first. */
  requests: MatchRequestView[];
  /** A matching run is queued or running; the client keeps refreshing. */
  matchingPending: boolean;
}

export interface MatchRequestResponse {
  request: MatchRequestView;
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
