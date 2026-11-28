// SQLite through Node's built-in node:sqlite. The schema is applied at open time.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sql as attendanceSql } from './schema/v4-attendance.ts';
import { sql as baseballSql } from './schema/v4-baseball.ts';
import { sql as foundationSql } from './schema/v4-foundation.ts';
import { sql as intakeSql } from './schema/v4-intake.ts';
import { sql as marineDataSql } from './schema/v4-marine-data.ts';
import { sql as matchingSql } from './schema/v4-matching.ts';
import { rebuildCategoryTables } from './schema/v4-rebuild.ts';
import { sql as settlementSql } from './schema/v4-settlement.ts';
import { sql as weatherWatchSql } from './schema/v4-weather-watch.ts';

export type Db = DatabaseSync;

/** Development database; tests and scenarios use ':memory:'. The directory is git-ignored. */
export const DEFAULT_DB_PATH = 'data/app.db';

/**
 * A migration that rebuilds tables: it runs with foreign keys off (SQLite cannot replace a
 * referenced table otherwise) and PRAGMA foreign_key_check must come back clean before it commits.
 */
interface RebuildMigration {
  rebuild: (db: Db) => void;
}

/**
 * Ordered schema migrations. PRAGMA user_version records how many have been applied.
 * Later tasks append new entries; never edit or reorder an existing one.
 */
