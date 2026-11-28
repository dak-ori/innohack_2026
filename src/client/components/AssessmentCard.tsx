// 활동 가능 판정 as shown to users: the verdict, the score with its four terms, the least
// favourable values against the limits, every block reason, what was missing and the sources.
// The caption is fixed: these are demo rules, not a permission or a safety guarantee.
import { categoryLabel, skillTierLabel } from '../../shared/domain.ts';
import {
  ASSESSMENT_CAPTION,
  MARINE_METRIC_LABELS,
  VERDICT_LABELS,
  type ActivityAssessment,
  type MarineMetric,
} from '../../shared/marine.ts';
import { formatSeoulRange } from '../../shared/time.ts';
import { DataSourceLabel } from './DataSourceLabel.tsx';
import { Card } from './ui.tsx';
import '../styles/marine.css';

const TERMS: { key: keyof ActivityAssessment['components']; label: string }[] = [
  { key: 'wave', label: '파고 적합도' },
  { key: 'wind', label: '풍속 적합도' },
  { key: 'rain', label: '강수 적합도' },
  { key: 'index', label: '제공기관 활동 지수' },
];

const points = (value: number | null): string => (value === null ? '자료 없음' : `${value}점`);

function limitText(assessment: ActivityAssessment, metric: MarineMetric): string {
  const { limits } = assessment;
  if (metric === 'waveHeightM') return `${limits.waveHeightM}m 이하`;
  if (metric === 'windSpeedMs') return `${limits.windSpeedMs}m/s 이하`;
  if (metric === 'precipProbPct') return `${limits.precipProbPct}% 미만`;
  return '상한 없음';
}

function isOver(assessment: ActivityAssessment, metric: MarineMetric): boolean {
  const value = assessment.worst[metric];
  if (value === null) return false;
  if (metric === 'waveHeightM') return value > assessment.limits.waveHeightM;
  if (metric === 'windSpeedMs') return value > assessment.limits.windSpeedMs;
  if (metric === 'precipProbPct') return value >= assessment.limits.precipProbPct;
  return false;
}

export function AssessmentCard({ assessment, placeName }: { assessment: ActivityAssessment; placeName?: string }) {
  const metrics = Object.keys(MARINE_METRIC_LABELS) as MarineMetric[];
  const title = `${placeName ? `${placeName} · ` : ''}${categoryLabel(assessment.category)} ${skillTierLabel(assessment.tier)} 활동 가능 판정`;
  return (
    <Card title={title}>
      <div className="assessment">
        <div className="assessment-head">
          <span className={`assessment-verdict assessment-${assessment.verdict}`}>{VERDICT_LABELS[assessment.verdict]}</span>
          <span className="assessment-score">
            {assessment.score === null
              ? '활동 가능 점수 없음'
              : `활동 가능 점수 ${assessment.score}점 (최저 ${assessment.limits.minScore}점)`}
          </span>
        </div>
        <p className="muted">{formatSeoulRange(assessment.startsAt, assessment.endsAt)} · 활동 시간 중 가장 불리한 값 기준</p>

        <table className="assessment-table">
          <thead>
            <tr>
              <th scope="col">항목</th>
              <th scope="col">가장 불리한 값</th>
              <th scope="col">기준</th>
            </tr>
          </thead>
          <tbody>
            {metrics.map((metric) => {
              const value = assessment.worst[metric];
              return (
                <tr key={metric}>
                  <th scope="row">{MARINE_METRIC_LABELS[metric].label}</th>
                  <td className={isOver(assessment, metric) ? 'assessment-over' : undefined}>
                    {value === null ? '자료 없음' : `${value}${MARINE_METRIC_LABELS[metric].unit}`}
                  </td>
                  <td>{limitText(assessment, metric)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <table className="assessment-table">
          <thead>
            <tr>
              <th scope="col">점수 항목</th>
              <th scope="col">적합도 (0–100)</th>
            </tr>
          </thead>
          <tbody>
            {TERMS.map((term) => (
              <tr key={term.key}>
                <th scope="row">{term.label}</th>
                <td>{points(assessment.components[term.key])}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {assessment.blocks.length > 0 && (
          <div>
            <strong>차단 사유</strong>
            <ul className="assessment-list">
              {assessment.blocks.map((block, index) => (
                <li key={`${block.code}-${index}`}>{block.label}</li>
              ))}
            </ul>
          </div>
        )}
        {assessment.missing.length > 0 && (
          <div>
            <strong>{assessment.verdict === 'unknown' ? '자료가 없어 판정하지 못했습니다' : '없는 자료'}</strong>
            <ul className="assessment-list">
              {assessment.missing.map((metric) => (
                <li key={metric}>
                  {MARINE_METRIC_LABELS[metric].label}
                  {metric === 'activityIndex' ? ' (선택 항목: 나머지 가중치로 다시 계산)' : ' (필수 항목)'}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="assessment-sources">
          <strong>자료 출처</strong>
          {assessment.sources.length === 0 && <span className="muted">사용할 수 있는 자료가 없습니다.</span>}
          {assessment.sources.map((source) => (
            <DataSourceLabel key={`${source.provider}-${source.dataset}-${source.origin}`} source={source} />
          ))}
        </div>

        <p className="assessment-caption">{ASSESSMENT_CAPTION}</p>
      </div>
    </Card>
  );
}
