// The one boundary between the product and a source of sea, weather and travel data.
//
// This build ships a single implementation: the synthetic provider (fixed scenarios, see
// ../../services/marine-scenarios.ts). A real provider — public sea/weather APIs and a routing
// API — is added later by implementing `DataProvider` and assigning it to `app.marine.liveProvider`;
// nothing else in the data layer changes. See docs/public-data.md.
import type { DistrictId } from '../../../shared/domain.ts';
import type { CollectionSummary, DataMode, MarineMetric } from '../../../shared/marine.ts';
import { DEFAULT_DATA_MODE } from '../../../shared/marine.ts';

/** A place as a provider sees it: its public coordinates only, never a member's location. */
export interface ProviderPlace {
  id: string;
  kind: 'point' | 'stadium';
  category: string;
  district: DistrictId;
  lat: number;
  lng: number;
}

/** One dataset a provider serves. Each is collected, stored and reported on its own. */
export interface ProviderDataset {
  /** Stable key (part of a stored reading's identity). */
  id: string;
  /** Shown as the source of the values, e.g. "합성 해황·기상 (잔잔한 주)". */
  label: string;
}

/**
 * One value for one place and one target hour, exactly as the provider reported it. The data
 * layer converts the unit; an adapter never does, so the stored raw value stays the provider's.
 */
export interface MetricReading {
  placeId: string;
  /** The hour the value is for (an ISO instant on the hour). */
  targetAt: string;
  metric: MarineMetric;
  /** The provider's number, or null when the provider reports the value as missing (결측). */
  rawValue: number | null;
  /** The provider's unit: 파고 `m`·`cm`, 풍속 `m/s`·`km/h`·`kn`, 강수확률 `%`, 활동 지수 `점` (0–100). */
  rawUnit: string;
  /** Until when the provider says the value holds, when it says so. */
  validUntil?: string | null;
}

/** A provider-declared alert or control in force at a place for one hour (이안류 위험, 풍랑특보 …). */
export interface AlertReading {
  placeId: string;
  targetAt: string;
  metric: 'alert';
  /** The provider's own wording, shown as it is. */
  message: string;
  validUntil?: string | null;
}

export type ProviderReading = MetricReading | AlertReading;

export interface ReadingsRequest {
  dataset: string;
  places: readonly ProviderPlace[];
  /** Target hours wanted: `from` included, `to` excluded. A provider returns what it has in between. */
  from: Date;
  to: Date;
  /** The demo clock's now. */
  now: Date;
}

export interface TravelRequest {
  fromDistrict: DistrictId;
  place: ProviderPlace;
  now: Date;
}

/** `no_route`: the provider answered that no route exists. A failure is thrown, never returned as 0. */
export type TravelResult = { status: 'ok'; minutes: number } | { status: 'no_route' };

export interface DataProvider {
  /** Shown as the provider of every reading ("합성 데이터"; a real provider's own name). */
  readonly name: string;
  /** Shown as the provider of every travel estimate ("합성 이동시간"; a routing service's name). */
  readonly travelName: string;
  /** In priority order: when two datasets carry the same metric, the earlier one is used. */
  readonly datasets: readonly ProviderDataset[];
  /** Readings of one dataset. Throws `ProviderError` when the dataset cannot be read. */
  readings(request: ReadingsRequest): Promise<ProviderReading[]>;
  /** One-way travel time. Throws `ProviderError` when it cannot be determined. */
  travel(request: TravelRequest): Promise<TravelResult>;
}

/**
 * A provider failure with a reason that is safe to store and show (Korean, no URL, key or
 * upstream payload). Any other exception is recorded as an unexpected failure without its text.
 */
export class ProviderError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = 'ProviderError';
    this.reason = reason;
  }
}

/** Per-process data state on `app.marine`: what a restart re-creates rather than stores. */
export interface MarineRuntime {
  /** The mode used while none is stored (`DATA_MODE` at startup; synthetic data by default). */
  defaultMode: DataMode;
  /** What `live` mode calls. null: no real provider is connected (미연결) — this build ships none. */
  liveProvider: DataProvider | null;
  /** Called after every finished collection batch. */
  listeners: Set<(summary: CollectionSummary) => void | Promise<void>>;
}

export const createMarineRuntime = (): MarineRuntime => ({
  defaultMode: DEFAULT_DATA_MODE,
  liveProvider: null,
  listeners: new Set(),
});
