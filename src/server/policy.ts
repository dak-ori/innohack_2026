// Policy settings: every product rule value lives here with its documented default.
// Call sites read these names; never repeat the literal values elsewhere.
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
