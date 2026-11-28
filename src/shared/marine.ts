// Public sea, weather and map data as the rest of the product sees it: places, the readings behind
// an activity assessment, the assessment itself and travel estimates. The data layer
// (src/server/services/marine-data.ts) produces these; matching, the weather monitor, the chat bot
// and the screens only consume them.
import type { CategoryId, DistrictId, FishingTrait, MarineCategoryId, RegionId, SkillTier } from './domain.ts';

/**
 * Where a shown value came from. Every screen and message that shows a value shows this too:
 * `live` 실시간 공공데이터, `cache` 마지막 캐시 (the provider failed; the original fetch time is kept),
 * `fixed` 고정 시나리오 데이터 (no external call).
 */
export type DataOrigin = 'live' | 'cache' | 'fixed';

export const DATA_ORIGIN_LABELS: Record<DataOrigin, string> = {
  live: '실시간 공공데이터',
  cache: '마지막 캐시',
  fixed: '고정 시나리오 데이터',
};

/** The fixed scenarios (NFR-06): reproducible without any external call. */
export const DATA_SCENARIOS = [
  { id: 'calm-week', label: '잔잔한 주' },
  { id: 'storm-week', label: '악천후 주' },
  { id: 'baseball-past', label: '과거 야구 일정' },
] as const;

export type DataScenarioId = (typeof DATA_SCENARIOS)[number]['id'];

/** `live` calls the public providers; `fixed` serves one scenario and calls nothing. */
export type DataMode = { mode: 'live' } | { mode: 'fixed'; scenario: DataScenarioId };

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

/** One provider dataset behind an assessment, with its timing and whether the cache stood in. */
export interface SourceNote {
  /** "국립해양조사원", "기상청", "시나리오" … */
  provider: string;
  /** "바다낚시지수", "단기예보" … */
  dataset: string;
  origin: DataOrigin;
  /** When the value was fetched from the provider (kept unchanged while the cache stands in). */
  fetchedAt: string;
  /** Until when the provider's value is valid. */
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

/**
 * 출발지 → 포인트 one-way travel time. `minutes` is null unless `status` is `ok`: a failed or
 * missing route is never treated as zero minutes, and a straight-line guess is never shown as a
 * real route.
 */
export interface TravelEstimate {
  fromDistrict: DistrictId;
  placeId: string;
  status: 'ok' | 'no_route' | 'unavailable';
  minutes: number | null;
  origin: DataOrigin;
  /** "카카오모빌리티 길찾기", "시나리오 이동시간" … */
  provider: string;
  fetchedAt: string | null;
  failure: string | null;
}

/** 야구 우천 위험 from the 구장's 강수확률. It never cancels a game by itself. */
export type RainRisk = 'low' | 'medium' | 'high';

export const RAIN_RISK_LABELS: Record<RainRisk, string> = { low: '낮음', medium: '보통', high: '높음' };
