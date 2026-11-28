// 활동 가능 판정 rules: pure, no I/O. Matching and the later weather re-check both call
// `judgeActivity`, so a candidate and a confirmed meeting are judged by the same rules.
//
// 시연용 적합도 기준 (demo rules; not an official activity permission or a safety guarantee):
// - The least favourable value over the whole activity time decides.
// - 파고·풍속: a value equal to the tier's limit passes, a value above it blocks.
//   강수확률 at or above the block percent blocks.
// - 점수 = 파고 적합도 40% + 풍속 적합도 30% + 강수 적합도 20% + 제공기관 활동 지수 10%, each 0–100.
//   A missing index is left out, the other weights are renormalized and the index is listed as
//   missing. A score below the minimum blocks.
// - A provider-declared alert blocks whatever the score is.
// - Without 파고, 풍속 and 강수확률 for every hour there is no verdict (`unknown`).
import type { MarineCategoryId, SkillTier } from '../../shared/domain.ts';
import { skillTierLabel } from '../../shared/domain.ts';
import type { ActivityAssessment, ActivityBlock, MarineMetric } from '../../shared/marine.ts';
import { MARINE_METRICS } from '../../shared/marine.ts';
import type { Policy } from '../policy.ts';

/** The numbers the rules read. Built from the policy; never literals. */
export interface ActivityRuleSettings {
  limits: Record<MarineCategoryId, Record<SkillTier, { waveHeightM: number; windSpeedMs: number }>>;
  rainBlockPercent: number;
  scoreWeights: { wave: number; wind: number; rain: number; index: number };
  surfingTargetWaveM: Record<SkillTier, number>;
  minScore: number;
  rulesVersion: number;
}

export const activityRuleSettings = (policy: Policy): ActivityRuleSettings => ({
  limits: policy.weather.limits,
  rainBlockPercent: policy.weather.rainBlockPercent,
  scoreWeights: policy.weather.scoreWeights,
  surfingTargetWaveM: policy.weather.surfingTargetWaveM,
  minScore: policy.matching.activityMinScore,
  rulesVersion: policy.weather.rulesVersion,
});

/** The usable readings of one hour of the activity time; null where there is none. */
export interface HourlyReading {
  /** The hour (ISO instant). */
  at: string;
  waveHeightM: number | null;
  windSpeedMs: number | null;
  precipProbPct: number | null;
  /** 제공기관 활동 지수 0–100 (optional). */
  activityIndex: number | null;
  /** Provider-declared alerts or controls in force during the hour. */
  alerts: readonly string[];
}

export type ActivityJudgement = Pick<
  ActivityAssessment,
  'verdict' | 'score' | 'components' | 'worst' | 'limits' | 'blocks' | 'missing' | 'rulesVersion'
>;

const clamp = (value: number): number => Math.min(100, Math.max(0, value));
/** Scores are judged and shown with one decimal: what is shown is what was compared. */
const round1 = (value: number): number => Math.round(value * 10) / 10;

/** The least favourable value of a metric over the hours, or null when any hour lacks it. */
function worstValue(hours: readonly HourlyReading[], metric: MarineMetric): number | null {
  let worst: number | null = null;
  for (const hour of hours) {
    const value = hour[metric];
    if (value === null) return null;
    // A low 활동 지수 is unfavourable; for the other three a high value is.
    if (worst === null) worst = value;
    else worst = metric === 'activityIndex' ? Math.min(worst, value) : Math.max(worst, value);
  }
  return worst;
}

/**
 * 파고 적합도. 서핑: 100 at the tier's target height, falling in a straight line to 0 at 0 m on one
 * side and to 0 at the tier's limit on the other (a flat sea and a sea at the limit are equally
 * unfit). Other categories: 100 at 0 m, falling in a straight line to 0 at the limit.
 */
function waveFit(
  settings: ActivityRuleSettings,
  category: MarineCategoryId,
  tier: SkillTier,
  wave: number,
  limit: number,
): number {
  if (category !== 'surfing') return clamp(100 * (1 - wave / limit));
  const target = settings.surfingTargetWaveM[tier];
  if (wave <= target) return clamp((100 * wave) / target);
  return limit > target ? clamp((100 * (limit - wave)) / (limit - target)) : 0;
}

