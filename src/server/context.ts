// The application context every service receives: database, demo clock, demo-mode flag and job queue.
// The HTTP routes and the scenario runner build the same context, so both go through the same services.
import { createClock, type Clock } from './clock.ts';
import { openDatabase, type Db } from './db.ts';
import { JobQueue } from './jobs.ts';
import { CURRENT_POLICY, type Policy } from './policy.ts';
import { RealtimeHub } from './realtime.ts';
import { preparedSentences, type BotWriter } from './services/bot-sentences.ts';
import { ensureReferenceData, ensureSeeded } from './services/demo.ts';
import { initializeAttendance } from './services/attendance.ts';
import type { createAiProvider } from './integrations/ai/provider.ts';
import { createMarineRuntime, type MarineRuntime } from './integrations/marine/provider.ts';
import type { createWeatherBriefingSource } from './integrations/weather/briefing.ts';

export interface AppContext {
  db: Db;
  clock: Clock;
  demoMode: boolean;
  /**
   * The policy applied to meetings confirmed from now on. Services read it here, never from the
   * module, so a test can prove that a later change leaves confirmed meetings as agreed.
   */
  policy: Policy;
  /** In-process background jobs (the matching run, the chat bot). */
  jobs: JobQueue;
  /** Open WebSockets and their room subscriptions, for live delivery. */
  realtime: RealtimeHub;
  /** The AI manager's text boundary: prepared sentences in this build. */
  botWriter: BotWriter;
  ai: ReturnType<typeof createAiProvider> | null;
  weather: ReturnType<typeof createWeatherBriefingSource> | null;
  /** Sea, weather and travel data: the startup mode, the connected real provider (none in this build) and the refresh listeners. */
  marine: MarineRuntime;
  generation: number;
}

export interface ContextOptions {
  /** SQLite file path, or ':memory:' for an isolated database. */
  dbPath: string;
  /** Real-time source for the demo clock. */
  realNow: () => number;
  demoMode: boolean;
}

/** Opens the database, applies the schema and loads the seed if the database is empty. */
export function createAppContext(options: ContextOptions): AppContext {
  const db = openDatabase(options.dbPath);
  const app: AppContext = {
    db,
    clock: createClock(db, options.realNow),
    demoMode: options.demoMode,
    policy: CURRENT_POLICY,
    jobs: new JobQueue(),
    realtime: new RealtimeHub(),
    botWriter: preparedSentences,
    ai: null,
    weather: null,
    marine: createMarineRuntime(),
    generation: 0,
  };
  ensureSeeded(app);
  ensureReferenceData(app);
  for (const row of db.prepare('SELECT id FROM chat_rooms').all() as { id: string }[]) initializeAttendance(app, row.id);
  return app;
}

/** Fixed "real" time used by tests and scenarios: 2026-11-28 09:00 Asia/Seoul. */
export const FIXED_DEMO_EPOCH = Date.parse('2026-11-28T00:00:00.000Z');

/** A fresh in-memory, seeded context with a frozen clock — for tests and scenarios. */
export function createIsolatedContext(options: { demoMode?: boolean; realNow?: () => number } = {}): AppContext {
  return createAppContext({
    dbPath: ':memory:',
    realNow: options.realNow ?? (() => FIXED_DEMO_EPOCH),
    demoMode: options.demoMode ?? true,
  });
}
