// 야구 좌석 규칙 안내 (FR-10): an explanation only. It has no button, no input and no state — the app
// books nothing, holds no seat, moves no ticket money and never shows a step as done.
import { SEAT_GUIDE } from '../../shared/baseball.ts';
import { Card, Notice } from './ui.tsx';
import '../styles/baseball.css';

export function SeatGuide({
  escrowTokens,
}: {
  /** 예치 보증금 per member, from the API (the meeting's stored policy or the current one). */
  escrowTokens?: number;
}) {
  const { deposit, seat } = SEAT_GUIDE.costs;
  return (
    <Card title={SEAT_GUIDE.title}>
      <div className="stack">
        <p className="muted">{SEAT_GUIDE.intro}</p>
        <ol className="seat-guide-steps">
          {SEAT_GUIDE.steps.map((step) => (
            <li key={step.title}>
              <strong>{step.title}</strong>
              <span>{step.body}</span>
            </li>
          ))}
        </ol>
        <Notice>
          <strong>{SEAT_GUIDE.limitsTitle}</strong>
          <ul className="seat-guide-limits">
            {SEAT_GUIDE.limits.map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        </Notice>
        <div className="seat-guide-costs">
          <strong>{SEAT_GUIDE.costsTitle}</strong>
          <dl>
            <dt>
              {deposit.label}
              {escrowTokens !== undefined && ` (1인 ${escrowTokens}토큰)`}
            </dt>
            <dd>{deposit.body}</dd>
            <dt>{seat.label}</dt>
            <dd>{seat.body}</dd>
          </dl>
        </div>
      </div>
    </Card>
  );
}
