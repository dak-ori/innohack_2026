// 야구 직관 (일정 고정형): the game schedule, the conditions a request may carry and the 우천 위험.
// The game fixes the date, the time and the 구장; a request only chooses the game, the 응원 구역 and
// a group size. Sea and weather data never move a game, and a 강수확률 never cancels one.
//
// The schedule comes from one source (`../baseball-games.ts`, synthetic in this build) and is
// copied into `baseball_games`; everything else reads the table through this file.
import { SCHEDULE_RAIN_LABEL, SYNTHETIC_GAME_LABEL, SYNTHETIC_RAIN_LABEL } from '../../shared/baseball.ts';
import type { BaseballGamesResponse, BaseballGameStatus, BaseballGameView, RainoutResult } from '../../shared/baseball.ts';
import { BASEBALL_ZONES, isBaseballZone } from '../../shared/domain.ts';
import type { RainRisk } from '../../shared/marine.ts';
import type { FixedConditions } from '../../shared/matching.ts';
import { formatSeoulDateTime, seoulDateKey, seoulInstant } from '../../shared/time.ts';
import { gameSchedule } from '../baseball-games.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { requireDemoMode } from '../http/demo-mode.ts';
import { notFound, validationError } from '../http/errors.ts';
import { cancelMeetingForCause } from './meeting-cancel.ts';
import { listPendingProposals, releaseProposal } from './proposals.ts';
import { notify } from './notifications.ts';

/** A game joined with its 구장. A type alias, so a query result can be asserted to it directly. */
type GameRow = {
  id: string;
  home_team: string;
  away_team: string;
  stadium_id: string;
  stadium_name: string;
  lat: number;
  lng: number;
  starts_at: string;
  ends_at: string;
  status: BaseballGameStatus;
  synthetic: number;
  precip_prob_pct: number | null;
  rainout_source: string | null;
  rainout_at: string | null;
};

const SELECT_GAMES = `
  SELECT g.id, g.home_team, g.away_team, g.stadium_id, v.name AS stadium_name, v.lat, v.lng,
         g.starts_at, g.ends_at, g.status, g.synthetic, g.precip_prob_pct, g.rainout_source, g.rainout_at
  FROM baseball_games g JOIN venues v ON v.id = g.stadium_id`;

const hasStarted = (row: GameRow, now: Date): boolean => now.getTime() >= Date.parse(row.starts_at);

/** A new request may name the game: it is still scheduled and has not started by the demo clock. */
const isSelectable = (row: GameRow, now: Date): boolean => row.status === 'scheduled' && !hasStarted(row, now);

function toView(app: AppContext, row: GameRow, now: Date): BaseballGameView {
  const synthetic = row.synthetic === 1;
  return {
    id: row.id,
    homeTeam: row.home_team,
    awayTeam: row.away_team,
    stadium: { id: row.stadium_id, name: row.stadium_name, lat: row.lat, lng: row.lng },
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    status: row.status,
    selectable: isSelectable(row, now),
    synthetic,
    syntheticLabel: synthetic ? SYNTHETIC_GAME_LABEL : null,
    rain:
      row.precip_prob_pct === null
        ? null
        : {
            precipProbPct: row.precip_prob_pct,
            risk: baseballRainRisk(app.policy, row.precip_prob_pct),
            synthetic,
            sourceLabel: synthetic ? SYNTHETIC_RAIN_LABEL : SCHEDULE_RAIN_LABEL,
          },
    rainout:
      row.rainout_source === null || row.rainout_at === null
        ? null
        : { source: row.rainout_source, at: row.rainout_at },
  };
}

const findGame = (app: AppContext, gameId: string): GameRow | undefined =>
  app.db.prepare(`${SELECT_GAMES} WHERE g.id = ?`).get(gameId) as GameRow | undefined;

/**
 * Copies the games of the schedule source that the table does not have yet, dated from the demo
 * day (Asia/Seoul). Idempotent: a game that exists is left exactly as it is — its times, its
 * status and a recorded 우천취소 — so calling this at every start and after every reset is safe.
 * Returns the ids it added.
 */
