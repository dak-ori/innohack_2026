// Unit conversion at the provider boundary. A reading is stored with the provider's own value
// and unit and with the value in the unit the rules use: 파고 m, 풍속 m/s, 강수확률 %, 활동 지수 0–100.
// An unknown unit or a value outside the physical range is a provider failure, never a guess.
import type { MarineMetric } from '../../../shared/marine.ts';
import { ProviderError } from './provider.ts';

interface MetricRule {
  /** Multiplier from each accepted unit to the rules' unit. */
  units: Readonly<Record<string, number>>;
  min: number;
  max: number;
  label: string;
}

const RULES: Record<MarineMetric, MetricRule> = {
  waveHeightM: { units: { m: 1, cm: 0.01 }, min: 0, max: 30, label: '파고' },
  windSpeedMs: { units: { 'm/s': 1, 'km/h': 1 / 3.6, kn: 1852 / 3600 }, min: 0, max: 100, label: '풍속' },
  precipProbPct: { units: { '%': 1 }, min: 0, max: 100, label: '강수확률' },
  activityIndex: { units: { 점: 1 }, min: 0, max: 100, label: '활동 지수' },
};

/** Removes binary floating-point noise from a conversion (21.6 km/h is exactly 6 m/s). */
const tidy = (value: number): number => Math.round(value * 1e6) / 1e6;

/** The value in the rules' unit. Throws `ProviderError` for an unknown unit or an impossible value. */
export function normalizeValue(metric: MarineMetric, rawValue: number, rawUnit: string): number {
  const rule = RULES[metric];
  const factor = rule.units[rawUnit];
  if (factor === undefined) throw new ProviderError(`${rule.label} 값의 단위(${rawUnit.slice(0, 12)})를 알 수 없습니다.`);
  const value = tidy(rawValue * factor);
  if (!Number.isFinite(value) || value < rule.min || value > rule.max) {
    throw new ProviderError(`${rule.label} 값이 유효 범위를 벗어났습니다.`);
  }
  return value;
}
