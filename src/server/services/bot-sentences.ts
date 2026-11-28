// The AI manager's text boundary (FR-07) for meetings from before the pivot. A `BotWriter` receives
// only computed facts and returns the three room-opening messages with their source labels. The
// writer here is `preparedSentences`: fixed Korean sentence templates filled from the facts, labeled
// "준비된 문장". A generative writer may sit behind the same boundary.
//
// A current meeting's room opens with one briefing (`preparedBriefing`, at the end of this file):
// fixed sentences filled from the stored match facts, never generated.
import { RAIN_RISK_HINT, type BaseballGameView } from '../../shared/baseball.ts';
import { scoreLine } from '../../shared/consent.ts';
import {
  baseballZoneLabel,
  categoryLabel,
  districtOf,
  skillTierLabel,
  type CategoryId,
  type DistrictId,
  type LegacyCategoryId,
  type SelectableCategoryId,
} from '../../shared/domain.ts';
import {
  ASSESSMENT_CAPTION,
  DATA_ORIGIN_LABELS,
  MARINE_METRIC_LABELS,
  MARINE_METRICS,
  RAIN_RISK_LABELS,
  SYNTHETIC_PROVIDER,
  VERDICT_LABELS,
} from '../../shared/marine.ts';
import type { ConditionalMatchFacts, MatchFacts } from '../../shared/matching.ts';
import { formatSeoulDateTime, formatSeoulDay, formatSeoulRange } from '../../shared/time.ts';

/** The bot's messages when a room opens, in posting order. */
export const BOT_MESSAGE_KINDS = ['icebreaker', 'venue', 'weather'] as const;
export type BotMessageKind = (typeof BOT_MESSAGE_KINDS)[number];

export interface BotDraft {
  body: string;
  /** Source labels shown with the message: the writer's own ("준비된 문장") plus the facts' sources. */
  labels: string[];
}

export type BotMessages = Record<BotMessageKind, BotDraft>;

/**
 * The categories a meeting from before the pivot can carry — the only ones these sentences are
 * written for. 서핑 existed before the pivot too, so it is not in `LegacyCategoryId`.
 */
export type PrePivotCategoryId = LegacyCategoryId | 'surfing';

/** Everything the bot may say, computed from the meeting, the 샘플 시설, the 샘플 이동시간 and 샘플 기상정보. */
export interface BotFacts {
  category: PrePivotCategoryId;
  online: boolean;
  /** Marine category (서핑): the weather briefing includes the wave height. */
  marine: boolean;
  startsAt: string;
  endsAt: string;
  members: { nickname: string; skill: number; district: DistrictId }[];
  /** The assigned 샘플 시설 with each member's 샘플 이동시간 (offline). */
  venue: { name: string; district: DistrictId; costKrw: number; travel: { nickname: string; minutes: number }[] } | null;
  /** Other feasible venues the engine ranked, best first (offline). */
  alternatives: { name: string; district: DistrictId; costKrw: number; worstMinutes: number }[];
  weather: {
    /** Source of the values; this task has only the sample dataset. */
    source: 'sample' | 'live';
    /** The venue's district, or for an online meeting the district most members live in. */
    basis: 'venue' | 'members';
    date: string;
    district: DistrictId;
    temperatureC: number;
    precipitationChancePct: number;
    windMs: number;
    /** Marine category only; null when the dataset has no sea state for the district. */
    waveHeightM: number | null;
  };
}

export type BotWriter = (facts: BotFacts) => Promise<BotMessages>;

const PREPARED = '준비된 문장';
const WEATHER_SOURCE_LABEL = { sample: '샘플 기상정보', live: '실시간 기상정보' } as const;

/** Short district name, e.g. "해운대구". */
const place = (id: DistrictId) => districtOf(id).label;
const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;

/** What each category's members introduce in their first greeting. */
const GREETING_TOPIC: Record<PrePivotCategoryId, string> = {
  futsal: '선호하는 포지션',
  running: '평소 달리는 코스와 편한 페이스',
  surfing: '서핑 경력과 좋아하는 해변',
  boardgame: '요즘 즐겨 하는 보드게임',
  'online-study': '이번 스터디에서 공부할 주제',
};

export const isPrePivotCategory = (category: CategoryId): category is PrePivotCategoryId =>
  Object.hasOwn(GREETING_TOPIC, category);

function skillMix(skills: readonly number[]): string {
  const min = Math.min(...skills);
  const max = Math.max(...skills);
  if (min === max) return `모두 숙련도 ${min}로 실력이 같아요`;
  if (max - min === 1) return `숙련도 ${min}~${max}로 실력이 비슷한 편이에요`;
  return `숙련도 ${min}~${max}로 다양해서 서로 배울 점이 많을 거예요`;
}

