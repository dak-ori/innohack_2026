// Match requests, group proposals and the facts behind a match, as exchanged with the client.
// 조건 탐색형 (낚시·서핑·SUP·스쿠버): the engine picks the date and the point.
// 일정 고정형 (야구): the game fixes both; only the 응원 구역 and the group size are matched.
import type {
  BaseballZone,
  DistrictId,
  FishingTrait,
  MarineCategoryId,
  RequestStatus,
  SelectableCategoryId,
  SkillLevel,
  WaitingReason,
  WorkType,
} from './domain.ts';
import type { BaseballGameView } from './baseball.ts';
import type { ActivityAssessment, TravelEstimate } from './marine.ts';

/** 조건 탐색형 conditions as stored (`match_requests.conditions`, kind 'conditional'). */
export interface ConditionalConditions {
  kind: 'conditional';
  category: MarineCategoryId;
  /** 희망 기간: Seoul dates "YYYY-MM-DD", both included. */
  period: { from: string; to: string };
  /** Hours of the day the activity may take place in ("HH:MM"), e.g. 오전 06:00–12:00; null for any time. */
  timeBand: { start: string; end: string } | null;
  /** Own declared 숙련도 for the category. */
  skill: SkillLevel;
  sizeMin: number;
  sizeMax: number;
  departure: DistrictId;
  /** 최대 편도 이동시간. */
  maxTravelMinutes: number;
  /** 근무 형태 confirmed with the request; the schedule itself stays in the owner's profile. */
  workType: WorkType;
  /** 낚시: preferred 장소 특성, or null. A preference, not a filter. */
  fishingTrait: FishingTrait | null;
  /** A point the user asked for by name, or null. A preference, not a filter. */
  preferredPlaceId: string | null;
}

/** 일정 고정형 conditions as stored (kind 'fixed'). */
export interface FixedConditions {
  kind: 'fixed';
  category: 'baseball';
  gameId: string;
  zone: BaseballZone;
  sizeMin: number;
  sizeMax: number;
}

export type MatchConditions = ConditionalConditions | FixedConditions;

/** The five terms of the 종합 점수, each 0–100, and their weighted sum. */
export interface MatchScore {
  condition: number;
  skillBalance: number;
  travel: number;
  schedule: number;
  activity: number;
  total: number;
}

/**
 * The computed facts behind a 조건 탐색형 match (`reasons` of a proposal and of its meeting). These
 * are the source of truth; any generated sentence only explains them.
 */
export interface ConditionalMatchFacts {
  kind: 'conditional';
  score: MatchScore;
  /** 근무표 가용 시간 요약 per member: free from/until around the activity, never the schedule itself. */
  availability: { nickname: string; freeFrom: string | null; freeUntil: string | null }[];
  travel: (Pick<TravelEstimate, 'minutes' | 'origin' | 'provider' | 'fetchedAt'> & { nickname: string })[];
  skill: { min: number; max: number; spread: number };
  /** 기상 근거: the assessment of the group's lowest 숙련도 tier, with its sources and times. */
  assessment: ActivityAssessment;
}

/** The facts behind a 일정 고정형 match. */
export interface FixedMatchFacts {
  kind: 'fixed';
  gameId: string;
  zone: BaseballZone;
}

export type MatchFacts = ConditionalMatchFacts | FixedMatchFacts;

/**
 * '초보 적합': the group's 기상 판정 was made under the 초보 limits and passed as a whole — every
 * limit (파고·풍속·강수), no provider alert and the minimum 활동 가능 점수. Never read it off the
 * 파고 alone. 시연용 적합도 기준: not an official permission or a safety guarantee.
 */
export const isBeginnerFit = (facts: ConditionalMatchFacts): boolean =>
  facts.assessment.tier === 'beginner' && facts.assessment.verdict === 'eligible';

/**
 * Why a 조건 탐색형 request still waits, with the counts behind the reason. The engine never
 * relaxes a condition by itself; the owner decides what to change.
 */
