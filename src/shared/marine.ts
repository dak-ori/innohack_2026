// Sea, weather and travel data as the rest of the product sees it: places, the readings behind
// an activity assessment, the assessment itself and travel estimates. The data layer
// (src/server/services/marine-data.ts) produces these; matching, the weather monitor, the chat bot
// and the screens only consume them.
//
// This build ships one data provider: 합성 데이터 (synthetic fixed scenarios, no external call).
// Every shape that carries a value also carries its origin, so a synthetic value can never be
// shown as an agency's data.
import type { CategoryId, DistrictId, FishingTrait, MarineCategoryId, RegionId, SkillTier } from './domain.ts';

/**
 * Where a shown value came from. Every screen and message that shows a value shows this too:
 * `live` 실시간 공공데이터 (a connected real provider, fetched within the cache TTL),
 * `cache` 마지막 캐시 (the real provider did not refresh; the original fetch time is kept),
 * `fixed` 합성 데이터 (a fixed scenario — no external call, not a measurement or a forecast).
 */
export type DataOrigin = 'live' | 'cache' | 'fixed';

export const DATA_ORIGIN_LABELS: Record<DataOrigin, string> = {
  live: '실시간 공공데이터',
  cache: '마지막 캐시',
  fixed: '합성 데이터 (고정 시나리오)',
};

/** Provider name carried by every synthetic value. Never an agency name. */
export const SYNTHETIC_PROVIDER = '합성 데이터';
/** Provider name carried by every synthetic travel time. Never a routing service's name. */
export const SYNTHETIC_TRAVEL_PROVIDER = '합성 이동시간';

/** The fixed scenarios (NFR-06): reproducible without any external call. */
export const DATA_SCENARIOS = [
  { id: 'calm-week', label: '잔잔한 주' },
  { id: 'storm-week', label: '악천후 주' },
  { id: 'baseball-past', label: '과거 야구 일정' },
] as const;

export type DataScenarioId = (typeof DATA_SCENARIOS)[number]['id'];

/** `live` calls the connected real provider; `fixed` serves one synthetic scenario and calls nothing. */
export type DataMode = { mode: 'live' } | { mode: 'fixed'; scenario: DataScenarioId };

/** The mode a server uses when nothing else is configured: synthetic data, no key, no network. */
export const DEFAULT_DATA_MODE: DataMode = { mode: 'fixed', scenario: 'calm-week' };

export const isDataScenarioId = (value: unknown): value is DataScenarioId =>
  typeof value === 'string' && DATA_SCENARIOS.some((scenario) => scenario.id === value);

export const dataScenarioLabel = (id: DataScenarioId): string =>
  DATA_SCENARIOS.find((scenario) => scenario.id === id)?.label ?? id;

/** "live" or "fixed:<scenario>": the form stored in `app_state` and accepted in `DATA_MODE`. */
export const dataModeKey = (mode: DataMode): string => (mode.mode === 'live' ? 'live' : `fixed:${mode.scenario}`);

/** The mode a `dataModeKey` text names, or null when it names none. */
export function parseDataMode(text: string): DataMode | null {
  if (text === 'live') return { mode: 'live' };
  const scenario = text.startsWith('fixed:') ? text.slice('fixed:'.length) : null;
  return isDataScenarioId(scenario) ? { mode: 'fixed', scenario } : null;
}

/** "합성 데이터 (고정 시나리오) · 잔잔한 주" / "실시간 공공데이터" */
export const dataModeLabel = (mode: DataMode): string =>
  mode.mode === 'live' ? DATA_ORIGIN_LABELS.live : `${DATA_ORIGIN_LABELS.fixed} · ${dataScenarioLabel(mode.scenario)}`;

/** A 활동 포인트 or 구장 (kind 'legacy': 샘플 시설 of records from before the pivot). */
export interface PlaceView {
  id: string;
  name: string;
  category: CategoryId;
  kind: 'point' | 'stadium' | 'legacy';
  region: RegionId;
  district: DistrictId;
  lat: number;
  lng: number;
  /** 낚시 장소 특성; null for other categories. */
  trait: FishingTrait | null;
  /** 집결지 as shown to members. */
  meetingPoint: string | null;
  /** Where the name and coordinates were confirmed. */
  source: string | null;
}

/**
 * A map link for a place's 집결지, built from its public coordinates only (no key, no API call):
 * the 카카오맵 "지도 바로가기" address form `/link/map/<이름>,<위도>,<경도>`.
 */
export function placeMapUrl(place: Pick<PlaceView, 'name' | 'lat' | 'lng' | 'meetingPoint'>): string {
  // A comma separates the three parts of the address, so the label itself must not contain one.
  const label = (place.meetingPoint ?? place.name).replaceAll(',', ' ');
  return `https://map.kakao.com/link/map/${encodeURIComponent(label)},${place.lat},${place.lng}`;
}

/** One dataset behind a value, with its timing and whether the cache stood in. */
export interface SourceNote {
  /** "합성 데이터" for synthetic values; a real provider's own name otherwise. */
  provider: string;
  /** "합성 해황·기상 (잔잔한 주)" … */
  dataset: string;
  origin: DataOrigin;
  /** When the value was fetched from the provider (kept unchanged while the cache stands in). */
  fetchedAt: string;
  /** Until when the value may be used as it is shown (`live`: the TTL; `cache`: the stale limit). */
  validUntil: string;
  /** Why the cache stood in, or null. */
  failure: string | null;
}

export type ActivityBlockCode = 'wave_over' | 'wind_over' | 'rain_over' | 'score_low' | 'provider_alert';