export function ensureBaseballGames(app: AppContext): string[] {
  const today = seoulDateKey(app.clock.now());
  return transaction(app.db, () => {
    const exists = app.db.prepare('SELECT 1 FROM baseball_games WHERE id = ?');
    const stadium = app.db.prepare("SELECT 1 FROM venues WHERE id = ? AND kind = 'stadium'");
    const insert = app.db.prepare(
      `INSERT INTO baseball_games (id, home_team, away_team, stadium_id, starts_at, ends_at, synthetic, precip_prob_pct)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const added: string[] = [];
    for (const game of gameSchedule(today)) {
      if (exists.get(game.id)) continue;
      if (!stadium.get(game.stadiumId)) {
        throw new Error(`야구 일정 ${game.id}: 구장 ${game.stadiumId}이(가) venues에 kind 'stadium'으로 없습니다`);
      }
      const startsAt = seoulInstant(game.date, game.startTime);
      if (!startsAt) throw new Error(`야구 일정 ${game.id}: 날짜·시각이 올바르지 않습니다 (${game.date} ${game.startTime})`);
      const endsAt = new Date(startsAt.getTime() + game.durationMinutes * 60_000);
      insert.run(
        game.id,
        game.homeTeam,
        game.awayTeam,
        game.stadiumId,
        startsAt.toISOString(),
        endsAt.toISOString(),
        game.synthetic ? 1 : 0,
        game.precipProbPct,
      );
      added.push(game.id);
    }
    return added;
  });
}

/** Every game: those that have not started first (earliest first), then the others (latest first). */
export function listGames(app: AppContext): BaseballGameView[] {
  const now = app.clock.now();
  const rows = app.db.prepare(`${SELECT_GAMES} ORDER BY g.starts_at, g.id`).all() as GameRow[];
  const upcoming = rows.filter((row) => !hasStarted(row, now));
  const started = rows.filter((row) => hasStarted(row, now)).reverse();
  return [...upcoming, ...started].map((row) => toView(app, row, now));
}

export function getGame(app: AppContext, gameId: string): BaseballGameView {
  const row = findGame(app, gameId);
  if (!row) throw notFound('경기를 찾을 수 없습니다.');
  return toView(app, row, app.clock.now());
}

/**
 * 일정 고정형 conditions from untrusted input `{ gameId, zone, sizeMin?, sizeMax? }`. The game must
 * exist, be `scheduled` and not have started by the demo clock; the 구역 must be one of the three;
 * the sizes must be whole numbers inside the policy range with 최소 ≤ 최대. An absent size takes the
 * 야구 default, kept consistent with the bound that was given (최소 3 alone means 3–3).
 * Throws a validation error keyed `gameId`, `zone`, `size`.
 */
export function validateFixedConditions(app: AppContext, input: unknown): FixedConditions {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};

  const gameId = typeof raw.gameId === 'string' ? raw.gameId : '';
  const game = gameId === '' ? undefined : findGame(app, gameId);
  if (gameId === '') fields.gameId = '경기를 선택해 주세요.';
  else if (!game) fields.gameId = '선택한 경기를 찾을 수 없습니다.';
  else if (game.status === 'rainout') fields.gameId = '우천취소된 경기입니다. 다른 경기를 선택해 주세요.';
  else if (hasStarted(game, app.clock.now())) fields.gameId = '이미 시작한 경기입니다. 다른 경기를 선택해 주세요.';

  const zone = raw.zone;
  if (!isBaseballZone(zone)) {
    fields.zone = `응원 구역은 ${BASEBALL_ZONES.map((z) => z.label).join('·')} 중에서 선택해 주세요.`;
  }

  const { min, max, baseballDefault } = app.policy.matching.size;
  /** A size bound: the number, null when absent, undefined when it is not a whole number in range. */
  const bound = (value: unknown): number | null | undefined => {
    if (value === undefined || value === null) return null;
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
  };
  const givenMin = bound(raw.sizeMin);
  const givenMax = bound(raw.sizeMax);
  let size: { sizeMin: number; sizeMax: number } | null = null;
  if (givenMin === undefined || givenMax === undefined) {
    fields.size = `인원은 ${min}명에서 ${max}명 사이의 정수로 입력해 주세요.`;
  } else {
    const sizeMin = givenMin ?? Math.min(baseballDefault, givenMax ?? baseballDefault);
    const sizeMax = givenMax ?? Math.max(baseballDefault, sizeMin);
    if (sizeMin > sizeMax) fields.size = '최소 인원이 최대 인원보다 클 수 없습니다.';
    else size = { sizeMin, sizeMax };
  }

  if (Object.keys(fields).length > 0 || !game || !isBaseballZone(zone) || !size) throw validationError(fields);
  return { kind: 'fixed', category: 'baseball', gameId: game.id, zone, ...size };
}

/**
 * What "같은 경기·같은 구역" means: two requests may share a group only when their keys are equal.
 * Different games — even on the same day or at the same 구장 — and different 구역 never share a key.
 * The group size is not part of the key.
 */
export const sameGroupKey = (conditions: Pick<FixedConditions, 'gameId' | 'zone'>): string =>
  JSON.stringify([conditions.gameId, conditions.zone]);

/**
 * 우천 위험 of a 구장 강수확률(%): below `medium` 낮음, from `medium` to below `high` 보통, `high` and
 * above 높음. Pure, with the thresholds read from the policy. It is a label only: no cancellation,
 * refund or penalty follows from it — a game ends early only through its recorded 우천취소.
 */
export function baseballRainRisk(
  policy: { weather: { baseballRainRisk: { medium: number; high: number } } },
  precipProbPct: number,
): RainRisk {
  if (!Number.isFinite(precipProbPct) || precipProbPct < 0 || precipProbPct > 100) {
    throw new RangeError(`강수확률은 0~100이어야 합니다: ${precipProbPct}`);
  }
  const { medium, high } = policy.weather.baseballRainRisk;
  if (precipProbPct >= high) return 'high';
  if (precipProbPct >= medium) return 'medium';
  return 'low';
}

/** The game list as the client receives it, with the 예치 보증금 of the policy in force. */
export const gamesResponse = (app: AppContext): BaseballGamesResponse => ({
  games: listGames(app),
  escrowTokens: app.policy.tokens.escrow,
});

const SOURCE_MAX = 200;

/**
 * 운영자의 경기 우천취소 입력 — the only thing that cancels a game; a 강수확률 never does. In one
 * transaction the game becomes `rainout` with the announcement `source`, the operator and the demo
 * time; every still-confirmed meeting of the game is cancelled with every escrow returned in full
 * (no no-show, no penalty, no restriction) and every pending proposal of the game is released
 * without cost. Meetings of other games and settled or already cancelled meetings are not touched.
 * A second declaration for the same game changes nothing and returns the stored 우천취소.
 */
export function declareRainout(app: AppContext, operatorId: string, gameId: string, input: unknown): RainoutResult {
  requireDemoMode(app);
  const raw = (input as { source?: unknown } | null | undefined)?.source;
  const source = typeof raw === 'string' ? raw.trim() : '';
  if (source.length < 1 || source.length > SOURCE_MAX) {
    throw validationError({ source: `우천취소 발표 출처를 1~${SOURCE_MAX}자로 입력해 주세요.` });
  }
  return transaction(app.db, (): RainoutResult => {
    const game = findGame(app, gameId);
    if (!game) throw notFound('경기를 찾을 수 없습니다.');
    if (game.status === 'rainout') return { declared: false, game: getGame(app, gameId), cancelledMeetings: 0, releasedProposals: 0 };

    const declaredAt = app.clock.now().toISOString();
    app.db
      .prepare(
        `UPDATE baseball_games SET status = 'rainout', rainout_source = ?, rainout_operator_id = ?, rainout_at = ?
         WHERE id = ? AND status = 'scheduled'`,
      )
      .run(source, operatorId, declaredAt, gameId);

    const meetings = app.db
      .prepare("SELECT id FROM meetings WHERE game_id = ? AND status = 'confirmed' ORDER BY created_at, id")
      .all(gameId) as { id: string }[];
    const synthetic = game.synthetic === 1;
    const notice = `${game.stadium_name} ${game.home_team} 대 ${game.away_team} 경기(${formatSeoulDateTime(game.starts_at)})가 우천취소되었습니다. 발표 출처: ${source}${synthetic ? ` · ${SYNTHETIC_GAME_LABEL}` : ''}.`;
    const cancelled = meetings.filter(({ id }) =>
      cancelMeetingForCause(app, id, {
        cause: 'official_rainout',
        detail: { gameId, source, operatorId, declaredAt, synthetic, syntheticLabel: synthetic ? SYNTHETIC_GAME_LABEL : null },
        notice,
      }),
    );
    const released = listPendingProposals(app)
      .filter((proposal) => proposal.gameId === gameId)
      .filter((proposal) => releaseProposal(app, proposal.id, 'invalidated'));
    for (const proposal of released) {
      for (const member of proposal.members) {
        notify(app, member.userId, { type: 'proposal_invalidated', title: '경기 우천취소로 제안 해제',
          body: '토큰은 차감되지 않았습니다. 기존 요청을 취소하고 다른 경기를 선택해 주세요.', link: '/match' });
      }
    }
    return {
      declared: true,
      game: getGame(app, gameId),
      cancelledMeetings: cancelled.length,
      releasedProposals: released.length,
    };
  });
}
