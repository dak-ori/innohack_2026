// v4-rebuild: widens the category and request-status CHECK constraints for the marine-weather
// pivot. SQLite cannot alter a CHECK, so each table is rebuilt: create the new table, copy every
// row, prove the copy is identical, then replace the old table. The migration runner executes this
// with foreign keys off inside one transaction and runs PRAGMA foreign_key_check before the commit;
// any failure rolls the whole migration back and leaves the database at its previous version.
import type { DatabaseSync } from 'node:sqlite';

const CATEGORY_CHECK = `category IN ('fishing', 'surfing', 'sup', 'scuba', 'baseball', 'futsal', 'running', 'boardgame', 'online-study')`;
const KIND_CHECK = `kind IN ('legacy', 'conditional', 'fixed')`;

interface Rebuild {
  table: string;
  /** Column definitions of the new table. */
  definition: string;
  /** The columns the old table has, copied unchanged. */
  columns: string;
  /** Indexes of the old table, recreated on the new one. */
  indexes?: string;
}

const REBUILDS: readonly Rebuild[] = [
  {
    table: 'user_interests',
    definition: `
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK (${CATEGORY_CHECK}),
      skill INTEGER NOT NULL CHECK (skill BETWEEN 1 AND 4),
      PRIMARY KEY (user_id, category)`,
    columns: 'user_id, category, skill',
  },
  {
    // Places: 샘플 시설 of earlier records (kind 'legacy'), 활동 포인트 ('point') and 구장 ('stadium').
    table: 'venues',
    definition: `
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (${CATEGORY_CHECK}),
      district TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      cost_krw INTEGER NOT NULL CHECK (cost_krw >= 0),
      kind TEXT NOT NULL DEFAULT 'legacy' CHECK (kind IN ('legacy', 'point', 'stadium')),
      -- 낚시 장소 특성 ('rock' 갯바위 | 'boat' 선상); NULL for other categories.
      trait TEXT,
      -- 집결지 as shown to members.
      meeting_point TEXT,
      -- Where the name and coordinates were confirmed (official source); NULL for legacy samples.
      source TEXT`,
    columns: 'id, name, category, district, lat, lng, cost_krw',
  },
  {
    table: 'meetings',
    definition: `
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL CHECK (${CATEGORY_CHECK}),
      status TEXT NOT NULL CHECK (status IN ('confirmed', 'escrow_failed', 'settled', 'cancelled')),
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      venue_id TEXT REFERENCES venues(id),
      escrow_amount INTEGER NOT NULL CHECK (escrow_amount > 0),
      reasons TEXT NOT NULL,
      -- For escrow_failed: JSON [{ userId, missing }] of the members whose escrow could not be held.
      failure TEXT,
      created_at TEXT NOT NULL,
      -- 1: confirmed before the pivot (LEGACY_POLICY, no snapshot). 2+: 'policy' holds the snapshot.
      policy_version INTEGER NOT NULL DEFAULT 1,
      -- JSON MeetingPolicy: the numbers this meeting was confirmed under.
      policy TEXT,
      kind TEXT NOT NULL DEFAULT 'legacy' CHECK (${KIND_CHECK}),
      -- 일정 고정형 (야구): the game and the 응원 구역.
      game_id TEXT,
      zone TEXT,
      -- Why a cancelled meeting was cancelled ('weather' | 'official_rainout' | 'operator' | 'members'),
      -- the recorded evidence (JSON) and when. NULL for meetings cancelled before the pivot.
      cancel_cause TEXT,
      cancel_detail TEXT,
      cancelled_at TEXT,
      weather_state TEXT NOT NULL DEFAULT 'none' CHECK (weather_state IN ('none', 'ok', 'check_needed', 'checking', 'cancelled')),
      settled_at TEXT,
      CHECK ((status = 'escrow_failed') = (failure IS NOT NULL)),
      CHECK ((policy_version = 1) = (policy IS NULL))`,
    columns: 'id, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, failure, created_at',
  },
  {
    // The matching queue. The integer id is the registration order and never changes.
    table: 'match_requests',
    definition: `
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      category TEXT NOT NULL CHECK (${CATEGORY_CHECK}),
      status TEXT NOT NULL CHECK (status IN ('waiting', 'proposed', 'matched', 'needs_charge', 'on_hold', 'withdrawn')),
      conditions TEXT NOT NULL,
      consent TEXT NOT NULL,
      meeting_id TEXT REFERENCES meetings(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'legacy' CHECK (${KIND_CHECK}),
      -- How the conditions were entered: 'form' (직접 입력) or 'ai' (자연어 파싱 후 사용자 확인).
      source TEXT NOT NULL DEFAULT 'form' CHECK (source IN ('form', 'ai')),
      CHECK ((status = 'matched') = (meeting_id IS NOT NULL))`,
    columns: 'id, user_id, category, status, conditions, consent, meeting_id, created_at, updated_at',
    indexes: `
      CREATE INDEX match_requests_user ON match_requests(user_id, id);
      CREATE INDEX match_requests_status ON match_requests(status, id);`,
  },
];

const count = (db: DatabaseSync, sql: string): number => (db.prepare(sql).get() as { n: number }).n;

/** Rebuilds the four tables. Throws — rolling everything back — when a copy differs from its source. */
export function rebuildCategoryTables(db: DatabaseSync): void {
  for (const { table, definition, columns, indexes } of REBUILDS) {
    const next = `${table}_v4`;
    db.exec(`CREATE TABLE ${next} (${definition})`);
    db.exec(`INSERT INTO ${next} (${columns}) SELECT ${columns} FROM ${table}`);
    const before = count(db, `SELECT COUNT(*) AS n FROM ${table}`);
    const after = count(db, `SELECT COUNT(*) AS n FROM ${next}`);
    const lost = count(db, `SELECT COUNT(*) AS n FROM (SELECT ${columns} FROM ${table} EXCEPT SELECT ${columns} FROM ${next})`);
    if (before !== after || lost !== 0) {
      throw new Error(`v4-rebuild: ${table} copy differs from its source (rows ${before} → ${after}, ${lost} changed)`);
    }
    db.exec(`DROP TABLE ${table}`);
    db.exec(`ALTER TABLE ${next} RENAME TO ${table}`);
    if (indexes) db.exec(indexes);
  }
}
