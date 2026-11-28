// The data layer for sea, weather and travel data (FR-04, NFR-04, NFR-06).
//
// - `collectMarineData` is the batch: it asks the provider of the current mode for every dataset,
//   stores the readings, re-computes the stored assessments and tells the listeners. Each dataset
//   is isolated: one that fails keeps its earlier rows (their original fetch time is what later
//   shows 마지막 캐시) and the others go on.
// - Everything else reads only what the batch stored — `assessActivity`, `assessableStarts`,
//   `precipitationAt` and `travelEstimate` never call a provider.
// - The mode is `fixed:<scenario>` (합성 데이터, the default: no key, no network) or `live` (a real
//   provider on `app.marine.liveProvider`; this build ships none, so `live` is 미연결 until one is
//   added). A reader only sees rows of the current mode, so a synthetic value is never served as
//   live data and one scenario's value is never served under another's name.
// - Usability of a reading: 합성 데이터 does not age. A live reading is `live` for the cache TTL
//   after its fetch, then `cache` until the stale limit (or the provider's own validity, when
//   that is earlier), then unusable: a required reading that is unusable means no verdict —
//   a provider failure is never bad weather.
// All times come from the demo clock.
import type { DistrictId, MarineCategoryId, SkillTier } from '../../shared/domain.ts';
import { DISTRICTS, isDistrictId, isMarineCategory, SKILL_TIERS } from '../../shared/domain.ts';
import {
  DATA_SCENARIOS,
  dataModeKey,
  dataModeLabel,
  DEFAULT_DATA_MODE,
  parseDataMode,
  REQUIRED_MARINE_METRICS,
  SYNTHETIC_TRAVEL_PROVIDER,
  type ActivityAssessment,
  type CollectionSummary,
  type DataMode,
  type DataOrigin,
  type DatasetCollection,
  type DatasetStatus,
  type MarineDataStatus,
  type MarineMetric,
  type RainForecast,
  type SourceNote,
  type TravelEstimate,
} from '../../shared/marine.ts';
import { seoulDateKey, seoulInstant } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction, type Db } from '../db.ts';
import { validationError } from '../http/errors.ts';
import {
  ProviderError,
  type DataProvider,
  type ProviderDataset,
  type ProviderPlace,
  type ProviderReading,
} from '../integrations/marine/provider.ts';
import { normalizeValue } from '../integrations/marine/units.ts';
import { activityRuleSettings, judgeActivity, type HourlyReading } from './activity-rules.ts';
import { createSyntheticProvider } from './marine-scenarios.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const MODE_KEY = 'data_mode';
const LAST_COLLECTION_KEY = 'marine_last_collection';

/** Name of the collection job on `app.jobs` (`isPending` shows that a batch is queued or running). */
export const COLLECT_JOB = 'marine-collect';

const NOT_CONNECTED = '실제 공공데이터 제공자가 연결되어 있지 않습니다 (미연결·미검증).';
const NOT_REFRESHED = '수집 주기 안에 갱신되지 않았습니다.';
const UNEXPECTED_FAILURE = '제공자 호출 중 예상하지 못한 오류가 발생했습니다.';
const NOT_FETCHED = '아직 조회하지 않았습니다.';

const iso = (instant: number): string => new Date(instant).toISOString();
const floorHour = (instant: number): number => Math.floor(instant / HOUR_MS) * HOUR_MS;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type Statement = ReturnType<Db['prepare']>;
const statements = new WeakMap<Db, Map<string, Statement>>();

/**
 * A prepared statement, kept per database: the batch stores thousands of rows and a search asks
 * for one assessment per candidate, so each statement is compiled once.
 */
function sql(app: AppContext, text: string): Statement {
  let cache = statements.get(app.db);
  if (!cache) {
    cache = new Map();
    statements.set(app.db, cache);
  }
  let statement = cache.get(text);
  if (!statement) {
    statement = app.db.prepare(text);
    cache.set(text, statement);
  }
  return statement;
}

// ---------- Mode ----------

