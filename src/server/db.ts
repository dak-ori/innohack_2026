// SQLite through Node's built-in node:sqlite. The schema is applied at open time.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

/** Development database; tests and scenarios use ':memory:'. The directory is git-ignored. */
export const DEFAULT_DB_PATH = 'data/app.db';

/**
 * Ordered schema migrations. PRAGMA user_version records how many have been applied.
 * Later tasks append new entries; never edit or reorder an existing one.
 */
const MIGRATIONS: readonly string[] = [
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
];

/** Tables whose rows survive a demo reset (everything else is cleared and re-seeded). */
export const PRESERVED_ON_RESET: ReadonlySet<string> = new Set(['sessions']);

export function openDatabase(path: string = DEFAULT_DB_PATH): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
  }
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let version = row.user_version; version < MIGRATIONS.length; version += 1) {
    transaction(db, () => {
      db.exec(MIGRATIONS[version] as string);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
}

let savepointCounter = 0;

/**
 * Runs `fn` atomically: every write inside commits together, or none does if it throws.
 * Nested calls become savepoints, so a service that uses a transaction can be called from
 * inside another one. `fn` must be synchronous (node:sqlite is synchronous); returning a
 * Promise is a programming error and rolls back.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  const nested = db.isTransaction;
  const savepoint = `sp_${++savepointCounter}`;
  db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    if (result instanceof Promise) {
      throw new TypeError('transaction() callback must be synchronous');
    }
    db.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT');
    return result;
  } catch (error) {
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
