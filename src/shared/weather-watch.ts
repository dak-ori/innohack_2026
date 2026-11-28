// 기상 재판정 of confirmed 조건 탐색형 meetings as exchanged with the client: what a re-check did,
// the data scenario switch of the demo panel, and a meeting's weather state with the evidence of a
// 기상 취소. The numbers behind every verdict are 시연용 적합도 기준 (demo rules).
import type { MeetingStatus, WeatherState } from './domain.ts';
import type { ActivityAssessment, DataMode } from './marine.ts';

/** What is stored as `meetings.cancel_detail` of a 기상 취소. */
export interface WeatherCancelEvidence {
  /** When the re-check ran (demo clock). */
  checkedAt: string;
  /** The operator who ran the re-check, or null when no session was involved. */
  operatorId: string | null;
  /** The sentence members were told. */
  notice: string;
  /** The values, the limits, the block reasons, every source with its fetch time, and the target time. */
  assessment: ActivityAssessment;
}

/** `cancelled`: 기상 취소 with full return. `ok`: the rules are met. `unknown`: no valid data — nothing was changed. */
export type RecheckOutcome = 'cancelled' | 'ok' | 'unknown';

export interface RecheckResult {
  meetingId: string;
  placeName: string;
  startsAt: string;
  outcome: RecheckOutcome;
  /** One Korean line saying what was decided and why. */
  summary: string;
}

/** `POST /api/operator/weather/recheck` */
export interface RecheckResponse {
  checkedAt: string;
  results: RecheckResult[];
}

/** `POST /api/operator/data-mode`: the mode now in force, with its 합성 데이터 label. */
export interface DataModeResponse {
  mode: DataMode;
  modeLabel: string;
}

/** `GET /api/meetings/:id/weather` (members only). */
export interface MeetingWeatherView {
  meetingId: string;
  /** False for a meeting that is not 조건 탐색형: there is nothing to show. */
  watched: boolean;
  status: MeetingStatus;
  state: WeatherState;
  stateLabel: string;
  placeName: string | null;
  /** Set when the meeting was cancelled for the weather. */
  cancellation: {
    cancelledAt: string;
    /** Returned to every member in full. */
    escrowTokens: number;
    evidence: Omit<WeatherCancelEvidence, 'operatorId'>;
  } | null;
}
