// 야구 직관 (일정 고정형) as exchanged with the client: the game schedule, the 우천 위험 shown with a
// game and the text of the 좌석 규칙 guide.
//
// The schedule of this build is SYNTHETIC: invented games, not real fixtures. Every game says so
// (`synthetic` + `syntheticLabel`), and every screen or message that shows one shows the label.
import type { RainRisk } from './marine.ts';

/** Shown wherever a synthetic game appears. */
export const SYNTHETIC_GAME_LABEL = '합성 데이터 — 목업 일정, 실제 경기·예매와 무관';

/** Shown with a 강수확률 that belongs to the synthetic schedule, not to a forecast. */
export const SYNTHETIC_RAIN_LABEL = '합성 강수확률 — 실제 예보와 무관';

/** Shown with a 강수확률 that a real schedule source supplied with its games. */
export const SCHEDULE_RAIN_LABEL = '일정 제공처 강수확률';

/** Shown with every 우천 위험: the risk is information, never a cancellation. */
export const RAIN_RISK_HINT = '강수확률만으로 경기가 취소되지 않습니다';

/** `rainout`: the game's 우천취소 was entered by an operator. Nothing else ends a game early. */
export type BaseballGameStatus = 'scheduled' | 'rainout';

export const BASEBALL_GAME_STATUS_LABELS: Record<BaseballGameStatus, string> = {
  scheduled: '경기 예정',
  rainout: '우천취소',
};

/** 구장 강수확률 and the 우천 위험 it maps to under the policy thresholds. */
export interface BaseballRainView {
  precipProbPct: number;
  risk: RainRisk;
  /** true: the percentage is part of the synthetic schedule. */
  synthetic: boolean;
  /** Where the percentage came from, as shown next to it. */
  sourceLabel: string;
}

export interface BaseballGameView {
  id: string;
  homeTeam: string;
  awayTeam: string;
  /** The 구장 (`venues` row of kind 'stadium'). */
  stadium: { id: string; name: string; lat: number; lng: number };
  startsAt: string;
  endsAt: string;
  status: BaseballGameStatus;
  /** A new request may name this game: it is `scheduled` and has not started by the demo clock. */
  selectable: boolean;
  /** true: an invented game. */
  synthetic: boolean;
  /** The label to show with the game; null only for a game from a real schedule source. */
  syntheticLabel: string | null;
  /** null when the schedule source gives no 강수확률 for the game. */
  rain: BaseballRainView | null;
  /** 우천취소 발표: its recorded source and when it was entered; null unless `status` is `rainout`. */
  rainout: { source: string; at: string } | null;
}

/** `GET /api/baseball/games`. */
export interface BaseballGamesResponse {
  games: BaseballGameView[];
  /** 예치 보증금 per member under the policy in force (shown by the seat guide). */
  escrowTokens: number;
}

/** `POST /api/operator/baseball/games/:gameId/rainout`. */
export interface RainoutResult {
  /** false: the 우천취소 was already recorded and this call changed nothing. */
  declared: boolean;
  game: BaseballGameView;
  /** Confirmed meetings this call cancelled with a full return, and pending proposals it released. */
  cancelledMeetings: number;
  releasedProposals: number;
}

/**
 * 야구 좌석 규칙 (FR-10) as an explanation only: 대표 1인이 연석을 예매하고 나머지는 토큰으로 분담한다.
 * The app books nothing, holds no seat and moves no ticket money, and no step is ever recorded as
 * done — `limits` says so on the screen.
 */
export const SEAT_GUIDE = {
  title: '좌석 예매·비용 분담 안내',
  intro:
    '야구 직관 모임이 확정되면 좌석은 참여자들이 아래 순서로 직접 준비합니다. 이 화면은 절차 안내이며, 앱이 대신 처리하는 단계는 없습니다.',
  steps: [
    { title: '대표 1인 정하기', body: '확정된 모임의 채팅방에서 예매를 맡을 대표 한 명을 정합니다.' },
    {
      title: '대표가 연석 예매',
      body: '대표가 구단 예매처에서 모임 인원수만큼, 매칭된 응원 구역의 연석(나란히 붙은 좌석)을 직접 예매합니다.',
    },
    {
      title: '나머지 인원은 토큰으로 분담',
      body: '나머지 참여자가 자기 몫의 좌석 비용을 토큰으로 분담하는 것이 좌석 규칙입니다. 이 데모에는 분담 토큰을 옮기는 기능이 없어, 금액과 방법은 채팅방에서 직접 정합니다.',
    },
  ],
  limitsTitle: '앱이 하지 않는 일',
  limits: [
    '앱은 티켓을 예매하지 않습니다. 예매는 대표가 예매처에서 직접 합니다.',
    '앱은 좌석을 확보하거나 연석을 보장하지 않습니다.',
    '앱은 티켓 대금이나 좌석 비용 분담금을 이체하지 않습니다.',
    '위 단계는 앱에서 완료로 표시되지 않습니다. 예매와 분담이 끝났는지는 참여자끼리 직접 확인해 주세요.',
  ],
  costsTitle: '예치 보증금과 좌석 비용은 별개입니다',
  costs: {
    deposit: {
      label: '예치 보증금',
      body: '매칭이 확정될 때 예치되는 데모 토큰입니다. 출석이 확인되면 전액 반환되며, 좌석 비용으로 쓰이지 않습니다.',
    },
    seat: {
      label: '좌석 비용',
      body: '대표가 예매한 티켓 값입니다. 예치 보증금에 포함되지 않으며, 참여자끼리 따로 분담합니다.',
    },
  },
} as const;
