// 샘플 기상정보: a deterministic sample weather and sea-state dataset. No weather or sea-state
// service is called. Each (district, Seoul date) pair always yields the same values: a monthly
// 부울경 temperature normal plus variation from the seed PRNG keyed by the pair. Wave height exists
// only for coastal districts; an inland district has none (never a made-up sea state).
import type { DistrictId } from '../shared/domain.ts';
import { prng } from './prng.ts';

export interface SampleWeather {
  /** Seoul date "YYYY-MM-DD". */
  date: string;
  district: DistrictId;
  temperatureC: number;
  precipitationChancePct: number;
  windMs: number;
  /** Null for an inland district. */
  waveHeightM: number | null;
}

/** Approximate monthly mean temperature (°C) on the 부울경 coast, January first. */
const MONTHLY_MEAN_C = [3, 5, 9, 14, 18, 21, 25, 26, 23, 18, 12, 6] as const;

/** Districts on the sea, which therefore have a wave height. */
const COASTAL: ReadonlySet<DistrictId> = new Set<DistrictId>([
  'busan-jung', 'busan-seo', 'busan-dong', 'busan-yeongdo', 'busan-nam', 'busan-haeundae', 'busan-saha',
  'busan-gangseo', 'busan-suyeong', 'busan-gijang',
  'ulsan-nam', 'ulsan-dong', 'ulsan-buk', 'ulsan-ulju',
  'gyeongnam-changwon', 'gyeongnam-tongyeong', 'gyeongnam-sacheon', 'gyeongnam-geoje', 'gyeongnam-goseong',
  'gyeongnam-namhae', 'gyeongnam-hadong',
]);

/** FNV-1a: a stable 32-bit seed from the (district, date) pair. */
function seedOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

export function sampleWeather(district: DistrictId, date: string): SampleWeather {
  const month = Number(date.slice(5, 7));
  const mean = MONTHLY_MEAN_C[month - 1];
  if (mean === undefined) throw new Error(`invalid date for 샘플 기상정보: ${date}`);
  const random = prng(seedOf(`${district}|${date}`));
  const coastal = COASTAL.has(district);
  const temperatureC = Math.round(mean + (random() - 0.5) * 6 - (coastal ? 0 : 1));
  const precipitationChancePct = Math.round(random() * 7) * 10;
  const windMs = oneDecimal(1 + random() * 6 + (coastal ? 1.5 : 0));
  const wave = oneDecimal(0.3 + random() * 2);
  return { date, district, temperatureC, precipitationChancePct, windMs, waveHeightM: coastal ? wave : null };
}