const MIGRATIONS: readonly (string | RebuildMigration)[] = [
  `
  CREATE TABLE app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL,
    birth_year INTEGER NOT NULL,
    gender TEXT NOT NULL CHECK (gender IN ('female', 'male')),
    region TEXT NOT NULL CHECK (region IN ('busan', 'ulsan', 'gyeongnam')),
    district TEXT NOT NULL,
    featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0, 1)),
    intro TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE user_interests (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN ('futsal', 'running', 'surfing', 'boardgame', 'online-study')),
    skill INTEGER NOT NULL CHECK (skill BETWEEN 1 AND 4),
    PRIMARY KEY (user_id, category)
  );

  -- No foreign key: sessions survive a demo reset (see PRESERVED_ON_RESET); a session whose
  -- user no longer exists is ignored by findSession and removed by the reset.
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT CHECK (provider IN ('kakao', 'naver', 'google')),
    created_at TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  `,
  // t02-tokens: token ledger. Accounts are created on first use; ids are 'user:<id>:available',
  // 'user:<id>:escrow', 'pool:<meetingId>' and 'system:unallocated' (미배분).
  `
  CREATE TABLE ledger_accounts (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('available', 'escrow', 'pool', 'unallocated')),
    user_id TEXT REFERENCES users(id),
    meeting_id TEXT,
    balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
    CHECK ((kind IN ('available', 'escrow')) = (user_id IS NOT NULL)),
    CHECK ((kind = 'pool') = (meeting_id IS NOT NULL))
  );

  -- Append-only: rows are never updated (trigger below); only the demo reset deletes them.
  -- A NULL account is outside the ledger: the source of a top-up, the destination of a refund.
  CREATE TABLE ledger_entries (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('topup', 'refund', 'hold', 'release', 'forfeit', 'reward', 'unallocated', 'correction')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    from_account TEXT REFERENCES ledger_accounts(id),
    to_account TEXT REFERENCES ledger_accounts(id),
    user_id TEXT REFERENCES users(id),
    meeting_id TEXT,
    corrects_entry_id INTEGER UNIQUE REFERENCES ledger_entries(id),
    operation_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    CHECK (from_account IS NOT NULL OR to_account IS NOT NULL),
    CHECK ((type = 'correction') = (corrects_entry_id IS NOT NULL))
  );
  CREATE INDEX ledger_entries_user ON ledger_entries(user_id, id);
  CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE ON ledger_entries
  BEGIN
    SELECT RAISE(ABORT, 'ledger entries are append-only');
  END;

  -- One row per completed balance-changing operation: replays return the stored result.
  CREATE TABLE idempotency_keys (
    key TEXT PRIMARY KEY,
    operation TEXT NOT NULL,
    params TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE refunds (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL CHECK (status IN ('requested', 'completed', 'failed')),
    entry_id INTEGER NOT NULL REFERENCES ledger_entries(id),
    correction_entry_id INTEGER REFERENCES ledger_entries(id),
    requested_at TEXT NOT NULL,
    resolved_at TEXT,
    CHECK ((status = 'failed') = (correction_entry_id IS NOT NULL)),
    CHECK ((status = 'requested') = (resolved_at IS NULL))
  );
  CREATE INDEX refunds_user ON refunds(user_id, id);
  `,
  // t03-matching: sample places, match requests (the queue) and meetings.
  `
  -- 샘플 시설: seeded venues of the offline categories.
  CREATE TABLE venues (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('futsal', 'running', 'surfing', 'boardgame')),
    district TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    cost_krw INTEGER NOT NULL CHECK (cost_krw >= 0)
  );

  -- 샘플 이동시간: seeded, symmetric, every district pair (including a district with itself).
  CREATE TABLE travel_times (
    from_district TEXT NOT NULL,
    to_district TEXT NOT NULL,
    minutes INTEGER NOT NULL CHECK (minutes > 0),
    PRIMARY KEY (from_district, to_district)
  );

  CREATE TABLE meetings (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL CHECK (category IN ('futsal', 'running', 'surfing', 'boardgame', 'online-study')),
    status TEXT NOT NULL CHECK (status IN ('confirmed', 'escrow_failed', 'settled', 'cancelled')),
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    venue_id TEXT REFERENCES venues(id),
    escrow_amount INTEGER NOT NULL CHECK (escrow_amount > 0),
    reasons TEXT NOT NULL,
    -- For escrow_failed: JSON [{ userId, missing }] of the members whose escrow could not be held.
    failure TEXT,
    created_at TEXT NOT NULL,
    CHECK ((status = 'escrow_failed') = (failure IS NOT NULL))
  );

  -- The matching queue. The integer id is the registration order and never changes.
  CREATE TABLE match_requests (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    category TEXT NOT NULL CHECK (category IN ('futsal', 'running', 'surfing', 'boardgame', 'online-study')),
    status TEXT NOT NULL CHECK (status IN ('waiting', 'matched', 'needs_charge', 'withdrawn')),
    conditions TEXT NOT NULL,
    consent TEXT NOT NULL,
    meeting_id TEXT REFERENCES meetings(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((status = 'matched') = (meeting_id IS NOT NULL))
  );
  CREATE INDEX match_requests_user ON match_requests(user_id, id);
  CREATE INDEX match_requests_status ON match_requests(status, id);

  -- Members of every group the engine formed, including attempts whose escrow failed.
  CREATE TABLE meeting_members (
    meeting_id TEXT NOT NULL REFERENCES meetings(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    request_id INTEGER NOT NULL REFERENCES match_requests(id),
    skill INTEGER NOT NULL CHECK (skill BETWEEN 1 AND 4),
    manner REAL NOT NULL,
    travel_minutes INTEGER,
    team INTEGER CHECK (team IN (1, 2)),
    PRIMARY KEY (meeting_id, user_id)
  );
  CREATE INDEX meeting_members_request ON meeting_members(request_id);
  `,
  // t04-chat: one members-only chat room per confirmed meeting, its messages and in-app notifications.
  `
  -- The room id is its meeting's id: exactly one room per confirmed meeting.
  CREATE TABLE chat_rooms (
    id TEXT PRIMARY KEY REFERENCES meetings(id),
    created_at TEXT NOT NULL
  );

  -- The confirmed members; last_read_seq drives the unread count.
  CREATE TABLE chat_room_members (
    room_id TEXT NOT NULL REFERENCES chat_rooms(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    last_read_seq INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room_id, user_id)
  );
  CREATE INDEX chat_room_members_user ON chat_room_members(user_id);

  -- seq is the server-assigned order inside a room. Bot messages have no sender and a bot_key
  -- (one per bot message kind), so a retried bot job never posts the same message twice.
  CREATE TABLE chat_messages (
    id INTEGER PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES chat_rooms(id),
    seq INTEGER NOT NULL,
    sender_id TEXT REFERENCES users(id),
    bot_key TEXT,
    body TEXT NOT NULL,
    -- JSON array of the source labels shown with the message (bot messages).
    labels TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (room_id, seq),
    UNIQUE (room_id, bot_key),
    CHECK ((sender_id IS NULL) = (bot_key IS NOT NULL))
  );

  -- In-app notifications (앱 안 알림, standing in for push). type is open: later tasks add event types.
  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    link TEXT,
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX notifications_user ON notifications(user_id, id);
  `,
  `
  CREATE TABLE meeting_checkin (
    meeting_id TEXT PRIMARY KEY REFERENCES meetings(id),
    code TEXT NOT NULL
  );
  CREATE TABLE attendance (
    meeting_id TEXT NOT NULL REFERENCES meetings(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','unverified','objection_pending','no_show','cancelled')),
    location_ok INTEGER NOT NULL DEFAULT 0,
    code_ok INTEGER NOT NULL DEFAULT 0,
    mock INTEGER NOT NULL DEFAULT 0,
    returned INTEGER NOT NULL DEFAULT 0,
    verified_at TEXT,
    PRIMARY KEY(meeting_id,user_id)
  );
  CREATE TABLE attendance_attempts (
    id INTEGER PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    factor TEXT NOT NULL,
    result TEXT NOT NULL,
    source TEXT NOT NULL,
    lat REAL,
    lng REAL,
    distance REAL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE online_intervals (
    id INTEGER PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    joined_at TEXT NOT NULL,
    left_at TEXT
  );
  CREATE UNIQUE INDEX online_open ON online_intervals(meeting_id,user_id) WHERE left_at IS NULL;
  `,
  `
  CREATE TABLE objections (
    meeting_id TEXT NOT NULL REFERENCES meetings(id), user_id TEXT NOT NULL REFERENCES users(id),
    body TEXT NOT NULL, created_at TEXT NOT NULL, ruling TEXT, note TEXT, ruled_at TEXT,
    PRIMARY KEY(meeting_id,user_id)
  );
  CREATE TABLE objection_confirmations (
    meeting_id TEXT NOT NULL, user_id TEXT NOT NULL, witness_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
    PRIMARY KEY(meeting_id,user_id,witness_id), FOREIGN KEY(meeting_id,user_id) REFERENCES objections(meeting_id,user_id)
  );
  CREATE TABLE penalties (
    meeting_id TEXT NOT NULL REFERENCES meetings(id), user_id TEXT NOT NULL REFERENCES users(id), reason TEXT NOT NULL,
    points REAL NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','reversed')), created_at TEXT NOT NULL, reversed_at TEXT,
    PRIMARY KEY(meeting_id,user_id)
  );
  CREATE TABLE settlement_allocations (
    meeting_id TEXT NOT NULL REFERENCES meetings(id), noshow_id TEXT NOT NULL REFERENCES users(id), entry_id INTEGER NOT NULL UNIQUE REFERENCES ledger_entries(id)
  );
  CREATE TABLE ruling_corrections (
    meeting_id TEXT NOT NULL REFERENCES meetings(id), user_id TEXT NOT NULL REFERENCES users(id),
    tokens_restored INTEGER NOT NULL, unreturned INTEGER NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(meeting_id,user_id)
  );
  CREATE TABLE unavailable_venues (
    meeting_id TEXT NOT NULL REFERENCES meetings(id), venue_id TEXT NOT NULL REFERENCES venues(id), PRIMARY KEY(meeting_id,venue_id)
  );
  `,
  `CREATE TABLE demo_locations (
    meeting_id TEXT NOT NULL REFERENCES meetings(id), user_id TEXT NOT NULL REFERENCES users(id),
    lat REAL NOT NULL, lng REAL NOT NULL, PRIMARY KEY(meeting_id,user_id)
  );`,
  `CREATE TABLE meeting_summaries (
    meeting_id TEXT PRIMARY KEY REFERENCES meetings(id), body TEXT NOT NULL, source TEXT NOT NULL, label TEXT NOT NULL, reason TEXT
  );
  CREATE TABLE meeting_weather (
    meeting_id TEXT PRIMARY KEY REFERENCES meetings(id), briefing TEXT NOT NULL
  );`,
  `CREATE TABLE peer_ratings (
    meeting_id TEXT NOT NULL REFERENCES meetings(id), rater_id TEXT NOT NULL REFERENCES users(id), target_id TEXT NOT NULL REFERENCES users(id),
    manner INTEGER NOT NULL CHECK(manner BETWEEN 1 AND 5), punctuality INTEGER NOT NULL CHECK(punctuality BETWEEN 1 AND 5),
    skill_fit INTEGER NOT NULL CHECK(skill_fit BETWEEN -1 AND 1), created_at TEXT NOT NULL,
    PRIMARY KEY(meeting_id,rater_id,target_id), CHECK(rater_id<>target_id)
  );
  ALTER TABLE meeting_members ADD COLUMN effective_skill REAL;
  UPDATE meeting_members SET effective_skill=skill;
  `,
  // ---- marine-weather pivot (v4). Everything above is the schema of earlier records. ----
  { rebuild: rebuildCategoryTables },
  foundationSql,
  marineDataSql,
  matchingSql,
  intakeSql,
  weatherWatchSql,
  baseballSql,
  attendanceSql,
  settlementSql,
];