/**
 * Judges one activity time. `hours` holds one entry per hour of the activity, in order; an empty
 * list has no reading at all and therefore no verdict.
 */
export function judgeActivity(
  settings: ActivityRuleSettings,
  category: MarineCategoryId,
  tier: SkillTier,
  hours: readonly HourlyReading[],
): ActivityJudgement {
  const limit = settings.limits[category][tier];
  const limits = {
    waveHeightM: limit.waveHeightM,
    windSpeedMs: limit.windSpeedMs,
    precipProbPct: settings.rainBlockPercent,
    minScore: settings.minScore,
  };
  const worst: Record<MarineMetric, number | null> = {
    waveHeightM: worstValue(hours, 'waveHeightM'),
    windSpeedMs: worstValue(hours, 'windSpeedMs'),
    precipProbPct: worstValue(hours, 'precipProbPct'),
    activityIndex: worstValue(hours, 'activityIndex'),
  };
  const missing = MARINE_METRICS.filter((metric) => worst[metric] === null);
  const { waveHeightM: wave, windSpeedMs: wind, precipProbPct: rain, activityIndex: index } = worst;

  if (wave === null || wind === null || rain === null) {
    return {
      verdict: 'unknown',
      score: null,
      components: { wave: null, wind: null, rain: null, index: null },
      worst,
      limits,
      blocks: [],
      missing,
      rulesVersion: settings.rulesVersion,
    };
  }

  const fit = {
    wave: waveFit(settings, category, tier, wave, limit.waveHeightM),
    wind: clamp(100 * (1 - wind / limit.windSpeedMs)),
    rain: clamp(100 - rain),
    index: index === null ? null : clamp(index),
  };
  const weights = settings.scoreWeights;
  const terms: [number, number][] = [
    [fit.wave, weights.wave],
    [fit.wind, weights.wind],
    [fit.rain, weights.rain],
  ];
  if (fit.index !== null) terms.push([fit.index, weights.index]);
  const weightSum = terms.reduce((sum, [, weight]) => sum + weight, 0);
  const score = round1(terms.reduce((sum, [value, weight]) => sum + value * weight, 0) / weightSum);

  const tierLabel = skillTierLabel(tier);
  const blocks: ActivityBlock[] = [];
  if (wave > limit.waveHeightM) {
    blocks.push({
      code: 'wave_over',
      label: `파고 ${wave}m가 ${tierLabel} 상한 ${limit.waveHeightM}m를 넘습니다`,
      value: wave,
      limit: limit.waveHeightM,
    });
  }
  if (wind > limit.windSpeedMs) {
    blocks.push({
      code: 'wind_over',
      label: `풍속 ${wind}m/s가 ${tierLabel} 상한 ${limit.windSpeedMs}m/s를 넘습니다`,
      value: wind,
      limit: limit.windSpeedMs,
    });
  }
  if (rain >= settings.rainBlockPercent) {
    blocks.push({
      code: 'rain_over',
      label: `강수확률 ${rain}%가 기준 ${settings.rainBlockPercent}% 이상입니다`,
      value: rain,
      limit: settings.rainBlockPercent,
    });
  }
  for (const alert of new Set(hours.flatMap((hour) => hour.alerts))) {
    blocks.push({ code: 'provider_alert', label: `제공기관 경보·통제: ${alert}`, value: null, limit: null });
  }
  if (score < settings.minScore) {
    blocks.push({
      code: 'score_low',
      label: `활동 가능 점수 ${score}점이 최저 ${settings.minScore}점에 못 미칩니다`,
      value: score,
      limit: settings.minScore,
    });
  }

  return {
    verdict: blocks.length > 0 ? 'blocked' : 'eligible',
    score,
    components: {
      wave: round1(fit.wave),
      wind: round1(fit.wind),
      rain: round1(fit.rain),
      index: fit.index === null ? null : round1(fit.index),
    },
    worst,
    limits,
    blocks,
    missing,
    rulesVersion: settings.rulesVersion,
  };
}
