// 기상 재판정 (FR-07): confirmed 조건 탐색형 meetings are judged again with the latest stored data, by
// the same rules matching uses (`assessActivity`). Unfit on valid data → 기상 취소 with every escrow
// returned in full and no 노쇼·감점·제한 (the cancel primitive guarantees both). Without valid data
// there is no verdict and nothing happens: a missing reading is never bad weather. The meeting's
// place and time are never moved.
import {
  categoryLabel,
  isMarineCategory,
  skillTier,
  skillTierLabel,
  weatherStateLabel,
  type CategoryId,
  type MeetingStatus,
  type WeatherState,
} from '../../shared/domain.ts';
import {
  dataModeLabel,
  isDataScenarioId,
  type ActivityAssessment,
  type ActivityBlock,
  type DataMode,
} from '../../shared/marine.ts';
import type {
  DataModeResponse,
  MeetingWeatherView,
  RecheckResult,
  WeatherCancelEvidence,
} from '../../shared/weather-watch.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { forbidden, notFound, validationError } from '../http/errors.ts';
import { assessActivity, collectMarineData, setDataMode } from './marine-data.ts';
import { cancelMeetingForCause } from './meeting-cancel.ts';

interface WatchedMeeting {
  id: string;
  category: CategoryId;
  starts_at: string;
  venue_id: string | null;
  place_name: string | null;
  /** The lowest declared 숙련도 among the members. */
  lowest_skill: number | null;
}

/** The value and the limit it broke, as one phrase of the notice. */
function blockPhrase(block: ActivityBlock): string {
  switch (block.code) {
    case 'wave_over':
      return `파고 ${block.value}m(상한 ${block.limit}m)`;
    case 'wind_over':
      return `풍속 ${block.value}m/s(상한 ${block.limit}m/s)`;
    case 'rain_over':
      return `강수확률 ${block.value}%(기준 ${block.limit}% 이상)`;
    case 'score_low':
      return `활동 가능 점수 ${block.value}점(최저 ${block.limit}점)`;
    case 'provider_alert':
      return block.label;
  }
}

const cancelNotice = (assessment: ActivityAssessment): string =>
  `시연용 적합도 기준(${categoryLabel(assessment.category)} ${skillTierLabel(assessment.tier)}) 재판정 결과 활동 부적합입니다: ${assessment.blocks.map(blockPhrase).join(', ')}.`;

/**
 * Re-assesses every confirmed 조건 탐색형 meeting whose start is still ahead, with the group's lowest
 * 숙련도 tier and the meeting's own place and time. `blocked` → 기상 취소 (evidence stored, every
 * escrow returned, one notification and one chat notice); `eligible` → `weather_state = 'ok'`;
 * `unknown` → nothing is changed. Returns what was decided per meeting. A meeting that is already
 * cancelled or settled is not looked at, so running it again changes nothing.
 * `operatorId` is the operator who asked for the re-check; it is stored with the evidence.
 */
