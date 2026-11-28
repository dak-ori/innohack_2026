// Korean text built from stored matching values, shared by the server and the client so both
// always agree: member age bands and the 매칭 이유 list of meetings from before the pivot.
import type { MatchReasons } from './api.ts';
import { formatSeoulRange, seoulTimeKey } from './time.ts';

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

/** The 매칭 이유 list of a legacy meeting, one line per computed reason. */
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
