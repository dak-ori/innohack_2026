// Policy settings: every product rule value lives here with its documented default.
// Call sites read these names (through `app.policy`); never repeat the literal values elsewhere.
//
// CURRENT_POLICY is the current version, applied to meetings confirmed from now on. A confirmed meeting
// stores `meetingPolicy(...)` (its version and numbers), and attendance, cancellation and
// settlement read that stored snapshot — a later change here never rewrites a confirmed meeting.
// LEGACY_POLICY holds the values of version 1, for meetings confirmed before the pivot.
//
// The weather numbers are 시연용 적합도 기준: arbitrary demo rules, not an official activity
// permission or a safety guarantee. The UI must label them so.
import type { MarineCategoryId, SkillTier } from '../shared/domain.ts';

/** Version stored on meetings confirmed under CURRENT_POLICY. Version 1 is LEGACY_POLICY. */
export const POLICY_VERSION = 2;

/** 파고(m)·풍속(m/s) 상한. A value equal to the limit passes; above it the candidate is excluded. */
export interface WeatherLimit {
  waveHeightM: number;
  windSpeedMs: number;
}

export const CURRENT_POLICY = {
  version: POLICY_VERSION,

  /** Demo tokens (no payment exists). */
  tokens: {
    /** Granted once per new account, through the ledger. Existing accounts get no top-up. */
    signupGrant: 100,
    /** Default amount on the operator's 관리자 재지급 form; never granted automatically. */
    adminGrantDefault: 100,
    /** Escrowed from every member when a group is confirmed (종목 공통). */
    escrow: 10,
  },

  /** Free cancellation until this many hours before the start (unchanged personal-cancel rule). */
  freeCancellationHours: 24,

  noShow: {
    /** Share of the forfeited tokens paid to attendees, split equally in whole tokens. The rest is 미배분. */
    rewardRate: 0.5,
    /** Manner points deducted per confirmed no-show. */
    penaltyPoints: 0.5,
    /** 매칭 제한: days from the no-show's confirmation. Several no-shows: the latest end applies. */
    restrictionDays: 7,
  },

  /** 매너 점수: starts at `initial`, stays inside min–max. */
  manner: { initial: 3.0, min: 1.0, max: 5.0 },

  /**
   * QR 출석: from `beforeMinutes` before the start through `afterMinutes` after it, both ends
   * included. Past that, absentees are confirmed no-shows and the meeting can settle.
   * GPS is off by default; when a meeting enables it the radius applies.
   */
  attendance: { beforeMinutes: 30, afterMinutes: 15, gpsEnabled: false, radiusMeters: 200 },

  /** 상호 평가: open from the scheduled end (and settlement) for this many days; 1–5 each. */
  ratingDays: 7,

  matching: {
    /** 희망 기간: default span and the longest accepted span, in days from today. */
    searchDays: { default: 7, max: 14 },
    /** Candidate start times are this many minutes apart. */
    slotMinutes: 60,
    /** 인원: default and accepted range; 야구 defaults to two. */
    size: { default: 3, baseballDefault: 2, min: 2, max: 6 },
    /** Activity duration per 조건 탐색형 category. 야구 uses the game's own times. */
    activityMinutes: { fishing: 180, surfing: 120, sup: 120, scuba: 120 } satisfies Record<MarineCategoryId, number>,
    /** 최대 편도 이동시간: default and the largest a user may set. */
    travelMinutes: { default: 90, max: 180 },
    /** 종합 점수: each term is normalized to 0–100 before the weighted sum. */
    weights: { condition: 0.25, skillBalance: 0.15, travel: 0.15, schedule: 0.15, activity: 0.3 },
    /** A candidate needs at least this 활동 가능 점수 (of 100). */
    activityMinScore: 60,
    /** A group proposal waits this long for every member's answer before it lapses. */
    proposalHours: 12,
  },

  /** 시연용 적합도 기준 (demo assumptions; see the header). */
  weather: {
    limits: {
      fishing: { beginner: { waveHeightM: 1.0, windSpeedMs: 6 }, other: { waveHeightM: 1.5, windSpeedMs: 8 } },
      surfing: { beginner: { waveHeightM: 1.2, windSpeedMs: 6 }, other: { waveHeightM: 2.0, windSpeedMs: 8 } },
      sup: { beginner: { waveHeightM: 0.5, windSpeedMs: 4 }, other: { waveHeightM: 0.8, windSpeedMs: 6 } },
      scuba: { beginner: { waveHeightM: 0.8, windSpeedMs: 5 }, other: { waveHeightM: 1.2, windSpeedMs: 7 } },
    } satisfies Record<MarineCategoryId, Record<SkillTier, WeatherLimit>>,
    /** 해양 종목: a 강수확률 at or above this is unfit. */
    rainBlockPercent: 70,
    /** 활동 가능 점수 = 파고 40% + 풍속 30% + 강수 20% + 제공기관 활동 지수 10% (renormalized when the index is missing). */
    scoreWeights: { wave: 0.4, wind: 0.3, rain: 0.2, index: 0.1 },
    /** 서핑 파고 적합도 is 100 at this height and falls linearly away from it. */
    surfingTargetWaveM: { beginner: 0.8, other: 1.2 } satisfies Record<SkillTier, number>,
    /** 야구 우천 위험: below `medium` 낮음, below `high` 보통, otherwise 높음. Never cancels a game by itself. */
    baseballRainRisk: { medium: 40, high: 70 },
    /** 수집 배치 간격. */
    collectMinutes: 30,
    /** A reading is fresh for this long after it was fetched. */
    cacheTtlMinutes: 30,
    /** When the provider fails, the last reading may stand in for up to this long after it was fetched. */
    staleCacheHours: 6,
    /** 모임별 재판정: this many hours before the start. Meetings confirmed later are checked at once. */
    recheckHoursBefore: [24, 3],
    /** Version of these rules, stored with every assessment. */
    rulesVersion: 1,
  },

  /** Members-only chat. */
  chat: {
    /** Longest accepted chat message, in characters. */
    maxMessageLength: 1000,
  },
  /** In-app notifications (앱 안 알림, standing in for push). */
  notifications: {
    /** Newest notifications returned by the 알림함 list. */
    listLimit: 50,
  },
} as const;