export function recheckWeather(app: AppContext, operatorId: string | null = null): RecheckResult[] {
  const now = app.clock.now().toISOString();
  const meetings = app.db
    .prepare(
      `SELECT m.id, m.category, m.starts_at, m.venue_id, v.name AS place_name,
              (SELECT MIN(skill) FROM meeting_members WHERE meeting_id = m.id) AS lowest_skill
       FROM meetings m LEFT JOIN venues v ON v.id = m.venue_id
       WHERE m.status = 'confirmed' AND m.kind = 'conditional' AND m.starts_at > ?
       ORDER BY m.starts_at, m.id`,
    )
    .all(now) as unknown as WatchedMeeting[];

  return meetings.map((meeting): RecheckResult => {
    const { category, venue_id: placeId, place_name: placeName, lowest_skill: lowestSkill } = meeting;
    if (!isMarineCategory(category) || placeId === null || placeName === null || lowestSkill === null) {
      throw new Error(`조건 탐색형 모임 ${meeting.id}에 해양 종목·활동 포인트·멤버 숙련도가 없습니다.`);
    }
    const result = { meetingId: meeting.id, placeName, startsAt: meeting.starts_at };
    // The assessment may store a row, and a cancellation must commit with its evidence or not at all.
    return transaction(app.db, () => {
      const assessment = assessActivity(app, {
        placeId,
        category,
        tier: skillTier(lowestSkill),
        startsAt: new Date(meeting.starts_at),
      });
      if (assessment.verdict === 'unknown') {
        return { ...result, outcome: 'unknown', summary: '유효한 해양·기상 자료가 없어 판정하지 않았습니다. 모임은 그대로 유지됩니다.' };
      }
      if (assessment.verdict === 'eligible') {
        app.db.prepare("UPDATE meetings SET weather_state = 'ok' WHERE id = ? AND status = 'confirmed'").run(meeting.id);
        return { ...result, outcome: 'ok', summary: `시연용 적합도 기준 충족 (활동 가능 점수 ${assessment.score}점). 모임은 그대로 진행됩니다.` };
      }
      const notice = cancelNotice(assessment);
      const detail: WeatherCancelEvidence = { checkedAt: now, operatorId, notice, assessment };
      cancelMeetingForCause(app, meeting.id, { cause: 'weather', detail, notice });
      return { ...result, outcome: 'cancelled', summary: `기상 취소 · 전원 전액 반환 — ${notice}` };
    });
  });
}

const modeView = (mode: DataMode): DataModeResponse => ({ mode, modeLabel: dataModeLabel(mode) });

/**
 * The demo's data scenario switch: stores the 합성 데이터 scenario and collects it before answering,
 * so the readings of the new scenario are there for the next re-check.
 */
export async function switchDataScenario(app: AppContext, input: unknown): Promise<DataModeResponse> {
  const scenario = (input as { scenario?: unknown } | undefined)?.scenario;
  if (!isDataScenarioId(scenario)) {
    throw validationError({ scenario: '합성 데이터 시나리오(calm-week, storm-week, baseball-past) 중 하나를 선택해 주세요.' });
  }
  const mode: DataMode = { mode: 'fixed', scenario };
  setDataMode(app, mode);
  await collectMarineData(app);
  return modeView(mode);
}

interface WeatherRow {
  status: MeetingStatus;
  kind: string;
  weather_state: WeatherState;
  escrow_amount: number;
  cancel_cause: string | null;
  cancel_detail: string | null;
  cancelled_at: string | null;
  place_name: string | null;
}

/** A member's view of the meeting's weather state and, after a 기상 취소, the stored evidence. */
export function meetingWeather(app: AppContext, meetingId: string, userId: string): MeetingWeatherView {
  const row = app.db
    .prepare(
      `SELECT m.status, m.kind, m.weather_state, m.escrow_amount, m.cancel_cause, m.cancel_detail, m.cancelled_at,
              v.name AS place_name
       FROM meetings m LEFT JOIN venues v ON v.id = m.venue_id WHERE m.id = ?`,
    )
    .get(meetingId) as unknown as WeatherRow | undefined;
  if (!row || row.status === 'escrow_failed') throw notFound('확정된 모임을 찾을 수 없습니다.');
  if (!app.db.prepare('SELECT 1 FROM meeting_members WHERE meeting_id = ? AND user_id = ?').get(meetingId, userId)) {
    throw forbidden('모임 멤버만 기상 판정을 볼 수 있습니다.');
  }
  const weatherCancelled = row.cancel_cause === 'weather' && row.cancel_detail !== null && row.cancelled_at !== null;
  return {
    meetingId,
    watched: row.kind === 'conditional',
    status: row.status,
    state: row.weather_state,
    stateLabel: weatherStateLabel(row.weather_state),
    placeName: row.place_name,
    cancellation: weatherCancelled
      ? {
          cancelledAt: row.cancelled_at as string,
          escrowTokens: row.escrow_amount,
          evidence: (() => {
            const { checkedAt, notice, assessment } = JSON.parse(row.cancel_detail as string) as WeatherCancelEvidence;
            return { checkedAt, notice, assessment };
          })(),
        }
      : null,
  };
}