/** Number of migrations a database from before the marine-weather pivot has applied. */
export const LEGACY_SCHEMA_VERSION = 9;

/** Tables whose rows survive a demo reset (everything else is cleared and re-seeded). */
export const PRESERVED_ON_RESET: ReadonlySet<string> = new Set(['sessions']);

/** `migrateTo` stops at an earlier schema version (tests build a pre-pivot database with it). */
export function openDatabase(path: string = DEFAULT_DB_PATH, options: { migrateTo?: number } = {}): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
  }
  migrate(db, options.migrateTo);
  return db;
}

/**
 * Applies the migrations the database has not seen yet, each in its own transaction: a migration
 * that fails changes nothing and leaves the database at its previous version.
 */
export function migrate(db: Db, target: number = MIGRATIONS.length): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let version = row.user_version; version < target; version += 1) {
    const migration = MIGRATIONS[version];
    if (migration === undefined) throw new Error(`no migration ${version + 1}`);
    if (typeof migration === 'string') {
      transaction(db, () => {
        db.exec(migration);
        db.exec(`PRAGMA user_version = ${version + 1}`);
      });
      continue;
    }
    // PRAGMA foreign_keys is a no-op inside a transaction, so it is switched around it.
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      transaction(db, () => {
        migration.rebuild(db);
        const violations = db.prepare('PRAGMA foreign_key_check').all();
        if (violations.length > 0) {
          throw new Error(`migration ${version + 1} left ${violations.length} foreign key violation(s)`);
        }
        db.exec(`PRAGMA user_version = ${version + 1}`);
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

let savepointCounter = 0;

/** Callbacks registered inside the open transaction, run once it commits. */
const commitCallbacks = new WeakMap<Db, (() => void)[]>();

/**
 * Runs `fn` once the current transaction commits, or now when none is open. A rollback (of the
 * whole transaction or of the savepoint the call was made in) discards it. Use it for effects
 * outside the database — live pushes, queued jobs — so they never announce uncommitted data.
 */
export function afterCommit(db: Db, fn: () => void): void {
  if (!db.isTransaction) {
    fn();
    return;
  }
  const pending = commitCallbacks.get(db);
  if (pending) pending.push(fn);
  else commitCallbacks.set(db, [fn]);
}

function runCommitCallbacks(db: Db): void {
  const pending = commitCallbacks.get(db) ?? [];
  commitCallbacks.delete(db);
  for (const fn of pending) {
    try {
      fn();
    } catch (error) {
      // The data is committed; a failed side effect must not turn the commit into an error.
      console.error('after-commit callback failed', error);
    }
  }
}

/**
 * Runs `fn` atomically: every write inside commits together, or none does if it throws.
 * Nested calls become savepoints, so a service that uses a transaction can be called from
 * inside another one. `fn` must be synchronous (node:sqlite is synchronous); returning a
 * Promise is a programming error and rolls back.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  const nested = db.isTransaction;
  const savepoint = `sp_${++savepointCounter}`;
  const callbacksBefore = commitCallbacks.get(db)?.length ?? 0;
  db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    if (result instanceof Promise) {
      throw new TypeError('transaction() callback must be synchronous');
    }
    db.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT');
    if (!nested) runCommitCallbacks(db);
    return result;
  } catch (error) {
    commitCallbacks.get(db)?.splice(callbacksBefore);
    // SQLite may already have rolled back on its own (e.g. disk full); then there is nothing to undo.
    if (db.isTransaction) {
      try {
        db.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
      } catch (rollbackError) {
        console.error('transaction rollback failed', rollbackError);
      }
    }
    throw error; // always the original cause
  }
}

/** Names of the application tables, in creation order. */
export function tableNames(db: Db): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid")
    .all() as { name: string }[];
  return rows.map((r) => r.name);
}

/** Every row of every table except PRESERVED_ON_RESET, keyed by table — for comparing data states. */
export function snapshotData(db: Db): Record<string, unknown[]> {
  const snapshot: Record<string, unknown[]> = {};
  for (const table of tableNames(db)) {
    if (PRESERVED_ON_RESET.has(table)) continue;
    snapshot[table] = db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all();
  }
  return snapshot;
}
