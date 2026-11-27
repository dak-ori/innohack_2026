import type { AiInput, OpeningText, ReplyText } from '../../src/server/integrations/ai/contracts.ts';

/** Fictional, coordinate-free meeting for offline tests and the authorized manual API probe. */
export const AI_MEETING: AiInput = {
  facts: {
    category: 'boardgame', online: false, marine: false,
    startsAt: '2026-11-28T10:00:00+09:00', endsAt: '2026-11-28T12:00:00+09:00',
    members: [
      { nickname: '시연A', skill: 2, district: 'busan-haeundae' },
      { nickname: '시연B', skill: 2, district: 'busan-suyeong' },
    ],
    venue: { name: '샘플 보드게임 공간', district: 'busan-haeundae', costKrw: 5000,
      travel: [{ nickname: '시연A', minutes: 15 }, { nickname: '시연B', minutes: 25 }] },
    alternatives: [],
    weather: { source: 'sample', basis: 'venue', date: '2026-11-28', district: 'busan-haeundae',
      temperatureC: 12, precipitationChancePct: 20, windMs: 3, waveHeightM: null },
  },
  reasons: ['두 사람 모두 토요일 10~12시에 참여할 수 있습니다.', '숙련도는 모두 2입니다.', '샘플 이동시간은 최대 25분입니다.'],
};
export const PREPARED_OPENING: OpeningText = {
  icebreaker: '닉네임과 좋아하는 게임을 소개해 주세요.',
  venue: '샘플 보드게임 공간에서 토요일 10시에 만나요.',
  weather: '샘플 기온은 12도입니다.',
  summary: '시간대와 숙련도가 맞는 모임입니다.',
};
export const GENERATED_OPENING: OpeningText = {
  icebreaker: '시연A님과 시연B님, 좋아하는 보드게임으로 인사해 볼까요?',
  venue: '샘플 보드게임 공간에서 토요일 오전 10시에 만나요.',
  weather: '샘플 기상정보는 기온 12도, 강수확률 20%입니다.',
  summary: '두 분은 같은 시간에 참여할 수 있고 숙련도가 모두 2입니다.',
};
export const PREPARED_REPLY: ReplyText = { reply: '모임의 확정된 안내를 확인해 주세요.' };
