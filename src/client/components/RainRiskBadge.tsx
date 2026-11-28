// 야구 우천 위험: the risk level, the 강수확률 behind it and where that number came from.
// The level is information only — the hint says so every time it is shown.
import type { ReactNode } from 'react';
import { RAIN_RISK_HINT } from '../../shared/baseball.ts';
import { RAIN_RISK_LABELS, type RainRisk } from '../../shared/marine.ts';
import '../styles/baseball.css';

export function RainRiskBadge({
  risk,
  precipProbPct,
  source,
}: {
  risk: RainRisk;
  precipProbPct: number;
  /** The data-source label of the 강수확률, e.g. `<SourceLabel>{rain.sourceLabel}</SourceLabel>`. */
  source?: ReactNode;
}) {
  return (
    <div className="rain-risk">
      <div className="rain-risk-line">
        <span className={`rain-risk-level rain-risk-${risk}`}>우천 위험 {RAIN_RISK_LABELS[risk]}</span>
        <span className="rain-risk-percent">강수확률 {precipProbPct}%</span>
        {source && <span className="rain-risk-source">{source}</span>}
      </div>
      <p className="muted small">{RAIN_RISK_HINT}</p>
    </div>
  );
}
