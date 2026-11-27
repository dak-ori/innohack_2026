// The demo clock: the only source of "now" for application code.
// Demo time = real time + offset. The offset is stored in app_state, so it survives
// requests and restarts; reset() returns to real time.
import type { Db } from './db.ts';

export interface Clock {
  now(): Date;
  /** Milliseconds the demo time is ahead of (or behind) real time. */
  offsetMs(): number;
  advance(ms: number): Date;
  set(target: Date): Date;
  reset(): Date;
}

const OFFSET_KEY = 'clock_offset_ms';

/**
 * @param realNow source of real time. Production passes Date.now; tests and scenarios pass a
 * fixed function so time-dependent results are deterministic.
 */
export function createClock(db: Db, realNow: () => number): Clock {
  const read = db.prepare('SELECT value FROM app_state WHERE key = ?');
  const write = db.prepare(
    'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  );

  // Read on every call: a demo reset clears app_state, and the stored value is the single source of truth.
  const offsetMs = (): number => {
    const row = read.get(OFFSET_KEY) as { value: string } | undefined;
    return row ? Number(row.value) : 0;
  };
  const now = (): Date => new Date(realNow() + offsetMs());
  const store = (offset: number): Date => {
    if (!Number.isSafeInteger(offset)) throw new RangeError(`Invalid clock offset: ${offset}`);
    write.run(OFFSET_KEY, String(offset));
    return now();
  };

  return {
    now,
    offsetMs,
    advance: (ms) => store(offsetMs() + ms),
    set: (target) => store(target.getTime() - realNow()),
    reset: () => store(0),
  };
}