export type Policy = typeof CURRENT_POLICY;

/**
 * The numbers a confirmed meeting keeps for its whole life (`meetings.policy`, JSON). Everything
 * that happens to the meeting afterwards — attendance, cancellation, settlement, ratings — reads
 * this snapshot, not CURRENT_POLICY.
 */
export interface MeetingPolicy {
  version: number;
  escrowTokens: number;
  freeCancellationHours: number;
  rewardRate: number;
  penaltyPoints: number;
  restrictionDays: number;
  attendance: { beforeMinutes: number; afterMinutes: number; gpsEnabled: boolean; radiusMeters: number };
  ratingDays: number;
}

/** The snapshot stored on a meeting confirmed under `policy`. */
export function meetingPolicy(policy: Policy): MeetingPolicy {
  return {
    version: policy.version,
    escrowTokens: policy.tokens.escrow,
    freeCancellationHours: policy.freeCancellationHours,
    rewardRate: policy.noShow.rewardRate,
    penaltyPoints: policy.noShow.penaltyPoints,
    restrictionDays: policy.noShow.restrictionDays,
    attendance: { ...policy.attendance },
    ratingDays: policy.ratingDays,
  };
}

/**
 * Version 1: the rules meetings confirmed before the pivot agreed to (`meetings.policy_version = 1`,
 * no stored snapshot; their escrow is `meetings.escrow_amount`). They are settled under these
 * values, never under CURRENT_POLICY: two-factor check-in, a 24-hour objection window after the scheduled
 * end, the whole forfeited pool shared among attendees, and escrow returned when everyone is absent.
 */
export const LEGACY_POLICY = {
  version: 1,
  freeCancellationHours: 24,
  noShowPenaltyPoints: 0.5,
  newUserMannerRating: 3.0,
  attendance: { beforeMinutes: 30, afterMinutes: 15, radiusMeters: 200, onlineFraction: 0.5 },
  confirmationHours: 24,
  ratingDays: 7,
} as const;

/**
 * TEMPORARY (removed by the t01 cutover): the settings object of the pre-pivot matching pipeline,
 * kept only so that pipeline keeps running until it is retired. New code never reads it.
 */
export const POLICY = {
  /** Display price of one token in KRW. Tokens are integers; nothing is ever charged (모의 충전). */
  tokenPriceKrw: 1000,
  /** Mock top-up packages offered by the wallet, in tokens. */
  topupPackages: [10, 30, 50],
  /** Tokens escrowed from every member the moment a group forms. */
  escrowTokens: 6,
  /** Free cancellation until this many hours before the start (shown in the consent terms). */
  freeCancellationHours: 24,
  /** Manner points deducted per confirmed no-show (shown in the consent terms). */
  noShowPenaltyPoints: 0.5,
  /** Effective manner rating of a user with no ratings. */
  newUserMannerRating: 3.0,
  attendance: { beforeMinutes: 30, afterMinutes: 15, radiusMeters: 200, onlineFraction: 0.5 },
  confirmationHours: 24,
  ratingDays: 7,

  /** Members-only chat (FR-06, FR-07). */
  chat: {
    /** Longest accepted chat message, in characters. */
    maxMessageLength: 1000,
    /** Alternative venues the AI manager lists next to the assigned one. */
    venueAlternatives: 2,
  },
  /** In-app notifications (앱 안 알림, standing in for push). */
  notifications: {
    /** Newest notifications returned by the 알림함 list. */
    listLimit: 50,
  },

  /** Matching engine settings (FR-04, FR-05). */
  matching: {
    /** Meeting duration per category; a common window must be at least this long. */
    meetingMinutes: { futsal: 120, running: 60, surfing: 120, boardgame: 120, 'online-study': 90 },
    /** Group score weights (normalized over the components that apply; `travel` only for offline groups). */
    weights: { skill: 0.3, manner: 0.2, punctuality: 0.1, travel: 0.2, age: 0.1, time: 0.1, gender: 0.1 },
    /** Best compatible candidates considered per request, which bounds the group search. */
    candidateLimit: 12,
    /** Worst-case travel at which the travel score reaches 0. */
    travelScoreMinutes: 120,
    /** Years outside a member's preferred age range at which the age score reaches 0. */
    ageScoreYears: 10,
    /** Accepted ranges of the condition form. */
    limits: {
      sizeMin: 2,
      sizeMax: 10,
      ageMin: 14,
      ageMax: 80,
      travelMax: 180,
      costMax: 200_000,
      windowsMax: 5,
      daysAhead: 30,
    },
    /** Condition form defaults; the seeded waiting pool is built from the same values. */
    defaults: {
      /** Days after today (Asia/Seoul) of the default availability window. */
      dayOffset: 1,
      windowStart: '10:00',
      windowEnd: '14:00',
      ageMin: 20,
      ageMax: 49,
      sizeMin: 4,
      sizeMax: 4,
      /** Own 숙련도 when the profile has none for the category. */
      skill: 2,
      maxTravelMinutes: 60,
      /** Per-person extra-cost cap per category (online meetings have no extra cost). */
      maxExtraCostKrw: { futsal: 10_000, running: 5_000, surfing: 40_000, boardgame: 10_000, 'online-study': 0 },
    },
  },
} as const;
