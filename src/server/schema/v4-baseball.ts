// Schema slot of t06: SQL appended to the database by the v4-baseball migration (see ../db.ts).
// Additive only: CREATE TABLE / CREATE INDEX / ALTER TABLE ... ADD COLUMN. Never change data other
// tasks own.
export const sql = `
  -- 야구 경기 일정 (일정 고정형). Written only by services/baseball.ts from the schedule source
  -- (baseball-games.ts); a 일정 고정형 request and its meeting name a game by id (meetings.game_id).
  CREATE TABLE baseball_games (
    id TEXT PRIMARY KEY,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    stadium_id TEXT NOT NULL REFERENCES venues(id),
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'rainout')),
    -- 1: 합성 데이터 (an invented game, shown with its label everywhere). 0: from a real schedule source.
    synthetic INTEGER NOT NULL CHECK (synthetic IN (0, 1)),
    -- 구장 강수확률(%) given by the schedule source, or NULL. Shown as 우천 위험; it cancels nothing.
    precip_prob_pct INTEGER CHECK (precip_prob_pct BETWEEN 0 AND 100),
    -- 우천취소: the announcement the operator entered (출처), the operator (처리자) and when.
    -- All three are set together with status 'rainout' and never otherwise.
    rainout_source TEXT,
    rainout_operator_id TEXT,
    rainout_at TEXT,
    CHECK (ends_at > starts_at),
    CHECK ((status = 'rainout') = (rainout_source IS NOT NULL)),
    CHECK ((status = 'rainout') = (rainout_operator_id IS NOT NULL)),
    CHECK ((status = 'rainout') = (rainout_at IS NOT NULL))
  );
`;