export interface WaitingDiagnosis {
  /** Null while a group can be formed right now (the matching run has not happened yet). */
  reason: WaitingReason | null;
  /** The request's minimum group size. */
  needed: number;
  /** Waiting requests of the same 종목 whose 인원 조건 can share a group with this one, itself included. */
  compatible: number;
  /**
   * How many (시작 시각, 포인트) candidates inside the 희망 기간 keep a whole group through each
   * successive check; the reason is the first check left with none.
   */
  candidates: {
    /** Everyone is free for the activity itself (희망 기간·시간대·근무·기존 일정). */
    free: number;
    /** …and has a travel estimate to the point. */
    travelKnown: number;
    /** …within their 최대 편도 이동시간. */
    inRange: number;
    /** …and the round trip stays clear of work and existing plans. */
    tripFree: number;
    /** …and the point has a valid 해양·기상 판정 for that time. */
    assessed: number;
    /** …and the 판정 passes for the group's lowest 숙련도 tier. */
    eligible: number;
  };
}

// ---------- Group proposals ----------

/**
 * A group proposal waits for every member's answer (`pending`), became a meeting (`confirmed`), or
 * was released: a member declined (`declined`), the answer time ran out (`expired`), or it stopped
 * being valid — the weather or a member's eligibility changed (`invalidated`). A released proposal
 * returns its members' requests to the queue at their original place.
 */
export const PROPOSAL_STATUSES = [
  { id: 'pending', label: '응답 대기' },
  { id: 'confirmed', label: '확정' },
  { id: 'declined', label: '거절로 취소' },
  { id: 'expired', label: '응답 기한 만료' },
  { id: 'invalidated', label: '조건 변경으로 무효' },
] as const;

export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number]['id'];

export const PROPOSAL_ANSWERS = [
  { id: 'pending', label: '응답 전' },
  { id: 'accepted', label: '동의' },
  { id: 'declined', label: '거절' },
] as const;

export type ProposalAnswer = (typeof PROPOSAL_ANSWERS)[number]['id'];

export const proposalStatusLabel = (id: ProposalStatus): string =>
  PROPOSAL_STATUSES.find((s) => s.id === id)?.label ?? id;
export const proposalAnswerLabel = (id: ProposalAnswer): string =>
  PROPOSAL_ANSWERS.find((a) => a.id === id)?.label ?? id;

/** A proposal member as the other members see them: no schedule, no contact details. */
export interface ProposalMemberView {
  nickname: string;
  /** Declared 숙련도 for the category. */
  skill: SkillLevel;
  /** One-way travel time to the place, or null when it does not apply. */
  travelMinutes: number | null;
  answer: ProposalAnswer;
  isMe: boolean;
}

/** A group proposal as one of its members sees it. */
export interface ProposalView {
  id: number;
  kind: 'conditional' | 'fixed';
  category: SelectableCategoryId;
  status: ProposalStatus;
  place: { id: string; name: string; district: DistrictId; meetingPoint: string | null };
  startsAt: string;
  endsAt: string;
  /** 일정 고정형 (야구) only. */
  gameId: string | null;
  zone: BaseballZone | null;
  /** In registration order. */
  members: ProposalMemberView[];
  /** The computed facts behind the proposal. */
  facts: MatchFacts;
  /** The viewer's own request in this proposal and their answer. */
  requestId: number;
  myAnswer: ProposalAnswer;
  createdAt: string;
  /** Unanswered at this time, the proposal lapses. */
  expiresAt: string;
  /** The meeting a confirmed proposal became. */
  meetingId: string | null;
}

// ---------- Intake: 조건 입력 → 확인 → 대기열 등록 ----------

/** How the conditions were entered: 직접 입력, or 자연어를 AI가 정리한 뒤 사용자가 확인. */
export type RequestSource = 'form' | 'ai';

/** What the confirmation form sends. 근무 형태 is not sent: it is read from the owner's profile. */
export type ConditionalConditionsInput = Omit<ConditionalConditions, 'workType'>;
export type MatchConditionsInput = ConditionalConditionsInput | FixedConditions;

