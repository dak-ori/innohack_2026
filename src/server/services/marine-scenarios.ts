// 합성 데이터: the fixed scenarios and the synthetic provider that serves them. No external call.
//
// Every value here is made up for the demo. It is not a measurement, a forecast or any agency's
// data, and it is always labelled 합성 데이터 / 합성 이동시간. A value depends only on the scenario,
// the place and the target hour of the day — never on when it is read — so the same target always
// gets the same value, however often and whenever the batch runs.
import type { DistrictId } from '../../shared/domain.ts';
import {
  dataScenarioLabel,
  SYNTHETIC_PROVIDER,
  SYNTHETIC_TRAVEL_PROVIDER,
  type DataScenarioId,
} from '../../shared/marine.ts';
import { ProviderError, type DataProvider, type ProviderReading } from '../integrations/marine/provider.ts';

export const SYNTHETIC_SEA_DATASET = 'synthetic-sea';
export const SYNTHETIC_STADIUM_DATASET = 'synthetic-stadium';

const HOUR_MS = 3_600_000;

export interface SeaState {
  waveHeightM: number;
  windSpeedMs: number;
  precipProbPct: number;
  /** Stands in for a provider's 활동 지수 (0–100). */
  activityIndex: number;
}

/** Hours of the day (Asia/Seoul, both included) that have a sea reading: daytime only. */
export const SEA_HOURS = { first: 6, last: 18 } as const;

/**
 * 잔잔한 주: every point passes the 초보 limits with its own values. 송정 서핑 is the demo default
 * (파고 0.8 m · 풍속 2 m/s · 강수확률 10% · 활동 지수 80). The two points on 송정 and on 진하 differ on
 * purpose: the SUP 포인트 stands for the sheltered part of the beach.
 */
const CALM: Readonly<Record<string, SeaState>> = {
  'pt-surfing-songjeong': { waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 },
  'pt-surfing-dadaepo': { waveHeightM: 0.9, windSpeedMs: 3, precipProbPct: 20, activityIndex: 70 },
  'pt-surfing-jinha': { waveHeightM: 0.7, windSpeedMs: 3, precipProbPct: 15, activityIndex: 70 },
  'pt-sup-gwangalli': { waveHeightM: 0.2, windSpeedMs: 1.5, precipProbPct: 10, activityIndex: 85 },
  'pt-sup-songjeong': { waveHeightM: 0.15, windSpeedMs: 1, precipProbPct: 10, activityIndex: 80 },
  'pt-sup-jinha': { waveHeightM: 0.1, windSpeedMs: 2, precipProbPct: 15, activityIndex: 75 },
  'pt-fishing-gijang-rock': { waveHeightM: 0.4, windSpeedMs: 3, precipProbPct: 10, activityIndex: 75 },
  'pt-fishing-gijang-boat': { waveHeightM: 0.3, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 },
  'pt-fishing-geoje-rock': { waveHeightM: 0.3, windSpeedMs: 2.5, precipProbPct: 20, activityIndex: 70 },
  'pt-fishing-geoje-boat': { waveHeightM: 0.4, windSpeedMs: 2, precipProbPct: 20, activityIndex: 65 },
  'pt-scuba-busan': { waveHeightM: 0.3, windSpeedMs: 2, precipProbPct: 10, activityIndex: 75 },
  'pt-scuba-geoje': { waveHeightM: 0.2, windSpeedMs: 1.5, precipProbPct: 15, activityIndex: 80 },
};

/**
 * The one clearly unfit stretch of 잔잔한 주, so a choice of point and hour is visible: 다대포 서핑
 * from 13:00 (오후 너울) breaks the 초보 파고·풍속 limits and scores below the minimum for the rest.
 */
const CALM_UNFIT = {
  placeId: 'pt-surfing-dadaepo',
  fromHour: 13,
  state: { waveHeightM: 1.5, windSpeedMs: 7, precipProbPct: 20, activityIndex: 40 },
} as const;

/** 악천후 주: 파고 2.5 m · 풍속 10 m/s at every point and hour; 강수확률 stays the point's own. */
const STORM = { waveHeightM: 2.5, windSpeedMs: 10, activityIndex: 20 } as const;

/**
 * 구장 강수확률 (%), the same in every scenario and at every hour: 사직 높음 (the game an operator later
 * declares rained out — the probability itself never cancels), 문수 보통, 창원 낮음.
 */
