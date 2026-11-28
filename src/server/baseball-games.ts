// The 야구 경기 일정 source. In this build it is SYNTHETIC: every game below is invented for the demo
// and corresponds to no real fixture, ticket sale or forecast. `services/baseball.ts` is the only
// reader and reaches the schedule only through `gameSchedule`, so a real schedule source replaces
// this module (same `ScheduleGame` shape, `synthetic: false`) without touching any caller.
//
// The schedule is deterministic: a game is a fixed number of days after the demo day at a fixed
// Seoul time, so the same demo day always yields the same games. Nothing here is random.
import { addDays } from '../shared/time.ts';

/** One game as a schedule source provides it. */
export interface ScheduleGame {
  id: string;
  homeTeam: string;
  awayTeam: string;
  /** The 구장: a `venues` row of kind 'stadium'. */
  stadiumId: string;
  /** Seoul calendar date "YYYY-MM-DD" and start time "HH:MM". */
  date: string;
  startTime: string;
  durationMinutes: number;
  /** 구장 강수확률(%) the source gives for the game, or null. Shown as 우천 위험; it cancels nothing. */
  precipProbPct: number | null;
  /** true: invented data. Stored with the game and shown wherever the game is. */
  synthetic: boolean;
}

interface SyntheticGame {
  id: string;
  homeTeam: string;
  awayTeam: string;
  stadiumId: string;
  /** Days after the demo day. At least 1, so no game has started on the day the schedule is built. */
  dayOffset: number;
  startTime: string;
  durationMinutes: number;
  precipProbPct: number;
}

/** The games the demo flows name, by the role each plays. */
export const DEMO_GAME_IDS = {
  /** 사직: the game the operator's 우천취소 input cancels in the demo. */
  rainout: 'game-sajik-1',
  /** 사직, the next day: stays scheduled when the game above is cancelled. */
  sameStadiumOtherGame: 'game-sajik-2',
  /** 창원NC파크, the same day as the rainout game: a different game on the same day. */
  sameDayOtherGame: 'game-changwon-1',
  /** 울산 문수야구장. */
  munsu: 'game-munsu-1',
} as const;

const SYNTHETIC_GAMES: readonly SyntheticGame[] = [
  // Role: the designated rainout game (시연 5). Its 우천 위험 is 높음 (80%), and it still stays
  // `scheduled` — only the operator's 우천취소 input cancels it and returns the escrow.
  {
    id: DEMO_GAME_IDS.rainout,
    homeTeam: '롯데 자이언츠',
    awayTeam: 'LG 트윈스',
    stadiumId: 'st-baseball-sajik',
    dayOffset: 1,
    startTime: '18:30',
    durationMinutes: 180,
    precipProbPct: 80,
  },
  // Role: the same day as the rainout game at another 구장 (우천 위험 낮음, 30%). Requests for it never
  // join a 사직 group, and the 사직 우천취소 leaves it and its meetings untouched.
  {
    id: DEMO_GAME_IDS.sameDayOtherGame,
    homeTeam: 'NC 다이노스',
    awayTeam: 'KIA 타이거즈',
    stadiumId: 'st-baseball-changwon',
    dayOffset: 1,
    startTime: '18:30',
    durationMinutes: 180,
    precipProbPct: 30,
  },
  // Role: the same 구장 and opponent the day after the rainout game (우천 위험 낮음, 20%). It stays
  // scheduled, so "다른 경기 불변" is checked against the nearest possible neighbour.
  {
    id: DEMO_GAME_IDS.sameStadiumOtherGame,
    homeTeam: '롯데 자이언츠',
    awayTeam: 'LG 트윈스',
    stadiumId: 'st-baseball-sajik',
    dayOffset: 2,
    startTime: '17:00',
    durationMinutes: 180,
    precipProbPct: 20,
  },
  // Role: the 울산 문수야구장 game (우천 위험 보통, 55%), so all three 구장 and all three risk levels
  // appear in the demo. It is played to the end: no cancellation is planned for it.
  {
    id: DEMO_GAME_IDS.munsu,
    homeTeam: '롯데 자이언츠',
    awayTeam: '삼성 라이온즈',
    stadiumId: 'st-baseball-munsu',
    dayOffset: 4,
    startTime: '18:30',
    durationMinutes: 180,
    precipProbPct: 55,
  },
];

/** The schedule as seen from `today` (a Seoul date "YYYY-MM-DD"), in a stable order. */
export function gameSchedule(today: string): ScheduleGame[] {
  return SYNTHETIC_GAMES.map(({ dayOffset, ...game }) => ({
    ...game,
    date: addDays(today, dayOffset),
    synthetic: true,
  }));
}
