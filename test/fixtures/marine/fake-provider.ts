// Test fixture: a scripted `DataProvider` for `live` mode. It stands in for a real provider that
// does not exist yet — its shapes follow the provider interface of this repository, not any
// agency's API, and nothing here was recorded from a real response.
import type {
  DataProvider,
  ProviderReading,
  ReadingsRequest,
  TravelRequest,
  TravelResult,
} from '../../../src/server/integrations/marine/provider.ts';
import type { MarineMetric } from '../../../src/shared/marine.ts';

export interface FakeDataset {
  id: string;
  label: string;
  /** Returns the readings of one batch, or throws to fail the dataset. */
  read: (request: ReadingsRequest) => ProviderReading[] | Promise<ProviderReading[]>;
}

export interface FakeProvider extends DataProvider {
  /** Dataset ids in the order `readings` was called. */
  readingCalls: string[];
  /** "from→place" in the order `travel` was called. */
  travelCalls: string[];
}

export function createFakeProvider(script: {
  datasets: FakeDataset[];
  travel?: (request: TravelRequest) => TravelResult | Promise<TravelResult>;
}): FakeProvider {
  const provider: FakeProvider = {
    name: '테스트 제공자',
    travelName: '테스트 길찾기',
    datasets: script.datasets.map(({ id, label }) => ({ id, label })),
    readingCalls: [],
    travelCalls: [],
    async readings(request) {
      provider.readingCalls.push(request.dataset);
      const dataset = script.datasets.find((candidate) => candidate.id === request.dataset);
      if (!dataset) throw new Error(`unknown fake dataset ${request.dataset}`);
      return dataset.read(request);
    },
    async travel(request) {
      provider.travelCalls.push(`${request.fromDistrict}→${request.place.id}`);
      if (!script.travel) throw new Error('the fake provider has no travel script');
      return script.travel(request);
    },
  };
  return provider;
}

/** A provider value with its unit, or null for a value the provider reports as missing. */
export type Raw = [value: number | null, unit: string];

/** Readings of one place for the given target hours: the same values at every hour. */
export function hourly(
  placeId: string,
  targets: readonly string[],
  values: Partial<Record<MarineMetric, Raw>>,
  validUntil?: string,
): ProviderReading[] {
  return targets.flatMap((targetAt) =>
    (Object.entries(values) as [MarineMetric, Raw][]).map(([metric, [rawValue, rawUnit]]) => ({
      placeId,
      targetAt,
      metric,
      rawValue,
      rawUnit,
      ...(validUntil === undefined ? {} : { validUntil }),
    })),
  );
}