function readState(app: AppContext, key: string): string | null {
  const row = sql(app, 'SELECT value FROM app_state WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function writeState(app: AppContext, key: string, value: string): void {
  sql(app, 'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** The mode `DATA_MODE` names: `live` or `fixed:<scenario>`; unset means 합성 데이터 (잔잔한 주). */
export function startupDataMode(value: string | undefined): DataMode {
  const text = value?.trim() ?? '';
  if (text === '') return DEFAULT_DATA_MODE;
  const mode = parseDataMode(text);
  if (!mode) {
    const scenarios = DATA_SCENARIOS.map((scenario) => `fixed:${scenario.id}`).join(', ');
    throw new Error(`DATA_MODE 값이 올바르지 않습니다. live 또는 ${scenarios} 중 하나여야 합니다.`);
  }
  return mode;
}

/** The current mode: the stored one, or the startup default while none is stored (after a reset). */
export function dataMode(app: AppContext): DataMode {
  const stored = readState(app, MODE_KEY);
  if (stored === null) return app.marine.defaultMode;
  const mode = parseDataMode(stored);
  if (!mode) throw new Error(`저장된 자료 모드가 올바르지 않습니다: ${stored}`);
  return mode;
}

/**
 * Stores the mode. Readers follow at once: until the next batch they find no reading of the new
 * mode. Call `scheduleCollection` (or await `collectMarineData`) to load it.
 */
export function setDataMode(app: AppContext, mode: DataMode): void {
  const key = typeof mode === 'object' && mode !== null ? dataModeKey(mode) : '';
  if (!parseDataMode(key)) {
    throw validationError({ mode: '자료 모드는 실시간(live) 또는 합성 데이터 시나리오 중 하나여야 합니다.' });
  }
  writeState(app, MODE_KEY, key);
}

const baseOrigin = (mode: DataMode): 'live' | 'fixed' => (mode.mode === 'fixed' ? 'fixed' : 'live');
const scenarioOf = (mode: DataMode): string | null => (mode.mode === 'fixed' ? mode.scenario : null);

function providerFor(app: AppContext, mode: DataMode): DataProvider | null {
  return mode.mode === 'fixed' ? createSyntheticProvider(mode.scenario) : app.marine.liveProvider;
}

// ---------- Places ----------

/** 활동 포인트 and 구장: the places data is collected for (샘플 시설 of earlier records are not). */
function providerPlaces(app: AppContext): ProviderPlace[] {
  return sql(app, "SELECT id, kind, category, district, lat, lng FROM venues WHERE kind IN ('point', 'stadium') ORDER BY id").all() as unknown as ProviderPlace[];
}

// ---------- Collection ----------

interface Window {
  from: number;
  to: number;
}

/** Target hours of a batch: from today 00:00 (Asia/Seoul) through the longest 희망 기간. */
function collectionWindow(app: AppContext, now: Date): Window {
  const today = seoulInstant(seoulDateKey(now), '00:00');
  if (!today) throw new Error('데모 시계의 날짜를 해석할 수 없습니다.');
  return { from: today.getTime(), to: today.getTime() + (app.policy.matching.searchDays.max + 1) * DAY_MS };
}

interface NewReading {
  placeId: string;
  targetAt: string;
  metric: MarineMetric | 'alert';
  value: number;
  rawValue: string;
  rawUnit: string;
  alert: string | null;
  validUntil: string | null;
}

const instantOf = (text: unknown): number => (typeof text === 'string' ? Date.parse(text) : Number.NaN);

/**
 * Checks a provider response and converts its units. A malformed response throws `ProviderError`:
 * the whole dataset then counts as failed and nothing of it is stored. Target hours outside the
 * asked range are left out; a value the provider reports as missing is counted, not stored.
 */
function normalizeReadings(
  readings: readonly ProviderReading[],
  places: readonly ProviderPlace[],
  window: Window,
): { rows: NewReading[]; missing: number } {
  const known = new Set(places.map((place) => place.id));
  const rows = new Map<string, NewReading>();
  let missing = 0;
  for (const reading of readings) {
    if (!known.has(reading.placeId)) throw new ProviderError('요청하지 않은 장소의 값이 응답에 들어 있습니다.');
    const target = instantOf(reading.targetAt);
    if (!Number.isFinite(target) || target % HOUR_MS !== 0) {
      throw new ProviderError('대상 시각이 정시가 아니거나 형식이 올바르지 않습니다.');
    }
    let validUntil: string | null = null;
    if (reading.validUntil !== undefined && reading.validUntil !== null) {
      const valid = instantOf(reading.validUntil);
      if (!Number.isFinite(valid)) throw new ProviderError('유효 시각의 형식이 올바르지 않습니다.');
      validUntil = iso(valid);
    }
    if (target < window.from || target >= window.to) continue;
    const targetAt = iso(target);
    const key = `${reading.placeId}|${target}|${reading.metric}`;

    if (reading.metric === 'alert') {
      if (typeof reading.message !== 'string' || reading.message.trim() === '') {
        throw new ProviderError('경보·통제 내용이 비어 있습니다.');
      }
      const message = reading.message.trim();
      const earlier = rows.get(key);
      // Several alerts of one hour are kept together: each of them blocks.
      const text = earlier?.alert ? `${earlier.alert} · ${message}` : message;
      rows.set(key, {
        placeId: reading.placeId,
        targetAt,
        metric: 'alert',
        value: 1,
        rawValue: text,
        rawUnit: '경보',
        alert: text,
        validUntil: validUntil ?? earlier?.validUntil ?? null,
      });
      continue;
    }

    if (rows.has(key)) throw new ProviderError('같은 장소·시각·항목의 값이 두 번 들어 있습니다.');
    if (reading.rawValue === null) {
      missing += 1;
      continue;
    }
    if (typeof reading.rawValue !== 'number' || typeof reading.rawUnit !== 'string') {
      throw new ProviderError('값 또는 단위의 형식이 올바르지 않습니다.');
    }
    rows.set(key, {
      placeId: reading.placeId,
      targetAt,
      metric: reading.metric,
      value: normalizeValue(reading.metric, reading.rawValue, reading.rawUnit),
      rawValue: String(reading.rawValue),
      rawUnit: reading.rawUnit,
      alert: null,
      validUntil,
    });
  }
  // In primary-key order, so the batch appends to the table instead of inserting all over it.
  const ordered = [...rows.values()].sort(
    (a, b) => compare(a.placeId, b.placeId) || compare(a.targetAt, b.targetAt) || compare(a.metric, b.metric),
  );
  return { rows: ordered, missing };
}


/** The reason to store and show for a failed provider call: never the upstream error's own text. */
function failureReason(error: unknown): string {
  if (error instanceof ProviderError) return error.reason;
  console.error(`해양·기상 제공자 오류 (${error instanceof Error ? error.name : typeof error})`);
  return UNEXPECTED_FAILURE;
}

/** Collects one dataset. Returns null when a demo reset arrived meanwhile (nothing is written). */
async function collectDataset(
  app: AppContext,
  mode: DataMode,
  provider: DataProvider,
  dataset: ProviderDataset,
  priority: number,
  places: readonly ProviderPlace[],
  window: Window,
  generation: number,
): Promise<DatasetCollection | null> {
  const origin = baseOrigin(mode);
  const result = { dataset: dataset.id, label: dataset.label, provider: provider.name };
  let normalized: { rows: NewReading[]; missing: number };
  try {
    const readings = await provider.readings({
      dataset: dataset.id,
      places,
      from: new Date(window.from),
      to: new Date(window.to),
      now: app.clock.now(),
    });
    if (!Array.isArray(readings)) throw new ProviderError('응답 형식이 올바르지 않습니다.');
    normalized = normalizeReadings(readings, places, window);
  } catch (error) {
    if (app.generation !== generation) return null;
    const failure = failureReason(error);
    // The dataset's earlier readings stay exactly as they were.
    sql(
      app,
      `INSERT INTO marine_dataset_status (dataset, label, provider, origin, last_failure_at, last_failure)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (dataset) DO UPDATE SET label = excluded.label, provider = excluded.provider,
         origin = excluded.origin, last_failure_at = excluded.last_failure_at, last_failure = excluded.last_failure`,
    ).run(dataset.id, dataset.label, provider.name, origin, app.clock.now().toISOString(), failure);
    return { ...result, ok: false, readings: 0, missing: 0, failure };
  }
  if (app.generation !== generation) return null;

  const fetched = app.clock.now().getTime();
  const fetchedAt = iso(fetched);
  const staleLimit = iso(fetched + app.policy.weather.staleCacheHours * HOUR_MS);
  const windowEnd = iso(window.to);
  const rulesVersion = app.policy.weather.rulesVersion;
  transaction(app.db, () => {
    sql(app, 'DELETE FROM marine_readings WHERE dataset = ? AND target_at >= ? AND target_at < ?').run(
      dataset.id,
      iso(window.from),
      windowEnd,
    );
    const insert = sql(
      app,
      `INSERT INTO marine_readings (place_id, target_at, metric, dataset, dataset_label, provider, origin, scenario,
         priority, value, raw_value, raw_unit, alert, fetched_at, valid_until, rules_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of normalized.rows) {
      insert.run(
        row.placeId,
        row.targetAt,
        row.metric,
        dataset.id,
        dataset.label,
        provider.name,
        origin,
        scenarioOf(mode),
        priority,
        row.value,
        row.rawValue,
        row.rawUnit,
        row.alert,
        fetchedAt,
        origin === 'fixed' ? windowEnd : (row.validUntil ?? staleLimit),
        rulesVersion,
      );
    }
    sql(
      app,
      `INSERT INTO marine_dataset_status (dataset, label, provider, origin, last_success_at, last_count)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (dataset) DO UPDATE SET label = excluded.label, provider = excluded.provider,
         origin = excluded.origin, last_success_at = excluded.last_success_at, last_count = excluded.last_count`,
    ).run(dataset.id, dataset.label, provider.name, origin, fetchedAt, normalized.rows.length);
  });
  return { ...result, ok: true, readings: normalized.rows.length, missing: normalized.missing, failure: null };
}

/**
 * The collection batch (NFR-04). `live`: every dataset of the connected provider for every place;
 * `fixed`: the scenario's readings and its whole 합성 이동시간 table. A dataset's readings of the
 * collected hours are replaced in one transaction, so repeated runs and restarts leave one row per
 * (place, target hour, metric, dataset). Afterwards the stored assessments are re-computed and
 * every `onMarineDataRefreshed` listener is called — also when a dataset failed, because the
 * listeners decide what a missing refresh means.
 */
export async function collectMarineData(app: AppContext): Promise<CollectionSummary> {
  const mode = dataMode(app);
  const generation = app.generation;
  const started = app.clock.now();
  const window = collectionWindow(app, started);
  const provider = providerFor(app, mode);
  const places = providerPlaces(app);
  const datasets: DatasetCollection[] = [];
  const summary = (aborted: boolean, assessments: number): CollectionSummary => ({
    mode,
    startedAt: started.toISOString(),
    finishedAt: app.clock.now().toISOString(),
    window: { from: iso(window.from), to: iso(window.to) },
    datasets,
    failure: provider ? null : NOT_CONNECTED,
    assessments,
    aborted,
  });

  if (provider) {
    for (const [priority, dataset] of provider.datasets.entries()) {
      const collected = await collectDataset(app, mode, provider, dataset, priority, places, window, generation);
      if (!collected) return summary(true, 0);
      datasets.push(collected);
    }
    if (mode.mode === 'fixed') {
      const pairs = DISTRICTS.flatMap((district) => places.map((place) => ({ fromDistrict: district.id, placeId: place.id })));
      await ensureTravelEstimates(app, pairs);
    }
  }
  if (app.generation !== generation) return summary(true, 0);

  const assessments = recomputeAssessments(app, places, window);
  const result = summary(false, assessments);
  writeState(app, LAST_COLLECTION_KEY, JSON.stringify({ at: result.finishedAt, mode: dataModeKey(mode) }));
  for (const listener of [...app.marine.listeners]) {
    try {
      await listener(result);
    } catch (error) {
      // One listener's failure must not keep the others from hearing about the refresh.
      console.error('해양·기상 자료 갱신 알림을 처리하지 못했습니다', error);
    }
  }
  return result;
}

/** Calls `listener` after every finished batch. Returns the function that removes it. */
export function onMarineDataRefreshed(
  app: AppContext,
  listener: (summary: CollectionSummary) => void | Promise<void>,
): () => void {
  app.marine.listeners.add(listener);
  return () => {
    app.marine.listeners.delete(listener);
  };
}

/** Queues the batch as background work; a batch already waiting absorbs the new one. */
export function scheduleCollection(app: AppContext): void {
  app.jobs.enqueue(
    COLLECT_JOB,
    async () => {
      await collectMarineData(app);
    },
    { coalesce: true },
  );
}

function lastCollection(app: AppContext): { at: string; mode: string } | null {
  const stored = readState(app, LAST_COLLECTION_KEY);
  return stored === null ? null : (JSON.parse(stored) as { at: string; mode: string });
}

/**
 * Whether a batch is due by the demo clock: none ran yet (first start, demo reset), the mode
 * changed since, the collection interval passed, or the clock was set back.
 */
export function collectionDue(app: AppContext): boolean {
  const last = lastCollection(app);
  if (!last || last.mode !== dataModeKey(dataMode(app))) return true;
  const elapsed = app.clock.now().getTime() - Date.parse(last.at);
  return elapsed < 0 || elapsed >= app.policy.weather.collectMinutes * MINUTE_MS;
}

// ---------- Reading what is stored ----------

interface UsedReading {
  value: number;
  note: SourceNote;
}

interface HourData {
  metrics: Partial<Record<MarineMetric, UsedReading>>;
  alerts: { message: string; note: SourceNote }[];
}

/** Usable readings by target hour (epoch milliseconds). */
type Readings = ReadonlyMap<number, HourData>;

interface ReadingRow {
  target_at: string;
  metric: MarineMetric | 'alert';
  dataset: string;
  dataset_label: string;
  provider: string;
  origin: 'live' | 'fixed';
  value: number;
  alert: string | null;
  fetched_at: string;
  valid_until: string;
}

/** How a stored reading may be used now, or null when it may not be used at all. */
function readingState(app: AppContext, row: ReadingRow, now: number): { origin: DataOrigin; validUntil: string } | null {
  if (row.origin === 'fixed') return { origin: 'fixed', validUntil: row.valid_until };
  const fetched = Date.parse(row.fetched_at);
  const declared = Date.parse(row.valid_until);
  // The demo clock was set back to before this fetch: in this timeline it has not happened.
  if (now < fetched) return null;
  const freshUntil = Math.min(fetched + app.policy.weather.cacheTtlMinutes * MINUTE_MS, declared);
  if (now <= freshUntil) return { origin: 'live', validUntil: iso(freshUntil) };
  const staleUntil = Math.min(fetched + app.policy.weather.staleCacheHours * HOUR_MS, declared);
  if (now <= staleUntil) return { origin: 'cache', validUntil: iso(staleUntil) };
  return null;
}

/**
 * The usable readings of a place per target hour in [from, to), of the current mode only. Per
 * metric a fresh reading wins over a cached one, then the dataset with the lower priority number.
 */
function usableReadings(app: AppContext, placeId: string, from: number, to: number, now: number): Readings {
  const mode = dataMode(app);
  const rows = sql(
    app,
    `SELECT target_at, metric, dataset, dataset_label, provider, origin, value, alert, fetched_at, valid_until
     FROM marine_readings
     WHERE place_id = ? AND target_at >= ? AND target_at < ? AND origin = ? AND scenario IS ?
     ORDER BY target_at, metric, priority, dataset`,
  ).all(placeId, iso(from), iso(to), baseOrigin(mode), scenarioOf(mode)) as unknown as ReadingRow[];
  const failures = new Map(
    (
      sql(app, 'SELECT dataset, last_failure_at, last_failure FROM marine_dataset_status').all() as unknown as {
        dataset: string;
        last_failure_at: string | null;
        last_failure: string | null;
      }[]
    ).map((status) => [status.dataset, status]),
  );

  const hours = new Map<number, HourData>();
  for (const row of rows) {
    const state = readingState(app, row, now);
    if (!state) continue;
    let failure: string | null = null;
    if (state.origin === 'cache') {
      const status = failures.get(row.dataset);
      failure = status?.last_failure_at && status.last_failure_at >= row.fetched_at ? status.last_failure : NOT_REFRESHED;
    }
    const note: SourceNote = {
      provider: row.provider,
      dataset: row.dataset_label,
      origin: state.origin,
      fetchedAt: row.fetched_at,
      validUntil: state.validUntil,
      failure,
    };
    const target = Date.parse(row.target_at);
    let hour = hours.get(target);
    if (!hour) {
      hour = { metrics: {}, alerts: [] };
      hours.set(target, hour);
    }
    if (row.metric === 'alert') {
      if (row.alert !== null) hour.alerts.push({ message: row.alert, note });
      continue;
    }
    const chosen = hour.metrics[row.metric];
    if (!chosen || (chosen.note.origin === 'cache' && state.origin === 'live')) {
      hour.metrics[row.metric] = { value: row.value, note };
    }
  }
  return hours;
}

/** The target hours an activity from `start` to `end` covers: every hour it overlaps. */
function activityHours(start: number, end: number): number[] {
  const hours: number[] = [];
  for (let hour = floorHour(start); hour < end; hour += HOUR_MS) hours.push(hour);
  return hours;
}

/** One note per dataset and origin: the oldest fetch and the earliest validity among its readings. */
function mergeSources(notes: readonly SourceNote[]): SourceNote[] {
  const merged: SourceNote[] = [];
  for (const note of notes) {
    const earlier = merged.find(
      (source) => source.dataset === note.dataset && source.provider === note.provider && source.origin === note.origin,
    );
    if (!earlier) {
      merged.push({ ...note });
      continue;
    }
    if (note.fetchedAt < earlier.fetchedAt) earlier.fetchedAt = note.fetchedAt;
    if (note.validUntil < earlier.validUntil) earlier.validUntil = note.validUntil;
    earlier.failure ??= note.failure;
  }
  return merged;
}

interface AssessmentQuery {
  placeId: string;
  category: MarineCategoryId;
  tier: SkillTier;
  startsAt: Date;
}

/** The readings of an activity time, hour by hour, and the sources they came from. */
interface Evidence {
  start: number;
  end: number;
  hours: HourlyReading[];
  sources: SourceNote[];
}

function activityEvidence(data: Readings, start: number, end: number): Evidence {
  const used: SourceNote[] = [];
  const hours: HourlyReading[] = activityHours(start, end).map((instant) => {
    const hour = data.get(instant);
    const valueOf = (metric: MarineMetric): number | null => {
      const reading = hour?.metrics[metric];
      if (!reading) return null;
      used.push(reading.note);
      return reading.value;
    };
    for (const alert of hour?.alerts ?? []) used.push(alert.note);
    return {
      at: iso(instant),
      waveHeightM: valueOf('waveHeightM'),
      windSpeedMs: valueOf('windSpeedMs'),
      precipProbPct: valueOf('precipProbPct'),
      activityIndex: valueOf('activityIndex'),
      alerts: (hour?.alerts ?? []).map((alert) => alert.message),
    };
  });
  return { start, end, hours, sources: mergeSources(used) };
}

/** Judges the evidence for one tier. `emptyOrigin` is the origin of an assessment without any source. */
function buildAssessment(
  app: AppContext,
  target: { placeId: string; category: MarineCategoryId; tier: SkillTier },
  evidence: Evidence,
  emptyOrigin: DataOrigin,
  assessedAt: string,
): ActivityAssessment {
  const { sources } = evidence;
  return {
    placeId: target.placeId,
    category: target.category,
    tier: target.tier,
    startsAt: iso(evidence.start),
    endsAt: iso(evidence.end),
    ...judgeActivity(activityRuleSettings(app.policy), target.category, target.tier, evidence.hours),
    origin: sources.some((source) => source.origin === 'cache') ? 'cache' : (sources[0]?.origin ?? emptyOrigin),
    // A copy: the evidence is shared by the assessments of both tiers.
    sources: sources.map((source) => ({ ...source })),
    assessedAt,
  };
}

/**
 * Stores the assessment unless `storedDetail` (the row's current detail, null when there is no
 * row) already holds the same result: an unchanged re-assessment rewrites nothing.
 */
function storeAssessment(app: AppContext, assessment: ActivityAssessment, storedDetail: string | null): void {
  const { assessedAt, ...result } = assessment;
  const detail = JSON.stringify(result);
  if (storedDetail === detail) return;
  sql(
    app,
    `INSERT INTO activity_assessments (place_id, category, tier, starts_at, ends_at, verdict, score, origin,
       rules_version, assessed_at, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (place_id, category, tier, starts_at) DO UPDATE SET ends_at = excluded.ends_at,
       verdict = excluded.verdict, score = excluded.score, origin = excluded.origin,
       rules_version = excluded.rules_version, assessed_at = excluded.assessed_at, detail = excluded.detail`,
  ).run(
    assessment.placeId,
    assessment.category,
    assessment.tier,
    assessment.startsAt,
    assessment.endsAt,
    assessment.verdict,
    assessment.score,
    assessment.origin,
    assessment.rulesVersion,
    assessedAt,
    detail,
  );
}

/**
 * 활동 가능 판정 of a place, category, 숙련도 tier and start time over the whole activity time, from the
 * stored readings only (never the network). The result is stored (one row per 포인트·종목·숙련도·시각)
 * and returned. `unknown` when a required 파고·풍속·강수 reading of any hour is missing, expired or
 * older than the stale limit.
 */
export function assessActivity(app: AppContext, query: AssessmentQuery): ActivityAssessment {
  const start = query.startsAt.getTime();
  if (!Number.isFinite(start) || !isMarineCategory(query.category) || !SKILL_TIERS.some((tier) => tier.id === query.tier)) {
    throw new Error('활동 가능 판정에는 해양 종목, 숙련도 구분과 유효한 시작 시각이 필요합니다.');
  }
  // A place that does not exist is a caller's mistake, not a place without data.
  if (!sql(app, "SELECT 1 FROM venues WHERE id = ? AND kind = 'point'").get(query.placeId)) {
    throw new Error(`활동 포인트를 찾을 수 없습니다: ${query.placeId}`);
  }
  const now = app.clock.now().getTime();
  const end = start + app.policy.matching.activityMinutes[query.category] * MINUTE_MS;
  const evidence = activityEvidence(usableReadings(app, query.placeId, floorHour(start), end, now), start, end);
  const assessment = buildAssessment(app, query, evidence, baseOrigin(dataMode(app)), iso(now));
  const stored = sql(
    app,
    'SELECT detail FROM activity_assessments WHERE place_id = ? AND category = ? AND tier = ? AND starts_at = ?',
  ).get(query.placeId, query.category, query.tier, assessment.startsAt) as { detail: string } | undefined;
  storeAssessment(app, assessment, stored?.detail ?? null);
  return assessment;
}

function hasRequired(data: Readings, start: number, end: number): boolean {
  for (let hour = floorHour(start); hour < end; hour += HOUR_MS) {
    const metrics = data.get(hour)?.metrics;
    if (!metrics || !REQUIRED_MARINE_METRICS.every((metric) => metrics[metric] !== undefined)) return false;
  }
  return true;
}

/**
 * The start times in [from, to), one per 후보 시간 간격, whose whole activity time has a usable
 * 파고·풍속·강수 reading — so a search only explores hours that really have a forecast.
 */
export function assessableStarts(
  app: AppContext,
  query: { placeId: string; category: MarineCategoryId; from: Date; to: Date },
): Date[] {
  const step = app.policy.matching.slotMinutes * MINUTE_MS;
  const duration = app.policy.matching.activityMinutes[query.category] * MINUTE_MS;
  const first = Math.ceil(query.from.getTime() / step) * step;
  const last = query.to.getTime();
  if (!Number.isFinite(first) || !Number.isFinite(last) || first >= last) return [];
  const data = usableReadings(app, query.placeId, floorHour(first), last + duration, app.clock.now().getTime());
  const starts: Date[] = [];
  for (let start = first; start < last; start += step) {
    if (hasRequired(data, start, start + duration)) starts.push(new Date(start));
  }
  return starts;
}

/**
 * Re-computes the stored assessments of every 포인트 for both tiers: every start the new readings
 * make assessable, and every start assessed before (which may now have no verdict). Returns the
 * number of assessments computed.
 */
function recomputeAssessments(app: AppContext, places: readonly ProviderPlace[], window: Window): number {
  const now = app.clock.now().getTime();
  const assessedAt = iso(now);
  const emptyOrigin = baseOrigin(dataMode(app));
  const step = app.policy.matching.slotMinutes * MINUTE_MS;
  let computed = 0;
  transaction(app.db, () => {
    for (const place of places) {
      if (place.kind !== 'point' || !isMarineCategory(place.category)) continue;
      const category = place.category;
      const duration = app.policy.matching.activityMinutes[category] * MINUTE_MS;
      const data = usableReadings(app, place.id, window.from, window.to + duration, now);
      const stored = new Map(
        (
          sql(
            app,
            'SELECT starts_at, tier, detail FROM activity_assessments WHERE place_id = ? AND category = ? AND starts_at >= ? AND starts_at < ?',
          ).all(place.id, category, iso(window.from), iso(window.to)) as { starts_at: string; tier: string; detail: string }[]
        ).map((row) => [`${Date.parse(row.starts_at)}|${row.tier}`, row.detail]),
      );
      const starts = new Set<number>();
      for (let start = Math.ceil(window.from / step) * step; start < window.to; start += step) {
        if (hasRequired(data, start, start + duration)) starts.add(start);
      }
      for (const key of stored.keys()) starts.add(Number(key.slice(0, key.indexOf('|'))));
      for (const start of [...starts].sort((a, b) => a - b)) {
        const evidence = activityEvidence(data, start, start + duration);
        for (const tier of SKILL_TIERS) {
          const assessment = buildAssessment(app, { placeId: place.id, category, tier: tier.id }, evidence, emptyOrigin, assessedAt);
          storeAssessment(app, assessment, stored.get(`${start}|${tier.id}`) ?? null);
          computed += 1;
        }
      }
    }
  });
  return computed;
}

/** 강수확률 of a place at the hour of `at` with its source, or null when no usable reading is stored. */
export function precipitationAt(app: AppContext, placeId: string, at: Date): RainForecast | null {
  const hour = floorHour(at.getTime());
  if (!Number.isFinite(hour)) return null;
  const reading = usableReadings(app, placeId, hour, hour + HOUR_MS, app.clock.now().getTime()).get(hour)?.metrics.precipProbPct;
  return reading ? { precipProbPct: reading.value, source: reading.note } : null;
}

// ---------- Travel ----------

interface TravelRow {
  status: 'ok' | 'no_route' | 'failed';
  minutes: number | null;
  provider: string;
  fetched_at: string;
  failure: string | null;
}

function travelProviderName(app: AppContext, mode: DataMode): string {
  return mode.mode === 'fixed' ? SYNTHETIC_TRAVEL_PROVIDER : (app.marine.liveProvider?.travelName ?? '미연결');
}

/**
 * The stored 출발 구·군 → place travel time of the current mode. `unavailable` with `minutes: null`
 * when none is stored or the last attempt failed — never 0 minutes. `ensureTravelEstimates` stores it.
 */
export function travelEstimate(app: AppContext, fromDistrict: DistrictId, placeId: string): TravelEstimate {
  const mode = dataMode(app);
  const origin = baseOrigin(mode);
  const row = sql(
    app,
    'SELECT status, minutes, provider, fetched_at, failure FROM travel_estimates WHERE from_district = ? AND place_id = ? AND origin = ?',
  ).get(fromDistrict, placeId, origin) as unknown as TravelRow | undefined;
  const base = { fromDistrict, placeId, origin };
  if (!row) {
    return { ...base, status: 'unavailable', minutes: null, provider: travelProviderName(app, mode), fetchedAt: null, failure: NOT_FETCHED };
  }
  if (row.status === 'failed') {
    return { ...base, status: 'unavailable', minutes: null, provider: row.provider, fetchedAt: row.fetched_at, failure: row.failure };
  }
  return { ...base, status: row.status, minutes: row.minutes, provider: row.provider, fetchedAt: row.fetched_at, failure: null };
}

/**
 * Stores the travel time of every pair that has none yet or whose last attempt failed, from the
 * provider of the current mode (`fixed`: the 합성 이동시간 table). A stored `ok` or `no_route` is kept:
 * it is not a value that changes between batches. A failure is stored with its reason and asked
 * again next time.
 */
export async function ensureTravelEstimates(
  app: AppContext,
  pairs: readonly { fromDistrict: DistrictId; placeId: string }[],
): Promise<void> {
  const mode = dataMode(app);
  const origin = baseOrigin(mode);
  const provider = providerFor(app, mode);
  const generation = app.generation;
  const places = new Map(providerPlaces(app).map((place) => [place.id, place]));
  const answered = new Set(
    (
      sql(app, "SELECT from_district, place_id FROM travel_estimates WHERE origin = ? AND status <> 'failed'").all(origin) as {
        from_district: string;
        place_id: string;
      }[]
    ).map((row) => `${row.from_district}|${row.place_id}`),
  );
  const results: { fromDistrict: string; placeId: string; row: TravelRow }[] = [];
  for (const pair of pairs) {
    if (!isDistrictId(pair.fromDistrict)) throw new Error(`알 수 없는 출발 구·군입니다: ${pair.fromDistrict}`);
    const place = places.get(pair.placeId);
    if (!place) throw new Error(`이동시간을 구할 장소를 찾을 수 없습니다: ${pair.placeId}`);
    const key = `${pair.fromDistrict}|${pair.placeId}`;
    if (answered.has(key)) continue;
    answered.add(key);

    const row: TravelRow = { status: 'failed', minutes: null, provider: provider?.travelName ?? '미연결', fetched_at: '', failure: NOT_CONNECTED };
    if (provider) {
      try {
        const result = await provider.travel({ fromDistrict: pair.fromDistrict, place, now: app.clock.now() });
        if (result.status === 'no_route') {
          row.status = 'no_route';
          row.failure = null;
        } else if (result.status === 'ok' && Number.isFinite(result.minutes) && result.minutes > 0) {
          row.status = 'ok';
          row.minutes = Math.max(1, Math.round(result.minutes));
          row.failure = null;
        } else {
          // Zero, negative or missing minutes are not a travel time.
          throw new ProviderError('이동시간 값이 올바르지 않습니다.');
        }
      } catch (error) {
        row.failure = failureReason(error);
      }
    }
    row.fetched_at = app.clock.now().toISOString();
    results.push({ fromDistrict: pair.fromDistrict, placeId: pair.placeId, row });
  }
  if (results.length === 0 || app.generation !== generation) return;
  transaction(app.db, () => {
    const upsert = sql(
      app,
      `INSERT INTO travel_estimates (from_district, place_id, origin, status, minutes, provider, fetched_at, failure)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (from_district, place_id, origin) DO UPDATE SET status = excluded.status, minutes = excluded.minutes,
         provider = excluded.provider, fetched_at = excluded.fetched_at, failure = excluded.failure`,
    );
    for (const { fromDistrict, placeId, row } of results) {
      upsert.run(fromDistrict, placeId, origin, row.status, row.minutes, row.provider, row.fetched_at, row.failure);
    }
  });
}

// ---------- Status ----------

/**
 * The data sources of the current mode for the status screen and the source labels. A dataset
 * shows its last success and its last failure with the reason; `live` without a connected
 * provider is 미연결 with no dataset at all — never a success.
 */
export function marineDataStatus(app: AppContext): MarineDataStatus {
  const mode = dataMode(app);
  const origin = baseOrigin(mode);
  const provider = providerFor(app, mode);
  const stored = new Map(
    (
      sql(app, 'SELECT dataset, last_success_at, last_failure_at, last_failure, last_count FROM marine_dataset_status').all() as unknown as {
        dataset: string;
        last_success_at: string | null;
        last_failure_at: string | null;
        last_failure: string | null;
        last_count: number;
      }[]
    ).map((row) => [row.dataset, row]),
  );
  const datasets: DatasetStatus[] = (provider?.datasets ?? []).map((dataset) => {
    const row = stored.get(dataset.id);
    return {
      dataset: dataset.id,
      label: dataset.label,
      provider: provider?.name ?? '',
      origin,
      lastSuccessAt: row?.last_success_at ?? null,
      lastFailureAt: row?.last_failure_at ?? null,
      lastFailure: row?.last_failure ?? null,
      readings: row?.last_count ?? 0,
    };
  });
  const travel = sql(
    app,
    `SELECT COALESCE(SUM(status <> 'failed'), 0) AS stored, COALESCE(SUM(status = 'failed'), 0) AS failed
     FROM travel_estimates WHERE origin = ?`,
  ).get(origin) as { stored: number; failed: number };
  const last = lastCollection(app);
  return {
    mode,
    modeLabel: dataModeLabel(mode),
    connected: provider !== null,
    note: provider ? null : NOT_CONNECTED,
    datasets,
    travel: { provider: travelProviderName(app, mode), origin, stored: travel.stored, failed: travel.failed },
    lastCollectedAt: last && last.mode === dataModeKey(mode) ? last.at : null,
    collecting: app.jobs.isPending(COLLECT_JOB),
  };
}
