// Match requests, group proposals and the facts behind a match, as exchanged with the client.
// 조건 탐색형 (낚시·서핑·SUP·스쿠버): the engine picks the date and the point.
// 일정 고정형 (야구): the game fixes both; only the 응원 구역 and the group size are matched.
import type {
  BaseballZone,
  DistrictId,
  FishingTrait,
  MarineCategoryId,
  SkillLevel,
  WorkType,
} from './domain.ts';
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