const STADIUM_RAIN: Readonly<Record<string, number>> = {
  'st-baseball-sajik': 80,
  'st-baseball-munsu': 50,
  'st-baseball-changwon': 20,
};

/**
 * The sea state of a 포인트 at an hour of the day (Asia/Seoul), or null when the scenario has
 * none: a place without a profile, or an hour outside `SEA_HOURS`. 과거 야구 일정 has the sea of 잔잔한 주.
 */
export function scenarioSeaState(scenario: DataScenarioId, placeId: string, seoulHour: number): SeaState | null {
  const calm = CALM[placeId];
  if (!calm || seoulHour < SEA_HOURS.first || seoulHour > SEA_HOURS.last) return null;
  if (scenario === 'storm-week') return { ...calm, ...STORM };
  if (placeId === CALM_UNFIT.placeId && seoulHour >= CALM_UNFIT.fromHour) return { ...CALM_UNFIT.state };
  return { ...calm };
}

/** The 강수확률 of a 구장, or null for a place the scenarios do not cover. */
export const scenarioStadiumRain = (placeId: string): number | null => STADIUM_RAIN[placeId] ?? null;

// ---------- 합성 이동시간 ----------

type Zone = 'busan-east' | 'busan-west' | 'ulsan' | 'east-gyeongnam' | 'changwon' | 'south-coast' | 'west-gyeongnam';

const ZONE_OF: Record<DistrictId, Zone> = {
  'busan-haeundae': 'busan-east',
  'busan-suyeong': 'busan-east',
  'busan-nam': 'busan-east',
  'busan-gijang': 'busan-east',
  'busan-dongnae': 'busan-east',
  'busan-yeonje': 'busan-east',
  'busan-geumjeong': 'busan-east',
  'busan-jung': 'busan-west',
  'busan-seo': 'busan-west',
  'busan-dong': 'busan-west',
  'busan-yeongdo': 'busan-west',
  'busan-busanjin': 'busan-west',
  'busan-buk': 'busan-west',
  'busan-saha': 'busan-west',
  'busan-sasang': 'busan-west',
  'busan-gangseo': 'busan-west',
  'ulsan-jung': 'ulsan',
  'ulsan-nam': 'ulsan',
  'ulsan-dong': 'ulsan',
  'ulsan-buk': 'ulsan',
  'ulsan-ulju': 'ulsan',
  'gyeongnam-yangsan': 'east-gyeongnam',
  'gyeongnam-gimhae': 'east-gyeongnam',
  'gyeongnam-miryang': 'east-gyeongnam',
  'gyeongnam-changwon': 'changwon',
  'gyeongnam-haman': 'changwon',
  'gyeongnam-changnyeong': 'changwon',
  'gyeongnam-uiryeong': 'changwon',
  'gyeongnam-geoje': 'south-coast',
  'gyeongnam-tongyeong': 'south-coast',
  'gyeongnam-goseong': 'south-coast',
  'gyeongnam-jinju': 'west-gyeongnam',
  'gyeongnam-sacheon': 'west-gyeongnam',
  'gyeongnam-namhae': 'west-gyeongnam',
  'gyeongnam-hadong': 'west-gyeongnam',
  'gyeongnam-sancheong': 'west-gyeongnam',
  'gyeongnam-hamyang': 'west-gyeongnam',
  'gyeongnam-geochang': 'west-gyeongnam',
  'gyeongnam-hapcheon': 'west-gyeongnam',
};

/** Minutes inside one 구·군. */
const SAME_DISTRICT_MINUTES = 20;