function icebreaker(f: BotFacts): string {
  const districts = [...new Set(f.members.map((m) => place(m.district)))];
  const from = districts.length === 1 ? `모두 ${districts[0]}에서` : `${districts.join('·')}에서`;
  return [
    `안녕하세요, 이 모임의 AI 매니저입니다. ${from} 모인 ${categoryLabel(f.category)} 멤버 ${f.members.length}명이 확정되었어요.`,
    `${skillMix(f.members.map((m) => m.skill))}.`,
    `먼저 닉네임과 함께 ${GREETING_TOPIC[f.category]}을(를) 한 가지씩 소개하며 인사해 볼까요?`,
  ].join(' ');
}

function venueMessage(f: BotFacts): BotDraft {
  const when = formatSeoulRange(f.startsAt, f.endsAt);
  if (!f.venue) {
    return {
      body: [
        `${categoryLabel(f.category)} 모임은 ${when}에 온라인으로 진행돼요.`,
        '시작 시간에 맞춰 앱 안의 모임 세션방(모의 세션)에 입장하면 접속 기록이 남아요. 실제 화상·음성 서비스는 연결하지 않는 데모예요.',
        '미리 이 채팅방에서 진행 순서와 역할을 정해 두면 좋아요.',
      ].join(' '),
      labels: [PREPARED, '모의 세션'],
    };
  }
  const v = f.venue;
  const travel = v.travel.map((t) => `${t.nickname} ${t.minutes}분`).join(', ');
  const alternatives =
    f.alternatives.length === 0
      ? '모든 멤버의 이동 범위와 비용 한도를 만족하는 다른 후보 시설은 없었어요.'
      : `함께 검토한 다른 후보: ${f.alternatives.map((a) => `${a.name}(${place(a.district)}, 가장 먼 멤버 ${a.worstMinutes}분, 1인 ${krw(a.costKrw)})`).join(', ')}.`;
  return {
    body: [
      `모임 장소는 ${v.name}(${place(v.district)}, 1인 ${krw(v.costKrw)})이고, 일정은 ${when}이에요.`,
      `멤버별 이동시간: ${travel}.`,
      '가장 멀리서 오는 멤버의 이동시간이 가장 짧은 곳으로 정했어요.',
      alternatives,
    ].join(' '),
    labels: [PREPARED, '샘플 시설', '샘플 이동시간'],
  };
}

function weatherMessage(f: BotFacts): BotDraft {
  const w = f.weather;
  const where = w.basis === 'venue' ? `${place(w.district)}` : `멤버가 가장 많은 ${place(w.district)} 기준`;
  const values = [`기온 ${w.temperatureC}°C`, `강수확률 ${w.precipitationChancePct}%`, `바람 ${w.windMs}m/s`];
  if (f.marine) values.push(w.waveHeightM === null ? '파고 정보 없음' : `파고 ${w.waveHeightM}m`);
  const advice: string[] = [];
  if (w.precipitationChancePct >= 60) advice.push('비 소식이 있으니 우산이나 여벌옷을 챙기세요.');
  if (w.windMs >= 8) advice.push('바람이 강하니 체온 관리에 신경 써 주세요.');
  if (f.marine && w.waveHeightM !== null && w.waveHeightM >= 2) advice.push('파도가 높으니 초보자는 강사 안내에 따라 안전하게 입수해 주세요.');
  if (advice.length === 0) advice.push(f.online ? '편한 환경에서 참여해 주세요.' : '활동하기 무난한 날씨예요.');
  return {
    body: `${formatSeoulDay(f.startsAt)} ${where} 날씨 브리핑: ${values.join(', ')}. ${advice.join(' ')}`,
    labels: [PREPARED, WEATHER_SOURCE_LABEL[w.source]],
  };
}

/** The prepared-sentence writer: no external service, the same facts always give the same text. */
export const preparedSentences: BotWriter = async (facts) => ({
  icebreaker: { body: icebreaker(facts), labels: [PREPARED] },
  venue: venueMessage(facts),
  weather: weatherMessage(facts),
});

// ---------- Current meetings: the room-opening briefing ----------

/** 준비물: a short fixed list per category. */
export const SUPPLIES: Record<SelectableCategoryId, readonly string[]> = {
  fishing: ['구명조끼', '미끄럼 방지 신발', '낚싯대·채비', '아이스박스', '방풍 겉옷'],
  surfing: ['웻슈트', '서프보드·리쉬(대여 여부 확인)', '수건·여벌 옷', '자외선 차단제', '마실 물'],
  sup: ['구명조끼', '패들보드·패들·리쉬(대여 여부 확인)', '방수팩', '여벌 옷', '마실 물'],
  scuba: ['다이빙 자격증(C-카드)', '마스크·핀·슈트(대여 여부 확인)', '로그북', '수건·여벌 옷', '멀미약'],
  baseball: ['예매한 티켓', '응원 도구', '우비', '겉옷', '신분증'],
};

