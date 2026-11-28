import type { MeetingOverview } from '../../../shared/consent.ts';
import { baseballZoneLabel } from '../../../shared/domain.ts';
import { RainRiskBadge } from '../../components/RainRiskBadge.tsx';
import { SeatGuide } from '../../components/SeatGuide.tsx';
import { Card, Notice, SourceLabel } from '../../components/ui.tsx';

export function BaseballSection({ overview }: { overview: MeetingOverview }) {
  const { game, zone, terms } = overview;
  if (!game) return null;
  return (
    <>
      <Card title={`${game.homeTeam} vs ${game.awayTeam}`}>
        <p>{game.stadium.name}{zone && ` · ${baseballZoneLabel(zone)}`}</p>
        {game.syntheticLabel && <SourceLabel>{game.syntheticLabel}</SourceLabel>}
        {game.rain ? (
          <RainRiskBadge {...game.rain} source={<SourceLabel>{game.rain.sourceLabel}</SourceLabel>} />
        ) : <p className="muted">강수확률 자료가 없습니다.</p>}
        {game.rainout && <Notice>우천취소 · 발표 출처: {game.rainout.source}</Notice>}
      </Card>
      <SeatGuide escrowTokens={terms?.escrowTokens} />
    </>
  );
}
