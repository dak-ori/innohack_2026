// Schema slot of t02: SQL appended to the database by the v4-marine-data migration (see ../db.ts).
// Additive only: CREATE TABLE / CREATE INDEX. Never change data other tasks own.
//
// Written only by src/server/services/marine-data.ts. A demo reset clears these tables like every
// other; the next collection batch fills them again. They are ordinary rowid tables, because
// `snapshotData` (../db.ts) reads every table in rowid order.
export const sql = `
  -- One provider value for one place, target hour and metric. The collection batch replaces a
  -- dataset's rows of the collected hours in one transaction, so a repeated or restarted batch
  -- leaves exactly one row per (place, target hour, metric, dataset). When a provider fails its
  -- rows stay as they were: fetched_at then shows how old the cache is.
  -- place_id is a venues.id. No foreign key: the batch only asks for places that exist, and the
  -- seed stays free to rewrite its own places.
  CREATE TABLE marine_readings (
    place_id TEXT NOT NULL,
    -- The hour the value is for (ISO instant on the hour).
    target_at TEXT NOT NULL,
    -- 'alert' is a provider-declared alert or control in force during the hour (text in 'alert').
    metric TEXT NOT NULL CHECK (metric IN ('waveHeightM', 'windSpeedMs', 'precipProbPct', 'activityIndex', 'alert')),
    dataset TEXT NOT NULL,
    dataset_label TEXT NOT NULL,
    provider TEXT NOT NULL,
    -- 'fixed': 합성 데이터 of 'scenario'. 'live': a connected real provider.
    origin TEXT NOT NULL CHECK (origin IN ('live', 'fixed')),
    scenario TEXT,
    -- Order of the dataset inside its provider: the lower one wins when two carry the same metric.
    priority INTEGER NOT NULL,
    -- In the unit the rules use: 파고 m, 풍속 m/s, 강수확률 %, 활동 지수 0-100 (1 for an alert).
    value REAL NOT NULL,
    -- The provider's own value and unit, unchanged.
    raw_value TEXT NOT NULL,
    raw_unit TEXT NOT NULL,
    alert TEXT,
    fetched_at TEXT NOT NULL,
    -- 'live': the provider's own validity, or the stale-cache limit when it declares none.
    -- 'fixed': the end of the collected scenario range.
    valid_until TEXT NOT NULL,
    -- Version of the 시연용 적합도 기준 in force when the value was stored.
    rules_version INTEGER NOT NULL,
    PRIMARY KEY (place_id, target_at, metric, dataset),
    CHECK ((origin = 'fixed') = (scenario IS NOT NULL)),
    CHECK ((metric = 'alert') = (alert IS NOT NULL))
  );

  -- Last success and last failure of every dataset a batch has asked for.
  CREATE TABLE marine_dataset_status (
    dataset TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    provider TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('live', 'fixed')),
    last_success_at TEXT,
    last_failure_at TEXT,
    last_failure TEXT,
    -- Readings stored by the last successful batch.
    last_count INTEGER NOT NULL DEFAULT 0,
    CHECK ((last_failure_at IS NULL) = (last_failure IS NULL))
  );

  -- 활동 가능 판정 per 포인트, 종목, 숙련도 tier and start time (the date and 시간대), with its score,
  -- pass/block reasons, sources and rules version. 'detail' is the ActivityAssessment as JSON.
  -- assessed_at is when this result was first stored: an unchanged re-assessment rewrites nothing.
  CREATE TABLE activity_assessments (
    place_id TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('fishing', 'surfing', 'sup', 'scuba')),
    tier TEXT NOT NULL CHECK (tier IN ('beginner', 'other')),
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK (verdict IN ('eligible', 'blocked', 'unknown')),
    score REAL,
    origin TEXT NOT NULL CHECK (origin IN ('live', 'cache', 'fixed')),
    rules_version INTEGER NOT NULL,
    assessed_at TEXT NOT NULL,
    detail TEXT NOT NULL,
    PRIMARY KEY (place_id, category, tier, starts_at),
    CHECK ((verdict = 'unknown') = (score IS NULL))
  );

  -- 출발 구·군 → place one-way travel time per data origin. 'failed' keeps the reason and is asked
  -- again; it is never stored or read as 0 minutes.
  CREATE TABLE travel_estimates (
    from_district TEXT NOT NULL,
    place_id TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('live', 'fixed')),
    status TEXT NOT NULL CHECK (status IN ('ok', 'no_route', 'failed')),
    minutes INTEGER CHECK (minutes > 0),
    provider TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    failure TEXT,
    PRIMARY KEY (from_district, place_id, origin),
    CHECK ((status = 'ok') = (minutes IS NOT NULL)),
    CHECK ((status = 'failed') = (failure IS NOT NULL))
  );
`;