/** One reason a candidate is 차단: the value, the limit it broke and a Korean sentence. */
export interface ActivityBlock {
  code: ActivityBlockCode;
  label: string;
  value: number | null;
  limit: number | null;
}

export type MarineMetric = 'waveHeightM' | 'windSpeedMs' | 'precipProbPct' | 'activityIndex';

export const MARINE_METRICS: readonly MarineMetric[] = ['waveHeightM', 'windSpeedMs', 'precipProbPct', 'activityIndex'];
/** Without all three there is no verdict; the provider's 활동 지수 is optional. */
export const REQUIRED_MARINE_METRICS: readonly MarineMetric[] = ['waveHeightM', 'windSpeedMs', 'precipProbPct'];

export const MARINE_METRIC_LABELS: Record<MarineMetric, { label: string; unit: string }> = {
  waveHeightM: { label: '파고', unit: 'm' },
  windSpeedMs: { label: '풍속', unit: 'm/s' },
  precipProbPct: { label: '강수확률', unit: '%' },
  activityIndex: { label: '제공기관 활동 지수', unit: '점' },
};

/** The caption every screen and message shows next to an assessment. */
export const ASSESSMENT_CAPTION = '시연용 적합도 기준 — 공식 활동 허가나 안전 보장이 아닙니다';

/**
 * 활동 가능 판정 of one place, category, 숙련도 tier and activity time, under the 시연용 적합도 기준
 * (demo rules — not an official permission or a safety guarantee). The worst value over the whole
 * activity time decides. A broken limit or a provider alert blocks no matter how high the score is.
 */
export interface ActivityAssessment {
  placeId: string;
  category: MarineCategoryId;
  tier: SkillTier;
  startsAt: string;
  endsAt: string;
  /**
   * `eligible` 통과 (every limit met and score at or above the minimum), `blocked` 차단,
   * `unknown` 판정 없음: a required 파고·풍속·강수 forecast is missing or no longer valid.
   */
  verdict: 'eligible' | 'blocked' | 'unknown';
  /** 활동 가능 점수 0–100; null when the verdict is `unknown`. */
  score: number | null;
  /** The four 적합도 terms (0–100); `index` is null when the provider index is missing. */
  components: { wave: number | null; wind: number | null; rain: number | null; index: number | null };
  /** The least favourable values over the activity time. */
  worst: Record<MarineMetric, number | null>;
  /** The limits of this category and tier, and the minimum score. */
  limits: { waveHeightM: number; windSpeedMs: number; precipProbPct: number; minScore: number };
  blocks: ActivityBlock[];
  /** Metrics that were missing (a missing optional index renormalizes the weights). */
  missing: MarineMetric[];
  /** The least trustworthy origin among the sources: `cache` when any source is cached. */
  origin: DataOrigin;
  sources: SourceNote[];
  rulesVersion: number;
  assessedAt: string;
}

export const VERDICT_LABELS: Record<ActivityAssessment['verdict'], string> = {
  eligible: '통과',
  blocked: '차단',
  unknown: '판정 없음',
};

/**
 * 출발지 → 포인트 one-way travel time. `minutes` is null unless `status` is `ok`: a failed or
 * missing route is never treated as zero minutes, and a synthetic time is never shown as a real
 * route.
 */
export interface TravelEstimate {
  fromDistrict: DistrictId;
  placeId: string;
  status: 'ok' | 'no_route' | 'unavailable';
  minutes: number | null;
  origin: DataOrigin;
  /** "합성 이동시간" for synthetic values; a real routing provider's own name otherwise. */
  provider: string;
  fetchedAt: string | null;
  failure: string | null;
}

/** 강수확률 of a place and hour with its source (the 구장's 우천 위험 is derived from it). */
export interface RainForecast {
  precipProbPct: number;
  source: SourceNote;
}

/** 야구 우천 위험 from the 구장's 강수확률. It never cancels a game by itself. */
export type RainRisk = 'low' | 'medium' | 'high';

export const RAIN_RISK_LABELS: Record<RainRisk, string> = { low: '낮음', medium: '보통', high: '높음' };

/** What one dataset did in one collection batch. */
export interface DatasetCollection {
  dataset: string;
  label: string;
  provider: string;
  ok: boolean;
  /** Readings stored by this batch (0 when it failed: the earlier readings stay as they were). */
  readings: number;
  /** Values the provider reported as missing (결측). */
  missing: number;
  failure: string | null;
}

/** The result of one collection batch (`collectMarineData`). */
export interface CollectionSummary {
  mode: DataMode;
  startedAt: string;
  finishedAt: string;
  /** Target hours asked of every dataset: `from` included, `to` excluded. */
  window: { from: string; to: string };
  datasets: DatasetCollection[];
  /** Why nothing could be collected at all (no connected provider), or null. */
  failure: string | null;
  /** Assessments stored or refreshed after the collection. */
  assessments: number;
  /** True when a demo reset arrived during the batch: nothing more was written or announced. */
  aborted: boolean;
}

/** One dataset on the status screen. A dataset without a success is never shown as connected data. */
export interface DatasetStatus {
  dataset: string;
  label: string;
  provider: string;
  origin: DataOrigin;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailure: string | null;
  /** Readings stored by the last successful batch. */
  readings: number;
}

export interface MarineDataStatus {
  mode: DataMode;
  modeLabel: string;
  /** False in `live` mode while no real provider is connected (미연결·미검증). */
  connected: boolean;
  /** Why the current mode has no data source, or null. */
  note: string | null;
  datasets: DatasetStatus[];
  travel: { provider: string; origin: DataOrigin; stored: number; failed: number };
  lastCollectedAt: string | null;
  /** A collection batch is queued or running. */
  collecting: boolean;
}