/** Body of `POST /api/users/:id/match-requests`. Nothing is stored unless `confirmed` is true. */
export interface MatchRegistrationInput {
  conditions: MatchConditionsInput;
  source: RequestSource;
  confirmed: true;
}

/**
 * What the AI read out of a sentence, after the server checked every value against its own
 * vocabulary. A value the sentence does not determine is null — the server never fills one in.
 */
export interface MatchDraft {
  kind: 'conditional' | 'fixed' | null;
  category: SelectableCategoryId | null;
  period: { from: string | null; to: string | null };
  timeBand: { start: string; end: string } | null;
  skill: SkillLevel | null;
  sizeMin: number | null;
  sizeMax: number | null;
  departure: DistrictId | null;
  maxTravelMinutes: number | null;
  fishingTrait: FishingTrait | null;
  preferredPlaceId: string | null;
  gameId: string | null;
  zone: BaseballZone | null;
}

/**
 * Fields the user must still enter: the sentence did not determine them and nothing may stand in
 * for them (a 희망 기간 is never filled in for the user; 숙련도 only from the profile).
 */
export type DraftField = 'category' | 'period' | 'skill' | 'gameId' | 'zone';

export type ParseUnavailableReason = 'no_key' | 'timeout' | 'error' | 'invalid_output';

/** Answer of `POST /api/match/parse`. A draft is never a registration: nothing was stored. */
export type ParseResponse =
  | { status: 'parsed'; draft: MatchDraft; missing: DraftField[]; source: 'ai' }
  | { status: 'unavailable'; reason: ParseUnavailableReason; message: string };

/** A 활동 포인트 the form can offer as 희망 포인트. */
export interface PointOption {
  id: string;
  name: string;
  category: MarineCategoryId;
  district: DistrictId;
  trait: FishingTrait | null;
}

/** Answer of `GET /api/match/options`: what the condition form shows and starts from. */
export interface MatchOptions {
  /** Today in Asia/Seoul by the demo clock: the earliest date of a 희망 기간. */
  today: string;
  /** Tokens escrowed per member when a proposal is agreed to (nothing is held at registration). */
  escrowTokens: number;
  /** The user's available demo tokens. */
  available: number;
  /** End of the user's 매칭 제한, or null. While it lasts a registration is refused. */
  restrictedUntil: string | null;
  limits: { sizeMin: number; sizeMax: number; travelMin: number; travelMax: number; lastDate: string };
  defaults: {
    period: { from: string; to: string };
    timeBand: { start: string; end: string };
    size: number;
    baseballSize: number;
    maxTravelMinutes: number;
  };
  activityMinutes: Record<MarineCategoryId, number>;
  points: PointOption[];
  /** The 합성 야구 일정; each game carries its `syntheticLabel`. */
  games: BaseballGameView[];
  /** Defaults read from the user's profile. */
  profile: { departure: DistrictId; workType: WorkType; skills: Partial<Record<SelectableCategoryId, SkillLevel>> };
}

/** Why a request still waits, as its owner sees it. */
export interface WaitingView {
  /** Null while a group can be formed and only the next matching run is missing. */
  reason: WaitingReason | null;
  /** The request's minimum group size. */
  needed: number;
  /** Waiting requests that could share a group with this one, itself included. */
  compatible: number;
}

/** A 조건 탐색형 or 일정 고정형 request as its owner sees it. */
export interface CurrentRequestView {
  id: number;
  kind: 'conditional' | 'fixed';
  status: RequestStatus;
  category: SelectableCategoryId;
  source: RequestSource;
  conditions: MatchConditions;
  /** The conditions in words, as confirmed at registration. */
  summary: string[];
  createdAt: string;
  /** For `waiting` requests. */
  waiting: WaitingView | null;
  /** The pending proposal of a `proposed` request. */
  proposalId: number | null;
  /** The meeting of a `matched` request. */
  meetingId: string | null;
}

/** Answer of `POST /api/operator/matching/run`. */
export interface MatchingRunResponse {
  /** Proposals this run created. */
  created: number;
  proposalIds: number[];
}
