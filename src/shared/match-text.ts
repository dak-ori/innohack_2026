// Korean text built from computed matching values, shared by the server (stored consent snapshot)
// and the client (the summary above the consent box and the 매칭 이유 list), so both always agree.
import type { MatchConditions, MatchReasons } from './api.ts';
import { districtLabel } from './domain.ts';
import { formatSeoulRange, seoulTimeKey } from './time.ts';

export interface ConsentPolicy {
  escrowTokens: number;
  tokenPriceKrw: number;
  freeCancellationHours: number;
  noShowPenaltyPoints: number;
  meetingMinutes: number;
}

const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;

/** The consent summary: date and time range, travel range, escrow, extra-cost cap, cancellation and no-show terms. */
export function consentTerms(
  c: Pick<MatchConditions, 'format' | 'windows' | 'departure' | 'maxTravelMinutes' | 'maxExtraCostKrw'>,
  policy: ConsentPolicy,
): string[] {
  const windows = c.windows.map((w) => formatSeoulRange(w.start, w.end)).join(', ');
  const offline = c.format === 'offline';
  return [
    `일정: ${windows} 중 ${policy.meetingMinutes}분`,
    offline && c.departure && c.maxTravelMinutes !== null
      ? `이동 범위: ${districtLabel(c.departure)}에서 최대 ${c.maxTravelMinutes}분 (샘플 이동시간 기준)`
      : '이동 범위: 온라인 모임이라 이동하지 않습니다',
    `예치금: ${policy.escrowTokens}토큰 (${krw(policy.escrowTokens * policy.tokenPriceKrw)} 상당)`,
    offline && c.maxExtraCostKrw !== null
      ? `추가 비용 한도: 1인 ${krw(c.maxExtraCostKrw)} (시설 이용료)`
      : '추가 비용: 없음',
    `취소: 모임 시작 ${policy.freeCancellationHours}시간 전까지 무료로 취소하고 예치금을 전액 돌려받습니다`,
    `노쇼: 무단 불참하면 예치 토큰 전액이 몰수되어 참석자에게 보상되고, 매너 평점이 ${policy.noShowPenaltyPoints}점 차감됩니다`,
    `매칭이 성사되는 순간 예치금 ${policy.escrowTokens}토큰이 자동으로 예치됩니다.`,
  ];
}

/** "20대 후반". Members are shown by age band only, never by birth year. */
export function ageBand(age: number): string {
  const decade = Math.floor(age / 10) * 10;
  const unit = age % 10;
  return `${decade}대 ${unit <= 3 ? '초반' : unit <= 6 ? '중반' : '후반'}`;
}

export interface ReasonLine {
  label: string;
  text: string;
}

/** The 매칭 이유 list, one line per computed reason. */
export function reasonLines(r: MatchReasons): ReasonLine[] {
  const lines: ReasonLine[] = [
    {
      label: '공통 시간',
      text: `모두 가능한 ${formatSeoulRange(r.commonTime.windowStart, r.commonTime.windowEnd)} 중 가장 늦은 시작 시각인 ${seoulTimeKey(r.commonTime.start)}부터 ${r.commonTime.minutes}분`,
    },
  ];
  if (r.travel) {
    const worst = Math.max(...r.travel.map((t) => t.minutes));
    lines.push({
      label: '이동시간',
      text: `${r.travel.map((t) => `${t.nickname} ${t.minutes}분`).join(' · ')} (가장 먼 사람 ${worst}분)`,
    });
  }
  lines.push({
    label: '숙련도',
    text: r.skill.spread === 0 ? `모두 숙련도 ${r.skill.min}` : `숙련도 ${r.skill.min}~${r.skill.max} (차이 ${r.skill.spread})`,
  });
  lines.push({ label: '매너', text: `평균 매너 평점 ${r.averageManner.toFixed(1)}` });
  if (r.teams) {
    lines.push({
      label: '팀 밸런스',
      text: `A팀 숙련도 합 ${r.teams.sums[0]} · B팀 숙련도 합 ${r.teams.sums[1]} (차이 ${r.teams.diff})`,
    });
  }
  return lines;
}