/** One-way minutes between two 권역 (symmetric; the diagonal is two different 구·군 of one 권역). */
const ZONE_MINUTES: Record<Zone, Record<Zone, number>> = {
  'busan-east': { 'busan-east': 30, 'busan-west': 45, ulsan: 60, 'east-gyeongnam': 50, changwon: 75, 'south-coast': 120, 'west-gyeongnam': 150 },
  'busan-west': { 'busan-east': 45, 'busan-west': 30, ulsan: 80, 'east-gyeongnam': 40, changwon: 60, 'south-coast': 100, 'west-gyeongnam': 130 },
  ulsan: { 'busan-east': 60, 'busan-west': 80, ulsan: 30, 'east-gyeongnam': 55, changwon: 100, 'south-coast': 160, 'west-gyeongnam': 190 },
  'east-gyeongnam': { 'busan-east': 50, 'busan-west': 40, ulsan: 55, 'east-gyeongnam': 30, changwon: 50, 'south-coast': 110, 'west-gyeongnam': 120 },
  changwon: { 'busan-east': 75, 'busan-west': 60, ulsan: 100, 'east-gyeongnam': 50, changwon: 30, 'south-coast': 80, 'west-gyeongnam': 70 },
  'south-coast': { 'busan-east': 120, 'busan-west': 100, ulsan: 160, 'east-gyeongnam': 110, changwon: 80, 'south-coast': 30, 'west-gyeongnam': 90 },
  'west-gyeongnam': { 'busan-east': 150, 'busan-west': 130, ulsan: 190, 'east-gyeongnam': 120, changwon: 70, 'south-coast': 90, 'west-gyeongnam': 40 },
};

/**
 * 합성 이동시간: one-way minutes from a 출발 구·군 to a place in `placeDistrict`. A 권역 간 기준표,
 * not a route: 20 minutes inside one 구·군, otherwise the table value. Never 0. The table has
 * pairs over 90 minutes (부산 해운대구 → 거제 120) and over 180 (서부경남 ↔ 울산 190), so the
 * 이동 한도 cases are reproducible.
 */
export function syntheticTravelMinutes(fromDistrict: DistrictId, placeDistrict: DistrictId): number {
  if (fromDistrict === placeDistrict) return SAME_DISTRICT_MINUTES;
  return ZONE_MINUTES[ZONE_OF[fromDistrict]][ZONE_OF[placeDistrict]];
}

// ---------- The provider ----------

const seoulHourOf = (instant: number): number => (new Date(instant).getUTCHours() + 9) % 24;

/** The synthetic provider of one scenario: the implementation of `DataProvider` this build ships. */
export function createSyntheticProvider(scenario: DataScenarioId): DataProvider {
  const label = dataScenarioLabel(scenario);
  return {
    name: SYNTHETIC_PROVIDER,
    travelName: SYNTHETIC_TRAVEL_PROVIDER,
    datasets: [
      { id: SYNTHETIC_SEA_DATASET, label: `합성 해황·기상 (${label})` },
      { id: SYNTHETIC_STADIUM_DATASET, label: `합성 구장 강수확률 (${label})` },
    ],

    async readings({ dataset, places, from, to }) {
      if (dataset !== SYNTHETIC_SEA_DATASET && dataset !== SYNTHETIC_STADIUM_DATASET) {
        throw new ProviderError('합성 데이터에 없는 자료 종류입니다.');
      }
      const readings: ProviderReading[] = [];
      const first = Math.ceil(from.getTime() / HOUR_MS) * HOUR_MS;
      for (let instant = first; instant < to.getTime(); instant += HOUR_MS) {
        const targetAt = new Date(instant).toISOString();
        const hour = seoulHourOf(instant);
        for (const place of places) {
          if (dataset === SYNTHETIC_STADIUM_DATASET) {
            const rain = place.kind === 'stadium' ? scenarioStadiumRain(place.id) : null;
            if (rain !== null) {
              readings.push({ placeId: place.id, targetAt, metric: 'precipProbPct', rawValue: rain, rawUnit: '%' });
            }
            continue;
          }
          const sea = place.kind === 'point' ? scenarioSeaState(scenario, place.id, hour) : null;
          if (!sea) continue;
          readings.push(
            { placeId: place.id, targetAt, metric: 'waveHeightM', rawValue: sea.waveHeightM, rawUnit: 'm' },
            { placeId: place.id, targetAt, metric: 'windSpeedMs', rawValue: sea.windSpeedMs, rawUnit: 'm/s' },
            { placeId: place.id, targetAt, metric: 'precipProbPct', rawValue: sea.precipProbPct, rawUnit: '%' },
            { placeId: place.id, targetAt, metric: 'activityIndex', rawValue: sea.activityIndex, rawUnit: '점' },
          );
        }
      }
      return readings;
    },

    async travel({ fromDistrict, place }) {
      return { status: 'ok', minutes: syntheticTravelMinutes(fromDistrict, place.district) };
    },
  };
}
