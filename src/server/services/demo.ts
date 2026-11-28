// Demo control panel services: reset to the seed and demo-clock control.
// Routes expose these only while DEMO_MODE is on.
import type { ClockState } from '../../shared/api.ts';
import type { AppContext } from '../context.ts';
import { afterCommit, PRESERVED_ON_RESET, tableNames, transaction } from '../db.ts';
import { validationError } from '../http/errors.ts';
import { insertSeed } from '../seed.ts';
import { syncSeedPlaces } from '../seed-places.ts';
import { ensureBaseballGames } from './baseball.ts';
import { processMeetingClock } from './meeting-clock.ts';

/**
 * Restores exactly the seed state in one transaction: clears every table except
 * PRESERVED_ON_RESET (so tables added by later tasks are cleared too), returns the clock to real
 * time, inserts the seed (근무표 dated from the restored clock) and drops sessions of users that
 * no longer exist.
 */
export function resetDemo(app: AppContext): void {
  transaction(app.db, () => {
    app.db.exec('PRAGMA defer_foreign_keys = ON');
    for (const table of tableNames(app.db).reverse()) {
      if (!PRESERVED_ON_RESET.has(table)) app.db.exec(`DELETE FROM "${table}"`);
    }
    app.clock.reset();
    insertSeed(app);
    ensureBaseballGames(app);
    app.db.exec('DELETE FROM sessions WHERE user_id NOT IN (SELECT id FROM users)');
    afterCommit(app.db,()=>{app.generation+=1;app.weather?.clear();app.realtime.closeAll();});
  });
}

/** Loads the seed into an empty database (first boot). */
export function ensureSeeded(app: AppContext): void {
  const { count } = app.db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  if (count === 0) resetDemo(app);
}

/**
 * Brings the reference data of an existing database up to date at start-up: the fifteen 활동
 * 포인트·구장 are inserted or refreshed. Users, balances, sessions and the 샘플 시설 of earlier
 * records are left exactly as they are; nobody is granted tokens. Missing games of the 합성 야구
 * 일정 are added, dated from the demo day.
 */
export function ensureReferenceData(app: AppContext): void {
  syncSeedPlaces(app.db);
  ensureBaseballGames(app);
}

export const clockState = (app: AppContext): ClockState => ({
  now: app.clock.now().toISOString(),
  offsetMs: app.clock.offsetMs(),
});

/** Largest single jump for 시간 넘기기: 30 days. */
export const MAX_ADVANCE_MINUTES = 60 * 24 * 30;

export function advanceClock(app: AppContext, input: unknown): ClockState {
  const minutes = (input as { minutes?: unknown } | undefined)?.minutes;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_ADVANCE_MINUTES) {
    throw validationError({ minutes: `1분에서 ${MAX_ADVANCE_MINUTES.toLocaleString('ko-KR')}분(30일) 사이로 입력해 주세요.` });
  }
  app.clock.advance(minutes * 60_000);
  processMeetingClock(app);
  return clockState(app);
}

export function setClock(app: AppContext, input: unknown): ClockState {
  const at = (input as { at?: unknown } | undefined)?.at;
  const target = typeof at === 'string' ? new Date(at) : null;
  if (!target || Number.isNaN(target.getTime())) {
    throw validationError({ at: '올바른 날짜와 시각을 입력해 주세요.' });
  }
  app.clock.set(target);
  processMeetingClock(app);
  return clockState(app);
}
