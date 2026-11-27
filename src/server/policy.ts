// Policy settings: every product rule value lives here with its documented default.
// Call sites read these names; never repeat the literal values elsewhere.
export const POLICY = {
  /** Display price of one token in KRW. Tokens are integers; nothing is ever charged (모의 충전). */
  tokenPriceKrw: 1000,
  /** Mock top-up packages offered by the wallet, in tokens. */
  topupPackages: [10, 30, 50],
} as const;