/** What the briefing of a current meeting says: stored rows only. */
export interface BriefingFacts {
  category: SelectableCategoryId;
  startsAt: string;
  endsAt: string;
  /** The members in registration order with their stored one-way travel minutes. */
  members: { nickname: string; travelMinutes: number | null }[];
  /** The 포인트 or 구장 and its 집결지. */
  place: { name: string; meetingPoint: string | null };
  /** The facts stored with the meeting when it was confirmed. */
  match: MatchFacts;
  /** 일정 고정형: the game of the stored schedule. */
  game: BaseballGameView | null;
}

interface BriefingPart {
  lines: string[];
  /** The source label of the facts in the lines. */
  label: string;
}

function seaPart(f: BriefingFacts, match: ConditionalMatchFacts): BriefingPart {
  const a = match.assessment;
  const values = MARINE_METRICS.map((metric) => {
    const { label, unit } = MARINE_METRIC_LABELS[metric];
    const value = a.worst[metric];
    return `${label} ${value === null ? '자료 없음' : `${value}${unit}`}`;
  });
  const fetched = a.sources
    .map((source) => source.fetchedAt)
    .sort()
    .at(-1);
  const origin = DATA_ORIGIN_LABELS[a.origin];
  return {
    label: a.origin === 'fixed' ? SYNTHETIC_PROVIDER : origin,
    lines: [
      `매칭 이유: ${scoreLine(match.score)}으로, 이 날짜와 포인트가 모두의 조건에 가장 잘 맞았어요.`,
      `해황 브리핑: ${f.place.name}의 활동 시간 중 가장 불리한 값은 ${values.join(' · ')}입니다. ${skillTierLabel(a.tier)} 기준 판정은 ${VERDICT_LABELS[a.verdict]}${a.score === null ? '' : `, 활동 가능 점수 ${a.score}점`}이에요.`,
      `자료: ${origin} · ${fetched ? `조회 ${formatSeoulDateTime(fetched)}` : '조회 기록 없음'} · ${ASSESSMENT_CAPTION}`,
      `포인트: ${f.place.name} · 집결지: ${f.place.meetingPoint ?? f.place.name}`,
    ],
  };
}

function gamePart(f: BriefingFacts, game: BaseballGameView, zone: string): BriefingPart {
  const source = game.syntheticLabel ?? '일정 제공처 자료';
  const rain = game.rain
    ? `구장 강수확률 ${game.rain.precipProbPct}%, 우천 위험 ${RAIN_RISK_LABELS[game.rain.risk]} (${game.rain.sourceLabel})`
    : '구장 강수확률 자료 없음';
  return {
    label: game.syntheticLabel !== null ? SYNTHETIC_PROVIDER : source,
    lines: [
      `매칭 이유: 같은 경기(${game.homeTeam} vs ${game.awayTeam})와 같은 응원 구역(${zone})을 고른 분들이 인원을 채워 매칭됐어요.`,
      `우천 브리핑: ${rain}. ${RAIN_RISK_HINT}.`,
      `자료: ${source}`,
      `구장: ${f.place.name} · 집결지: ${f.place.meetingPoint ?? f.place.name}`,
    ],
  };
}

/** The briefing a current meeting's room opens with: one message, the same facts always give the same text. */
export function preparedBriefing(f: BriefingFacts): BotDraft {
  let part: BriefingPart;
  if (f.match.kind === 'conditional') part = seaPart(f, f.match);
  else {
    if (!f.game) throw new Error('a 일정 고정형 briefing needs its game');
    part = gamePart(f, f.game, baseballZoneLabel(f.match.zone));
  }
  const travel = f.members
    .filter((m) => m.travelMinutes !== null)
    .map((m) => `${m.nickname} ${m.travelMinutes}분`);
  return {
    body: [
      `안녕하세요, AI 매니저입니다. ${categoryLabel(f.category)} 모임 ${f.members.length}명이 확정되었어요. 일정은 ${formatSeoulRange(f.startsAt, f.endsAt)}입니다.`,
      ...part.lines,
      ...(travel.length > 0 ? [`이동시간(편도): ${travel.join(' · ')}`] : []),
      `준비물: ${SUPPLIES[f.category].join(', ')}`,
    ].join('\n'),
    labels: [PREPARED, part.label],
  };
}
