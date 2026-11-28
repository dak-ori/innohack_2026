// t02: 합성 데이터 (fixed scenarios), the collection batch, the stored readings and the 활동 가능 판정.
// Offline: the default mode calls nothing, and `live` mode is exercised with a scripted provider
// (test/fixtures/marine/fake-provider.ts). Expected numbers are literals from the 기상 기준 of the
// package's meta document, not values computed with the implementation's formula.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAppContext, createIsolatedContext, FIXED_DEMO_EPOCH, type AppContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { ProviderError, type ProviderReading } from '../src/server/integrations/marine/provider.ts';
import { CURRENT_POLICY } from '../src/server/policy.ts';
import { activityRuleSettings, judgeActivity, type HourlyReading } from '../src/server/services/activity-rules.ts';
import { resetDemo } from '../src/server/services/demo.ts';
import { configureIntegrations, integrationStatus } from '../src/server/services/integrations.ts';
import {
  assessableStarts,
  assessActivity,
  COLLECT_JOB,
  collectionDue,
  collectMarineData,
  dataMode,
  ensureTravelEstimates,
  marineDataStatus,
  onMarineDataRefreshed,
  precipitationAt,
  scheduleCollection,
  setDataMode,
  startupDataMode,
  travelEstimate,
} from '../src/server/services/marine-data.ts';
import { DISTRICTS, type MarineCategoryId, type SkillTier } from '../src/shared/domain.ts';
import {
  ASSESSMENT_CAPTION,
  DATA_ORIGIN_LABELS,
  placeMapUrl,
  type ActivityAssessment,
  type CollectionSummary,
  type DataMode,
  type MarineDataStatus,
} from '../src/shared/marine.ts';
import { formatSeoulDateTime, seoulDateKey, seoulTimeKey } from '../src/shared/time.ts';
import { createFakeProvider, hourly, type FakeDataset } from './fixtures/marine/fake-provider.ts';
import { insertMarinePlaces, MARINE_TEST_PLACES } from './fixtures/marine/places.ts';
import { startTestServer } from './helpers.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// The frozen demo clock: 2026-11-28 (토) 09:00 Asia/Seoul.
const EPOCH = '2026-11-28T00:00:00.000Z';
/** 토요일 10:00 and 11:00 Asia/Seoul: the two hours of a 120-minute activity from 10:00. */
const SAT_10 = '2026-11-28T01:00:00.000Z';
const SAT_11 = '2026-11-28T02:00:00.000Z';
const SAT_12 = '2026-11-28T03:00:00.000Z';
const after = (ms: number): string => new Date(FIXED_DEMO_EPOCH + ms).toISOString();

const CALM: DataMode = { mode: 'fixed', scenario: 'calm-week' };
const STORM: DataMode = { mode: 'fixed', scenario: 'storm-week' };
const LIVE: DataMode = { mode: 'live' };

const SONGJEONG = { placeId: 'pt-surfing-songjeong', category: 'surfing', tier: 'beginner', startsAt: new Date(SAT_10) } as const;

const settings = activityRuleSettings(CURRENT_POLICY);

function hour(values: Partial<HourlyReading>): HourlyReading {
  return { at: SAT_10, waveHeightM: null, windSpeedMs: null, precipProbPct: null, activityIndex: null, alerts: [], ...values };
}

async function withApp(fn: (app: AppContext) => void | Promise<void>): Promise<void> {
  const app = createIsolatedContext();
  insertMarinePlaces(app);
  try {
    await fn(app);
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
}

const count = (app: AppContext, table: string): number =>
  (app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

const blockCodes = (assessment: { blocks: { code: string }[] }): string[] => assessment.blocks.map((block) => block.code);

// ---------- The rules (pure) ----------

test('시연 기본값: 서핑 초보 파고 0.8m·풍속 2m/s·강수 10%·지수 80 is eligible with score 86', () => {
  const calm = { waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 };
  const judgement = judgeActivity(settings, 'surfing', 'beginner', [hour(calm), hour({ ...calm, at: SAT_11 })]);
  assert.deepEqual(judgement, {
    verdict: 'eligible',
    score: 86,
    components: { wave: 100, wind: 66.7, rain: 90, index: 80 },
    worst: { waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 },
    limits: { waveHeightM: 1.2, windSpeedMs: 6, precipProbPct: 70, minScore: 60 },
    blocks: [],
    missing: [],
    rulesVersion: 1,
  });
});

// The 기상 기준 table: category, tier, 파고 상한 (m), 풍속 상한 (m/s).
const LIMIT_TABLE: readonly [MarineCategoryId, SkillTier, number, number][] = [
  ['fishing', 'beginner', 1.0, 6],
  ['fishing', 'other', 1.5, 8],
  ['surfing', 'beginner', 1.2, 6],
  ['surfing', 'other', 2.0, 8],
  ['sup', 'beginner', 0.5, 4],
  ['sup', 'other', 0.8, 6],
  ['scuba', 'beginner', 0.8, 5],
  ['scuba', 'other', 1.2, 7],
];
// 서핑 파고 적합도 is 100 at 초보 0.8m · 그 외 1.2m.
const SURF_TARGET: Record<SkillTier, number> = { beginner: 0.8, other: 1.2 };

for (const [category, tier, waveLimit, windLimit] of LIMIT_TABLE) {
  test(`${category} ${tier}: a value equal to the limit passes, a value above it blocks (파고 ${waveLimit}m, 풍속 ${windLimit}m/s)`, () => {
    const judge = (waveHeightM: number, windSpeedMs: number) =>
      judgeActivity(settings, category, tier, [hour({ waveHeightM, windSpeedMs, precipProbPct: 0, activityIndex: 100 })]);

    // 파고 at the limit: its 적합도 is 0, the other three terms are 100 → 30 + 20 + 10 = 60, the minimum.
    const waveAtLimit = judge(waveLimit, 0);
    assert.equal(waveAtLimit.verdict, 'eligible');
    assert.equal(waveAtLimit.score, 60);
    assert.deepEqual(waveAtLimit.limits, { waveHeightM: waveLimit, windSpeedMs: windLimit, precipProbPct: 70, minScore: 60 });
    const waveOver = judge(waveLimit + 0.01, 0);
    assert.equal(waveOver.verdict, 'blocked');
    assert.deepEqual(
      waveOver.blocks.find((block) => block.code === 'wave_over'),
      { code: 'wave_over', label: waveOver.blocks[0]!.label, value: waveLimit + 0.01, limit: waveLimit },
    );
    assert.match(waveOver.blocks[0]!.label, /파고.*상한/);

    // 풍속 at the limit with the best 파고: 40 + 0 + 20 + 10 = 70.
    const bestWave = category === 'surfing' ? SURF_TARGET[tier] : 0;
    const windAtLimit = judge(bestWave, windLimit);
    assert.equal(windAtLimit.verdict, 'eligible');
    assert.equal(windAtLimit.score, 70);
    const windOver = judge(bestWave, windLimit + 0.1);
    assert.equal(windOver.verdict, 'blocked');
    assert.deepEqual(blockCodes(windOver).includes('wind_over'), true);
    assert.equal(windOver.blocks.find((block) => block.code === 'wind_over')?.limit, windLimit);
  });
}

test('강수확률 69% passes and 70% blocks, whatever the other values are', () => {
  const judge = (precipProbPct: number) =>
    judgeActivity(settings, 'surfing', 'beginner', [hour({ waveHeightM: 0.8, windSpeedMs: 0, precipProbPct, activityIndex: 100 })]);
  // 40 + 30 + (100 - 69) × 0.2 + 10 = 86.2
  assert.deepEqual({ verdict: judge(69).verdict, score: judge(69).score, blocks: judge(69).blocks }, { verdict: 'eligible', score: 86.2, blocks: [] });
  const blocked = judge(70);
  assert.equal(blocked.verdict, 'blocked');
  // The score alone (86) would pass: the limit is not offset by the other terms.
  assert.equal(blocked.score, 86);
  assert.deepEqual(blockCodes(blocked), ['rain_over']);
  assert.deepEqual({ value: blocked.blocks[0]!.value, limit: blocked.blocks[0]!.limit }, { value: 70, limit: 70 });
});

test('the least favourable value over the whole activity time decides', () => {
  const judgement = judgeActivity(settings, 'surfing', 'beginner', [
    hour({ at: SAT_10, waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 }),
    hour({ at: SAT_11, waveHeightM: 1.3, windSpeedMs: 1, precipProbPct: 40, activityIndex: 50 }),
  ]);
  assert.deepEqual(judgement.worst, { waveHeightM: 1.3, windSpeedMs: 2, precipProbPct: 40, activityIndex: 50 });
  assert.equal(judgement.verdict, 'blocked');
  assert.equal(blockCodes(judgement).includes('wave_over'), true);
});

test('적합도 terms are linear: 서핑 around its target, the others from 0 to the limit, 강수 = 100 − 확률', () => {
  const fit = (category: MarineCategoryId, tier: SkillTier, waveHeightM: number, windSpeedMs: number, precipProbPct: number) =>
    judgeActivity(settings, category, tier, [hour({ waveHeightM, windSpeedMs, precipProbPct, activityIndex: 100 })]).components;

  // 서핑 초보: 100 at 0.8m, 0 at 0m and at the 1.2m limit.
  assert.equal(fit('surfing', 'beginner', 0.8, 0, 0).wave, 100);
  assert.equal(fit('surfing', 'beginner', 0.4, 0, 0).wave, 50);
  assert.equal(fit('surfing', 'beginner', 1.0, 0, 0).wave, 50);
  assert.equal(fit('surfing', 'beginner', 0, 0, 0).wave, 0);
  assert.equal(fit('surfing', 'beginner', 1.2, 0, 0).wave, 0);
  // 서핑 그 외: 100 at 1.2m, 0 at 0m and at the 2.0m limit.
  assert.equal(fit('surfing', 'other', 1.2, 0, 0).wave, 100);
  assert.equal(fit('surfing', 'other', 0.6, 0, 0).wave, 50);
  assert.equal(fit('surfing', 'other', 1.6, 0, 0).wave, 50);
  assert.equal(fit('surfing', 'other', 2.0, 0, 0).wave, 0);
  // Other categories: 100 at 0, 0 at the limit. Above the limit the term stays 0 (never negative).
  assert.deepEqual(fit('fishing', 'beginner', 0.5, 3, 30), { wave: 50, wind: 50, rain: 70, index: 100 });
  assert.deepEqual(fit('sup', 'beginner', 0.25, 1, 0), { wave: 50, wind: 75, rain: 100, index: 100 });
  assert.deepEqual(fit('scuba', 'other', 0.3, 3.5, 100), { wave: 75, wind: 50, rain: 0, index: 100 });
  assert.deepEqual(fit('fishing', 'beginner', 3, 20, 0), { wave: 0, wind: 0, rain: 100, index: 100 });
});

test('a missing 활동 지수 renormalizes the other weights and is listed as missing', () => {
  const judgement = judgeActivity(settings, 'surfing', 'beginner', [
    hour({ waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: null }),
  ]);
  // (40 + 20 + 18) / 0.9 = 86.67
  assert.equal(judgement.verdict, 'eligible');
  assert.equal(judgement.score, 86.7);
  assert.deepEqual(judgement.components, { wave: 100, wind: 66.7, rain: 90, index: null });
  assert.deepEqual(judgement.missing, ['activityIndex']);
  assert.equal(judgement.worst.activityIndex, null);
});

test('a score of 60 passes and 59.9 blocks with score_low although every limit is met', () => {
  const judge = (activityIndex: number) =>
    judgeActivity(settings, 'fishing', 'beginner', [hour({ waveHeightM: 1.0, windSpeedMs: 0, precipProbPct: 0, activityIndex })]);
  assert.deepEqual({ verdict: judge(100).verdict, score: judge(100).score }, { verdict: 'eligible', score: 60 });
  const low = judge(99);
  assert.equal(low.verdict, 'blocked');
  assert.equal(low.score, 59.9);
  assert.deepEqual(blockCodes(low), ['score_low']);
  assert.deepEqual({ value: low.blocks[0]!.value, limit: low.blocks[0]!.limit }, { value: 59.9, limit: 60 });
});

test('a provider alert blocks regardless of the score', () => {
  const calm = { waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 };
  const judgement = judgeActivity(settings, 'surfing', 'beginner', [hour(calm), hour({ ...calm, at: SAT_11, alerts: ['이안류 위험'] })]);
  assert.equal(judgement.score, 86);
  assert.equal(judgement.verdict, 'blocked');
  assert.deepEqual(judgement.blocks, [{ code: 'provider_alert', label: '제공기관 경보·통제: 이안류 위험', value: null, limit: null }]);
});

test('without 파고·풍속·강수 for every hour there is no verdict: a calm 0.8m wave alone is not 초보 적합', () => {
  const waveOnly = judgeActivity(settings, 'surfing', 'beginner', [hour({ waveHeightM: 0.8 })]);
  assert.deepEqual(
    { verdict: waveOnly.verdict, score: waveOnly.score, blocks: waveOnly.blocks, missing: waveOnly.missing },
    { verdict: 'unknown', score: null, blocks: [], missing: ['windSpeedMs', 'precipProbPct', 'activityIndex'] },
  );
  assert.deepEqual(waveOnly.components, { wave: null, wind: null, rain: null, index: null });

  // One hour of the activity lacks the wind: still no verdict, even though the rest is calm.
  const calm = { waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 };
  const gap = judgeActivity(settings, 'surfing', 'beginner', [hour(calm), hour({ ...calm, at: SAT_11, windSpeedMs: null })]);
  assert.equal(gap.verdict, 'unknown');
  assert.deepEqual(gap.missing, ['windSpeedMs']);
  assert.deepEqual(gap.worst, { waveHeightM: 0.8, windSpeedMs: null, precipProbPct: 10, activityIndex: 80 });

  // No reading at all, and a storm that cannot be scored because the rain is unknown.
  assert.equal(judgeActivity(settings, 'surfing', 'beginner', []).verdict, 'unknown');
  const storm = judgeActivity(settings, 'surfing', 'beginner', [hour({ waveHeightM: 2.5, windSpeedMs: 10 })]);
  assert.deepEqual({ verdict: storm.verdict, blocks: storm.blocks }, { verdict: 'unknown', blocks: [] });
});

// ---------- 합성 데이터 (fixed scenarios) ----------

test('the default mode is 합성 데이터 (잔잔한 주): no network, and the same result on every database', async () => {
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (() => {
    fetchCalls += 1;
    throw new Error('fixed mode must not use the network');
  }) as typeof fetch;
  try {
    const assessments: ActivityAssessment[] = [];
    for (let run = 0; run < 2; run += 1) {
      await withApp(async (app) => {
        assert.deepEqual(dataMode(app), CALM);
        // Nothing is stored before the first batch: no verdict rather than a guess.
        assert.equal(assessActivity(app, SONGJEONG).verdict, 'unknown');
        const summary = await collectMarineData(app);
        assert.equal(summary.failure, null);
        assert.deepEqual(
          summary.datasets.map((dataset) => [dataset.dataset, dataset.provider, dataset.ok, dataset.readings]),
          [
            // 12 포인트 × 15일 × 13시간(06~18시) × 4 항목, 3 구장 × 15일 × 24시간.
            ['synthetic-sea', '합성 데이터', true, 9360],
            ['synthetic-stadium', '합성 데이터', true, 1080],
          ],
        );
        assessments.push(assessActivity(app, SONGJEONG));
      });
    }
    assert.equal(fetchCalls, 0);
    assert.deepEqual(assessments[0], {
      placeId: 'pt-surfing-songjeong',
      category: 'surfing',
      tier: 'beginner',
      startsAt: SAT_10,
      endsAt: SAT_12,
      verdict: 'eligible',
      score: 86,
      components: { wave: 100, wind: 66.7, rain: 90, index: 80 },
      worst: { waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 },
      limits: { waveHeightM: 1.2, windSpeedMs: 6, precipProbPct: 70, minScore: 60 },
      blocks: [],
      missing: [],
      rulesVersion: 1,
      origin: 'fixed',
      sources: [
        {
          provider: '합성 데이터',
          dataset: '합성 해황·기상 (잔잔한 주)',
          origin: 'fixed',
          fetchedAt: EPOCH,
          // The collected range: today 00:00 Asia/Seoul + 15 days.
          validUntil: '2026-12-12T15:00:00.000Z',
          failure: null,
        },
      ],
      assessedAt: EPOCH,
    });
    assert.deepEqual(assessments[1], assessments[0]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('합성 데이터 is labelled as synthetic, never as an agency or as live data', async () => {
  assert.equal(DATA_ORIGIN_LABELS.fixed, '합성 데이터 (고정 시나리오)');
  assert.equal(ASSESSMENT_CAPTION, '시연용 적합도 기준 — 공식 활동 허가나 안전 보장이 아닙니다');
  await withApp(async (app) => {
    await collectMarineData(app);
    await ensureTravelEstimates(app, [{ fromDistrict: 'busan-haeundae', placeId: 'pt-surfing-songjeong' }]);
    const shown = JSON.stringify({
      assessment: assessActivity(app, SONGJEONG),
      rain: precipitationAt(app, 'st-baseball-sajik', new Date(SAT_10)),
      travel: travelEstimate(app, 'busan-haeundae', 'pt-surfing-songjeong'),
      status: integrationStatus(app),
    });
    for (const name of ['국립해양조사원', '기상청', 'KHOA', 'KMA', 'Open-Meteo', '카카오', '네이버', 'TMAP', '실시간 공공데이터']) {
      assert.equal(shown.includes(name), false, `${name} must not label synthetic data`);
    }
    assert.equal(shown.includes('"origin":"live"'), false);
    assert.equal(shown.includes('"origin":"cache"'), false);
  });
});

test('잔잔한 주 → 악천후 주 changes the assessment of the same target, and a scenario never serves another one\'s values', async () => {
  await withApp(async (app) => {
    await collectMarineData(app);
    assert.equal(assessActivity(app, SONGJEONG).verdict, 'eligible');

    setDataMode(app, STORM);
    assert.deepEqual(dataMode(app), STORM);
    // Until the batch has loaded the new scenario there is no verdict — not the calm values.
    const between = assessActivity(app, SONGJEONG);
    assert.deepEqual({ verdict: between.verdict, sources: between.sources, origin: between.origin }, { verdict: 'unknown', sources: [], origin: 'fixed' });

    await collectMarineData(app);
    const storm = assessActivity(app, SONGJEONG);
    assert.equal(storm.verdict, 'blocked');
    assert.deepEqual(storm.worst, { waveHeightM: 2.5, windSpeedMs: 10, precipProbPct: 10, activityIndex: 20 });
    assert.deepEqual(
      storm.blocks.map((block) => [block.code, block.value, block.limit]),
      [
        ['wave_over', 2.5, 1.2],
        ['wind_over', 10, 6],
        // 0 + 0 + 90 × 0.2 + 20 × 0.1 = 20
        ['score_low', 20, 60],
      ],
    );
    assert.equal(storm.sources[0]?.dataset, '합성 해황·기상 (악천후 주)');
    assert.equal(storm.origin, 'fixed');
    // The switch replaced the readings: still one row per place, hour and metric.
    assert.equal(count(app, 'marine_readings'), 10440);
    // The 그 외 tier (파고 2.0m · 풍속 8m/s) is blocked as well.
    assert.equal(assessActivity(app, { ...SONGJEONG, tier: 'other' }).verdict, 'blocked');

    setDataMode(app, CALM);
    await collectMarineData(app);
    const calm = assessActivity(app, SONGJEONG);
    assert.deepEqual({ verdict: calm.verdict, score: calm.score }, { verdict: 'eligible', score: 86 });
    assert.equal(count(app, 'marine_readings'), 10440);
  });
});

test('잔잔한 주: every point passes for 초보 in the morning, and 다대포 from 13:00 is clearly unfit', async () => {
  await withApp(async (app) => {
    await collectMarineData(app);
    const verdicts = MARINE_TEST_PLACES.filter((place) => place.kind === 'point').map((place) => {
      const assessment = assessActivity(app, {
        placeId: place.id,
        category: place.category as MarineCategoryId,
        tier: 'beginner',
        startsAt: new Date(SAT_10),
      });
      return [place.id, assessment.verdict, assessment.score];
    });
    assert.deepEqual(verdicts, [
      ['pt-surfing-songjeong', 'eligible', 86],
      ['pt-surfing-dadaepo', 'eligible', 68],
      ['pt-surfing-jinha', 'eligible', 74],
      ['pt-sup-gwangalli', 'eligible', 69.3],
      ['pt-sup-songjeong', 'eligible', 76.5],
      ['pt-sup-jinha', 'eligible', 71.5],
      ['pt-fishing-gijang-rock', 'eligible', 64.5],
      ['pt-fishing-gijang-boat', 'eligible', 74],
      ['pt-fishing-geoje-rock', 'eligible', 68.5],
      ['pt-fishing-geoje-boat', 'eligible', 66.5],
      ['pt-scuba-busan', 'eligible', 68.5],
      ['pt-scuba-geoje', 'eligible', 76],
    ]);

    const dadaepo = (seoulHour: number, tier: SkillTier) =>
      assessActivity(app, {
        placeId: 'pt-surfing-dadaepo',
        category: 'surfing',
        tier,
        startsAt: new Date(Date.parse('2026-11-27T15:00:00.000Z') + seoulHour * HOUR),
      });
    const afternoon = dadaepo(15, 'beginner');
    assert.equal(afternoon.verdict, 'blocked');
    assert.deepEqual(afternoon.worst, { waveHeightM: 1.5, windSpeedMs: 7, precipProbPct: 20, activityIndex: 40 });
    assert.deepEqual(blockCodes(afternoon), ['wave_over', 'wind_over', 'score_low']);
    // Inside the 그 외 limits (2.0m, 8m/s) but below the minimum score.
    assert.deepEqual(blockCodes(dadaepo(15, 'other')), ['score_low']);
    // A 12:00 start runs into the 13:00 hour: the worst hour of the activity decides.
    assert.equal(dadaepo(12, 'beginner').worst.waveHeightM, 1.5);
    assert.equal(dadaepo(12, 'beginner').verdict, 'blocked');
    assert.equal(dadaepo(11, 'beginner').verdict, 'eligible');
  });
});

test('assessableStarts lists only the hours whose whole activity time has readings', async () => {
  await withApp(async (app) => {
    const sunday = { from: new Date('2026-11-28T15:00:00.000Z'), to: new Date('2026-11-29T15:00:00.000Z') };
    assert.deepEqual(assessableStarts(app, { placeId: 'pt-surfing-songjeong', category: 'surfing', ...sunday }), []);
    await collectMarineData(app);
    const starts = (placeId: string, category: MarineCategoryId) =>
      assessableStarts(app, { placeId, category, ...sunday }).map((start) => `${seoulDateKey(start)} ${seoulTimeKey(start)}`);
    // Readings exist for 06~18시. 서핑 lasts 120 minutes: the last start is 17:00.
    assert.deepEqual(
      starts('pt-surfing-songjeong', 'surfing'),
      ['06:00', '07:00', '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00'].map(
        (time) => `2026-11-29 ${time}`,
      ),
    );
    // 낚시 lasts 180 minutes: the last start is 16:00.
    assert.deepEqual(
      starts('pt-fishing-gijang-rock', 'fishing'),
      ['06:00', '07:00', '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00'].map(
        (time) => `2026-11-29 ${time}`,
      ),
    );
    // A 구장 has no sea readings, and nothing is collected beyond the range.
    assert.deepEqual(starts('st-baseball-sajik', 'surfing'), []);
    // Asking for a place that is not a 활동 포인트 is a mistake, not "no data".
    assert.throws(() => assessActivity(app, { ...SONGJEONG, placeId: 'pt-surfing-typo' }), /활동 포인트를 찾을 수 없습니다/);
    assert.throws(() => assessActivity(app, { ...SONGJEONG, placeId: 'st-baseball-sajik' }), /활동 포인트를 찾을 수 없습니다/);
    const beyond = { from: new Date('2026-12-20T15:00:00.000Z'), to: new Date('2026-12-21T15:00:00.000Z') };
    assert.deepEqual(assessableStarts(app, { placeId: 'pt-surfing-songjeong', category: 'surfing', ...beyond }), []);
    // from is included, to is excluded.
    const one = assessableStarts(app, {
      placeId: 'pt-surfing-songjeong',
      category: 'surfing',
      from: new Date(SAT_10),
      to: new Date(SAT_11),
    });
    assert.deepEqual(one.map((start) => start.toISOString()), [SAT_10]);
  });
});

test('구장 강수확률: 사직 80% · 문수 50% · 창원 20% in every scenario, with a synthetic source', async () => {
  await withApp(async (app) => {
    const evening = new Date('2026-12-01T09:30:00.000Z'); // 화요일 18:30
    assert.equal(precipitationAt(app, 'st-baseball-sajik', evening), null);
    for (const mode of [CALM, STORM, { mode: 'fixed', scenario: 'baseball-past' }] as DataMode[]) {
      setDataMode(app, mode);
      await collectMarineData(app);
      assert.deepEqual(
        ['st-baseball-sajik', 'st-baseball-munsu', 'st-baseball-changwon'].map((id) => precipitationAt(app, id, evening)?.precipProbPct),
        [80, 50, 20],
      );
    }
    const sajik = precipitationAt(app, 'st-baseball-sajik', evening);
    assert.deepEqual(sajik?.source, {
      provider: '합성 데이터',
      dataset: '합성 구장 강수확률 (과거 야구 일정)',
      origin: 'fixed',
      fetchedAt: EPOCH,
      validUntil: '2026-12-12T15:00:00.000Z',
      failure: null,
    });
    // 과거 야구 일정 has the sea of 잔잔한 주.
    assert.equal(assessActivity(app, SONGJEONG).score, 86);
    assert.equal(precipitationAt(app, 'pt-surfing-songjeong', new Date(SAT_10))?.precipProbPct, 10);
    // No reading for a point at night or for an unknown place: null, never 0.
    assert.equal(precipitationAt(app, 'pt-surfing-songjeong', new Date('2026-11-28T18:00:00.000Z')), null);
    assert.equal(precipitationAt(app, 'no-such-place', evening), null);
  });
});

test('합성 이동시간: every 출발 구·군 to every place, never 0, with pairs over 90 and over 180 minutes', async () => {
  await withApp(async (app) => {
    assert.deepEqual(travelEstimate(app, 'busan-haeundae', 'pt-surfing-songjeong'), {
      fromDistrict: 'busan-haeundae',
      placeId: 'pt-surfing-songjeong',
      status: 'unavailable',
      minutes: null,
      origin: 'fixed',
      provider: '합성 이동시간',
      fetchedAt: null,
      failure: '아직 조회하지 않았습니다.',
    });
    await collectMarineData(app);
    assert.deepEqual(travelEstimate(app, 'busan-haeundae', 'pt-surfing-songjeong'), {
      fromDistrict: 'busan-haeundae',
      placeId: 'pt-surfing-songjeong',
      status: 'ok',
      minutes: 20,
      origin: 'fixed',
      provider: '합성 이동시간',
      fetchedAt: EPOCH,
      failure: null,
    });
    const minutes = (from: (typeof DISTRICTS)[number]['id'], placeId: string) => travelEstimate(app, from, placeId).minutes;
    assert.equal(minutes('busan-suyeong', 'pt-surfing-songjeong'), 30);
    assert.equal(minutes('busan-busanjin', 'pt-surfing-songjeong'), 45);
    assert.equal(minutes('busan-haeundae', 'pt-fishing-geoje-rock'), 120); // over the 90-minute default
    assert.equal(minutes('ulsan-ulju', 'pt-fishing-geoje-boat'), 160);
    assert.equal(minutes('gyeongnam-hadong', 'pt-surfing-jinha'), 190); // over the 180-minute maximum

    const all = DISTRICTS.flatMap((district) => MARINE_TEST_PLACES.map((place) => travelEstimate(app, district.id, place.id)));
    assert.equal(all.length, 39 * 15);
    assert.equal(all.every((estimate) => estimate.status === 'ok' && estimate.origin === 'fixed' && estimate.provider === '합성 이동시간'), true);
    assert.equal(Math.min(...all.map((estimate) => estimate.minutes ?? 0)), 20);
    assert.equal(count(app, 'travel_estimates'), 585);
  });
});

test('the batch is idempotent: running twice and restarting on the same database file leaves the same rows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'marine-data-'));
  const open = (): AppContext => {
    const app = createAppContext({ dbPath: join(dir, 'app.db'), realNow: () => FIXED_DEMO_EPOCH, demoMode: true });
    insertMarinePlaces(app);
    return app;
  };
  const snapshot = (app: AppContext) => ({
    readings: app.db.prepare('SELECT * FROM marine_readings ORDER BY place_id, target_at, metric, dataset').all(),
    assessments: app.db.prepare('SELECT * FROM activity_assessments ORDER BY place_id, category, tier, starts_at').all(),
    travel: app.db.prepare('SELECT * FROM travel_estimates ORDER BY from_district, place_id, origin').all(),
    status: app.db.prepare('SELECT * FROM marine_dataset_status ORDER BY dataset').all(),
  });
  try {
    let app = open();
    const first = await collectMarineData(app);
    const once = snapshot(app);
    assert.equal(once.readings.length, 10440);
    assert.equal(once.travel.length, 585);
    // 8 포인트 × 12 시작 시각 + 4 낚시 포인트 × 11, × 15일 × 2 숙련도 구분.
    assert.equal(once.assessments.length, 4200);
    assert.equal(first.assessments, 4200);

    const second = await collectMarineData(app);
    assert.deepEqual(snapshot(app), once);
    // The generic data snapshot other tests compare states with reads these tables too.
    const generic = snapshotData(app.db);
    assert.deepEqual(
      [generic.marine_readings?.length, generic.activity_assessments?.length, generic.travel_estimates?.length, generic.marine_dataset_status?.length],
      [10440, 4200, 585, 2],
    );
    assert.deepEqual(second.datasets, first.datasets);
    await app.jobs.idle();
    app.db.close();

    app = open();
    assert.deepEqual(snapshot(app), once, 'the stored data survives a restart');
    await collectMarineData(app);
    assert.deepEqual(snapshot(app), once, 'a batch after a restart adds no duplicate state');
    assert.equal(assessActivity(app, SONGJEONG).score, 86);
    await app.jobs.idle();
    app.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a stored reading keeps its target, fetch time, source, validity, raw value and unit, and the rules version', async () => {
  await withApp(async (app) => {
    await collectMarineData(app);
    const row = app.db
      .prepare("SELECT * FROM marine_readings WHERE place_id = 'pt-surfing-songjeong' AND target_at = ? AND metric = 'waveHeightM'")
      .get(SAT_10);
    assert.deepEqual({ ...row }, {
      place_id: 'pt-surfing-songjeong',
      target_at: SAT_10,
      metric: 'waveHeightM',
      dataset: 'synthetic-sea',
      dataset_label: '합성 해황·기상 (잔잔한 주)',
      provider: '합성 데이터',
      origin: 'fixed',
      scenario: 'calm-week',
      priority: 0,
      value: 0.8,
      raw_value: '0.8',
      raw_unit: 'm',
      alert: null,
      fetched_at: EPOCH,
      valid_until: '2026-12-12T15:00:00.000Z',
      rules_version: 1,
    });
    const assessment = app.db
      .prepare("SELECT * FROM activity_assessments WHERE place_id = 'pt-surfing-songjeong' AND tier = 'beginner' AND starts_at = ?")
      .get(SAT_10) as { detail: string } & Record<string, unknown>;
    const { detail, ...columns } = assessment;
    assert.deepEqual({ ...columns }, {
      place_id: 'pt-surfing-songjeong',
      category: 'surfing',
      tier: 'beginner',
      starts_at: SAT_10,
      ends_at: SAT_12,
      verdict: 'eligible',
      score: 86,
      origin: 'fixed',
      rules_version: 1,
      assessed_at: EPOCH,
    });
    const stored = JSON.parse(detail) as { blocks: unknown[]; sources: { provider: string }[]; components: unknown };
    assert.deepEqual(stored.blocks, []);
    assert.deepEqual(stored.components, { wave: 100, wind: 66.7, rain: 90, index: 80 });
    assert.equal(stored.sources[0]?.provider, '합성 데이터');

    // An unchanged re-assessment rewrites nothing; a changed one updates the same row.
    app.clock.advance(5 * MINUTE);
    assessActivity(app, SONGJEONG);
    assert.equal(
      (app.db.prepare("SELECT assessed_at FROM activity_assessments WHERE place_id = 'pt-surfing-songjeong' AND tier = 'beginner' AND starts_at = ?").get(SAT_10) as { assessed_at: string }).assessed_at,
      EPOCH,
    );
    setDataMode(app, STORM);
    await collectMarineData(app);
    const updated = app.db
      .prepare("SELECT verdict, score, assessed_at FROM activity_assessments WHERE place_id = 'pt-surfing-songjeong' AND tier = 'beginner' AND starts_at = ?")
      .all(SAT_10);
    assert.deepEqual(updated.map((item) => ({ ...item })), [{ verdict: 'blocked', score: 20, assessed_at: after(5 * MINUTE) }]);
  });
});

// ---------- `live` mode with a scripted provider ----------

const SEA_TARGETS = [SAT_10, SAT_11];
const calmSea = (): ProviderReading[] =>
  hourly('pt-surfing-songjeong', SEA_TARGETS, {
    waveHeightM: [0.8, 'm'],
    windSpeedMs: [2, 'm/s'],
    precipProbPct: [10, '%'],
    activityIndex: [80, '점'],
  });

function liveApp(app: AppContext, datasets: FakeDataset[], travel?: Parameters<typeof createFakeProvider>[0]['travel']) {
  const provider = createFakeProvider({ datasets, travel });
  app.marine.liveProvider = provider;
  setDataMode(app, LIVE);
  return provider;
}

test('live: provider units are converted, the raw value and unit are kept, and the value is labelled 실시간', async () => {
  await withApp(async (app) => {
    liveApp(app, [
      {
        id: 'sea',
        label: '테스트 해황',
        read: () =>
          hourly('pt-surfing-songjeong', SEA_TARGETS, {
            waveHeightM: [80, 'cm'],
            windSpeedMs: [7.2, 'km/h'],
            precipProbPct: [10, '%'],
            activityIndex: [80, '점'],
          }),
      },
    ]);
    const summary = await collectMarineData(app);
    assert.deepEqual(summary.datasets, [
      { dataset: 'sea', label: '테스트 해황', provider: '테스트 제공자', ok: true, readings: 8, missing: 0, failure: null },
    ]);
    const assessment = assessActivity(app, SONGJEONG);
    assert.deepEqual(assessment.worst, { waveHeightM: 0.8, windSpeedMs: 2, precipProbPct: 10, activityIndex: 80 });
    assert.deepEqual({ verdict: assessment.verdict, score: assessment.score, origin: assessment.origin }, { verdict: 'eligible', score: 86, origin: 'live' });
    assert.deepEqual(assessment.sources, [
      {
        provider: '테스트 제공자',
        dataset: '테스트 해황',
        origin: 'live',
        fetchedAt: EPOCH,
        validUntil: after(30 * MINUTE), // the cache TTL
        failure: null,
      },
    ]);
    const rows = app.db
      .prepare("SELECT metric, value, raw_value, raw_unit, origin, scenario FROM marine_readings WHERE target_at = ? AND metric IN ('waveHeightM', 'windSpeedMs') ORDER BY metric")
      .all(SAT_10);
    assert.deepEqual(rows.map((row) => ({ ...row })), [
      { metric: 'waveHeightM', value: 0.8, raw_value: '80', raw_unit: 'cm', origin: 'live', scenario: null },
      { metric: 'windSpeedMs', value: 2, raw_value: '7.2', raw_unit: 'km/h', origin: 'live', scenario: null },
    ]);
    // 21.6 km/h is exactly the 초보 풍속 상한 6 m/s: the conversion must not push it over.
    liveApp(app, [
      {
        id: 'sea',
        label: '테스트 해황',
        read: () =>
          hourly('pt-surfing-songjeong', SEA_TARGETS, {
            waveHeightM: [80, 'cm'],
            windSpeedMs: [21.6, 'km/h'],
            precipProbPct: [0, '%'],
            activityIndex: [100, '점'],
          }),
      },
    ]);
    await collectMarineData(app);
    const atLimit = assessActivity(app, SONGJEONG);
    assert.equal(atLimit.worst.windSpeedMs, 6);
    assert.deepEqual({ verdict: atLimit.verdict, score: atLimit.score }, { verdict: 'eligible', score: 70 });
  });
});

test('live: fresh for 30 minutes, then the last cache with its original fetch time and the failure reason, and no verdict after 6 hours', async () => {
  await withApp(async (app) => {
    let failing = false;
    const provider = liveApp(app, [
      {
        id: 'sea',
        label: '테스트 해황',
        read: () => {
          if (failing) throw new ProviderError('제공기관 응답 없음 (HTTP 503)');
          return calmSea();
        },
      },
    ]);
    await collectMarineData(app);

    app.clock.advance(30 * MINUTE);
    assert.equal(assessActivity(app, SONGJEONG).origin, 'live', 'the TTL includes its last minute');

    // Past the TTL without a new batch: the stored value is already a cache.
    app.clock.advance(1 * MINUTE);
    const late = assessActivity(app, SONGJEONG);
    assert.deepEqual({ origin: late.origin, failure: late.sources[0]?.failure }, { origin: 'cache', failure: '수집 주기 안에 갱신되지 않았습니다.' });

    failing = true;
    const failed = await collectMarineData(app);
    assert.deepEqual(failed.datasets, [
      { dataset: 'sea', label: '테스트 해황', provider: '테스트 제공자', ok: false, readings: 0, missing: 0, failure: '제공기관 응답 없음 (HTTP 503)' },
    ]);
    // The earlier rows are untouched: same values, original fetch time.
    assert.deepEqual(
      app.db.prepare('SELECT DISTINCT fetched_at FROM marine_readings').all().map((row) => ({ ...row })),
      [{ fetched_at: EPOCH }],
    );
    const cached = assessActivity(app, SONGJEONG);
    assert.deepEqual({ verdict: cached.verdict, score: cached.score, origin: cached.origin }, { verdict: 'eligible', score: 86, origin: 'cache' });
    assert.deepEqual(cached.sources, [
      {
        provider: '테스트 제공자',
        dataset: '테스트 해황',
        origin: 'cache',
        fetchedAt: EPOCH,
        validUntil: after(6 * HOUR), // the stale limit
        failure: '제공기관 응답 없음 (HTTP 503)',
      },
    ]);
    assert.equal(precipitationAt(app, 'pt-surfing-songjeong', new Date(SAT_10))?.source.origin, 'cache');
    const status = marineDataStatus(app).datasets[0];
    assert.deepEqual(
      { lastSuccessAt: status?.lastSuccessAt, lastFailureAt: status?.lastFailureAt, lastFailure: status?.lastFailure },
      { lastSuccessAt: EPOCH, lastFailureAt: after(31 * MINUTE), lastFailure: '제공기관 응답 없음 (HTTP 503)' },
    );

    // Exactly 6 hours after the fetch the cache still stands in; one minute later nothing is usable.
    app.clock.set(new Date(FIXED_DEMO_EPOCH + 6 * HOUR));
    await collectMarineData(app);
    assert.equal(assessActivity(app, SONGJEONG).origin, 'cache');
    assert.deepEqual(assessableStarts(app, { placeId: 'pt-surfing-songjeong', category: 'surfing', from: new Date(SAT_10), to: new Date(SAT_11) }).length, 1);

    app.clock.advance(1 * MINUTE);
    await collectMarineData(app);
    const expired = assessActivity(app, SONGJEONG);
    // A provider failure is not bad weather: no verdict, no block, no score.
    assert.deepEqual(
      { verdict: expired.verdict, score: expired.score, blocks: expired.blocks, sources: expired.sources, origin: expired.origin },
      { verdict: 'unknown', score: null, blocks: [], sources: [], origin: 'live' },
    );
    assert.deepEqual(expired.missing, ['waveHeightM', 'windSpeedMs', 'precipProbPct', 'activityIndex']);
    assert.deepEqual(assessableStarts(app, { placeId: 'pt-surfing-songjeong', category: 'surfing', from: new Date(SAT_10), to: new Date(SAT_11) }), []);
    assert.equal(precipitationAt(app, 'pt-surfing-songjeong', new Date(SAT_10)), null);
    // The stored assessment follows: the batch re-computed it to "no verdict".
    assert.deepEqual(
      app.db.prepare("SELECT DISTINCT verdict FROM activity_assessments WHERE place_id = 'pt-surfing-songjeong'").all().map((row) => ({ ...row })),
      [{ verdict: 'unknown' }],
    );

    // The provider recovers: live again, with the new fetch time.
    failing = false;
    await collectMarineData(app);
    const recovered = assessActivity(app, SONGJEONG);
    assert.deepEqual(
      { verdict: recovered.verdict, origin: recovered.origin, fetchedAt: recovered.sources[0]?.fetchedAt, failure: recovered.sources[0]?.failure },
      { verdict: 'eligible', origin: 'live', fetchedAt: after(6 * HOUR + MINUTE), failure: null },
    );
    assert.equal(provider.readingCalls.length, 5);
  });
});

test('live: a provider validity shorter than the TTL is respected', async () => {
  await withApp(async (app) => {
    liveApp(app, [
      {
        id: 'sea',
        label: '테스트 해황',
        read: () =>
          hourly(
            'pt-surfing-songjeong',
            SEA_TARGETS,
            { waveHeightM: [0.8, 'm'], windSpeedMs: [2, 'm/s'], precipProbPct: [10, '%'], activityIndex: [80, '점'] },
            after(10 * MINUTE),
          ),
      },
    ]);
    await collectMarineData(app);
    app.clock.advance(10 * MINUTE);
    const valid = assessActivity(app, SONGJEONG);
    assert.deepEqual({ verdict: valid.verdict, origin: valid.origin, validUntil: valid.sources[0]?.validUntil }, { verdict: 'eligible', origin: 'live', validUntil: after(10 * MINUTE) });
    app.clock.advance(1 * MINUTE);
    assert.equal(assessActivity(app, SONGJEONG).verdict, 'unknown');
  });
});

test('live: a missing required value gives no verdict; a missing 활동 지수 only renormalizes', async () => {
  await withApp(async (app) => {
    let values: Parameters<typeof hourly>[2] = {
      waveHeightM: [0.8, 'm'],
      windSpeedMs: [2, 'm/s'],
      precipProbPct: [null, '%'],
      activityIndex: [80, '점'],
    };
    liveApp(app, [{ id: 'sea', label: '테스트 해황', read: () => hourly('pt-surfing-songjeong', SEA_TARGETS, values) }]);
    const summary = await collectMarineData(app);
    assert.deepEqual({ readings: summary.datasets[0]?.readings, missing: summary.datasets[0]?.missing }, { readings: 6, missing: 2 });
    const noRain = assessActivity(app, SONGJEONG);
    assert.deepEqual({ verdict: noRain.verdict, score: noRain.score, missing: noRain.missing }, { verdict: 'unknown', score: null, missing: ['precipProbPct'] });
    assert.equal(precipitationAt(app, 'pt-surfing-songjeong', new Date(SAT_10)), null);

    values = { waveHeightM: [0.8, 'm'], windSpeedMs: [2, 'm/s'], precipProbPct: [10, '%'], activityIndex: [null, '점'] };
    await collectMarineData(app);
    const noIndex = assessActivity(app, SONGJEONG);
    assert.deepEqual({ verdict: noIndex.verdict, score: noIndex.score, missing: noIndex.missing }, { verdict: 'eligible', score: 86.7, missing: ['activityIndex'] });

    // A value that disappears from a successful response is gone, not kept from the earlier batch.
    values = { windSpeedMs: [2, 'm/s'], precipProbPct: [10, '%'] };
    await collectMarineData(app);
    assert.deepEqual(assessActivity(app, SONGJEONG).missing, ['waveHeightM', 'activityIndex']);
  });
});

test('live: one failing dataset does not stop the others, and only its values become a cache', async () => {
  await withApp(async (app) => {
    let seaFails = false;
    liveApp(app, [
      {
        id: 'sea',
        label: '테스트 해황',
        read: () => {
          if (seaFails) throw new ProviderError('해황 자료 점검 중');
          return hourly('pt-surfing-songjeong', SEA_TARGETS, { waveHeightM: [0.8, 'm'], windSpeedMs: [2, 'm/s'], activityIndex: [80, '점'] });
        },
      },
      { id: 'rain', label: '테스트 강수', read: () => hourly('pt-surfing-songjeong', SEA_TARGETS, { precipProbPct: [10, '%'] }) },
    ]);
    await collectMarineData(app);
    app.clock.advance(31 * MINUTE);
    seaFails = true;
    const summary = await collectMarineData(app);
    assert.deepEqual(
      summary.datasets.map((dataset) => [dataset.dataset, dataset.ok, dataset.readings, dataset.failure]),
      [
        ['sea', false, 0, '해황 자료 점검 중'],
        ['rain', true, 2, null],
      ],
    );
    const assessment = assessActivity(app, SONGJEONG);
    assert.deepEqual({ verdict: assessment.verdict, score: assessment.score, origin: assessment.origin }, { verdict: 'eligible', score: 86, origin: 'cache' });
    assert.deepEqual(
      assessment.sources.map((source) => [source.dataset, source.origin, source.fetchedAt, source.failure]),
      [
        ['테스트 해황', 'cache', EPOCH, '해황 자료 점검 중'],
        ['테스트 강수', 'live', after(31 * MINUTE), null],
      ],
    );
  });
});

test('live: a target outside the provider\'s forecast range has no verdict and is not offered as a start', async () => {
  await withApp(async (app) => {
    // The provider only reaches two days ahead: 토요일 and 일요일 06~18시.
    const targets = [0, 1].flatMap((day) =>
      Array.from({ length: 13 }, (_, index) => new Date(Date.parse('2026-11-27T21:00:00.000Z') + day * 24 * HOUR + index * HOUR).toISOString()),
    );
    liveApp(app, [
      {
        id: 'sea',
        label: '테스트 해황',
        read: () =>
          hourly('pt-surfing-songjeong', targets, { waveHeightM: [0.8, 'm'], windSpeedMs: [2, 'm/s'], precipProbPct: [10, '%'], activityIndex: [80, '점'] }),
      },
    ]);
    await collectMarineData(app);
    assert.equal(assessActivity(app, SONGJEONG).verdict, 'eligible');
    const thursday = assessActivity(app, { ...SONGJEONG, startsAt: new Date('2026-12-03T01:00:00.000Z') });
    assert.deepEqual({ verdict: thursday.verdict, sources: thursday.sources }, { verdict: 'unknown', sources: [] });
    const week = assessableStarts(app, {
      placeId: 'pt-surfing-songjeong',
      category: 'surfing',
      from: new Date('2026-11-27T15:00:00.000Z'),
      to: new Date('2026-12-04T15:00:00.000Z'),
    });
    assert.equal(week.length, 24);
    assert.deepEqual([...new Set(week.map((start) => seoulDateKey(start)))], ['2026-11-28', '2026-11-29']);
  });
});

test('live: a provider alert (이안류 위험) blocks a calm candidate, and lifts when the provider drops it', async () => {
  await withApp(async (app) => {
    let alert = true;
    liveApp(app, [
      { id: 'sea', label: '테스트 해황', read: calmSea },
      {
        id: 'hazard',
        label: '테스트 이안류',
        read: () => (alert ? [{ placeId: 'pt-surfing-songjeong', targetAt: SAT_11, metric: 'alert', message: '이안류 위험' }] : []),
      },
    ]);
    await collectMarineData(app);
    const blocked = assessActivity(app, SONGJEONG);
    assert.deepEqual({ verdict: blocked.verdict, score: blocked.score }, { verdict: 'blocked', score: 86 });
    assert.deepEqual(blocked.blocks, [{ code: 'provider_alert', label: '제공기관 경보·통제: 이안류 위험', value: null, limit: null }]);
    assert.deepEqual(blocked.sources.map((source) => source.dataset), ['테스트 해황', '테스트 이안류']);
    // The alert covers 11:00 only: an activity that ends before it is not blocked.
    assert.equal(assessActivity(app, { ...SONGJEONG, startsAt: new Date('2026-11-28T00:00:00.000Z') }).verdict, 'unknown'); // 09:00 has no reading
    alert = false;
    await collectMarineData(app);
    assert.deepEqual(assessActivity(app, SONGJEONG).blocks, []);
    assert.equal(assessActivity(app, SONGJEONG).verdict, 'eligible');
  });
});

test('live: a malformed response fails its dataset with a reason and leaves the earlier readings', async () => {
  await withApp(async (app) => {
    let response: () => ProviderReading[] = calmSea;
    liveApp(app, [{ id: 'sea', label: '테스트 해황', read: () => response() }]);
    await collectMarineData(app);
    const before = app.db.prepare('SELECT * FROM marine_readings ORDER BY target_at, metric').all();

    const failures: (string | null)[] = [];
    const attempt = async (next: () => ProviderReading[]) => {
      response = next;
      failures.push((await collectMarineData(app)).datasets[0]?.failure ?? null);
      assert.deepEqual(app.db.prepare('SELECT * FROM marine_readings ORDER BY target_at, metric').all(), before);
    };
    await attempt(() => hourly('pt-surfing-songjeong', SEA_TARGETS, { waveHeightM: [2.6, 'ft'] }));
    await attempt(() => hourly('pt-surfing-songjeong', SEA_TARGETS, { precipProbPct: [130, '%'] }));
    await attempt(() => hourly('pt-surfing-songjeong', ['2026-11-28T01:30:00.000Z'], { waveHeightM: [0.8, 'm'] }));
    await attempt(() => hourly('pt-not-requested', SEA_TARGETS, { waveHeightM: [0.8, 'm'] }));
    await attempt(() => {
      throw new Error('https://example.invalid/?serviceKey=SECRET-KEY-VALUE');
    });
    assert.deepEqual(failures, [
      '파고 값의 단위(ft)를 알 수 없습니다.',
      '강수확률 값이 유효 범위를 벗어났습니다.',
      '대상 시각이 정시가 아니거나 형식이 올바르지 않습니다.',
      '요청하지 않은 장소의 값이 응답에 들어 있습니다.',
      '제공자 호출 중 예상하지 못한 오류가 발생했습니다.',
    ]);
    // An unexpected error's own text (which could carry a key) is stored nowhere.
    assert.equal(JSON.stringify([marineDataStatus(app), app.db.prepare('SELECT * FROM marine_dataset_status').all()]).includes('SECRET'), false);
    assert.equal(assessActivity(app, SONGJEONG).verdict, 'eligible');
  });
});

test('live without a connected provider is 미연결: no data, no verdict, never a success', async () => {
  await withApp(async (app) => {
    await collectMarineData(app);
    setDataMode(app, LIVE);
    const summary = await collectMarineData(app);
    assert.deepEqual(
      { datasets: summary.datasets, failure: summary.failure },
      { datasets: [], failure: '실제 공공데이터 제공자가 연결되어 있지 않습니다 (미연결·미검증).' },
    );
    const status = marineDataStatus(app);
    assert.deepEqual(
      { connected: status.connected, datasets: status.datasets, note: status.note, modeLabel: status.modeLabel },
      { connected: false, datasets: [], note: '실제 공공데이터 제공자가 연결되어 있지 않습니다 (미연결·미검증).', modeLabel: '실시간 공공데이터' },
    );
    // The synthetic rows of the earlier mode are still stored, but they are never served as live data.
    assert.equal(count(app, 'marine_readings'), 10440);
    const assessment = assessActivity(app, SONGJEONG);
    assert.deepEqual({ verdict: assessment.verdict, sources: assessment.sources, origin: assessment.origin }, { verdict: 'unknown', sources: [], origin: 'live' });
    assert.equal(precipitationAt(app, 'st-baseball-sajik', new Date(SAT_10)), null);

    assert.equal(travelEstimate(app, 'busan-haeundae', 'pt-surfing-songjeong').status, 'unavailable');
    await ensureTravelEstimates(app, [{ fromDistrict: 'busan-haeundae', placeId: 'pt-surfing-songjeong' }]);
    assert.deepEqual(travelEstimate(app, 'busan-haeundae', 'pt-surfing-songjeong'), {
      fromDistrict: 'busan-haeundae',
      placeId: 'pt-surfing-songjeong',
      status: 'unavailable',
      minutes: null,
      origin: 'live',
      provider: '미연결',
      fetchedAt: EPOCH,
      failure: '실제 공공데이터 제공자가 연결되어 있지 않습니다 (미연결·미검증).',
    });
    const rows = integrationStatus(app).rows;
    assert.deepEqual(rows.find((row) => row.name === '해양·기상 공공데이터')?.mode, '미연결');
    assert.equal(rows.find((row) => row.name === '이동시간·지도')?.mode, '미연결');
  });
});

test('travel: a failure and "no route" are stored as such and never become 0 minutes; a failure is asked again', async () => {
  await withApp(async (app) => {
    const script: Record<string, () => { status: 'ok'; minutes: number } | { status: 'no_route' }> = {
      'busan-haeundae→pt-surfing-songjeong': () => ({ status: 'ok', minutes: 24.4 }),
      'gyeongnam-namhae→pt-fishing-geoje-boat': () => ({ status: 'no_route' }),
      'ulsan-nam→pt-surfing-jinha': () => {
        throw new ProviderError('길찾기 응답 시간 초과');
      },
      'busan-saha→pt-surfing-dadaepo': () => ({ status: 'ok', minutes: 0 }),
    };
    const provider = liveApp(app, [], (request) => script[`${request.fromDistrict}→${request.place.id}`]!());
    const pairs = [
      { fromDistrict: 'busan-haeundae', placeId: 'pt-surfing-songjeong' },
      { fromDistrict: 'gyeongnam-namhae', placeId: 'pt-fishing-geoje-boat' },
      { fromDistrict: 'ulsan-nam', placeId: 'pt-surfing-jinha' },
      { fromDistrict: 'busan-saha', placeId: 'pt-surfing-dadaepo' },
      { fromDistrict: 'busan-haeundae', placeId: 'pt-surfing-songjeong' }, // a duplicate in one request
    ] as const;
    await ensureTravelEstimates(app, pairs);
    assert.equal(provider.travelCalls.length, 4);

    const estimate = (index: number) => travelEstimate(app, pairs[index]!.fromDistrict, pairs[index]!.placeId);
    assert.deepEqual(estimate(0), {
      fromDistrict: 'busan-haeundae',
      placeId: 'pt-surfing-songjeong',
      status: 'ok',
      minutes: 24,
      origin: 'live',
      provider: '테스트 길찾기',
      fetchedAt: EPOCH,
      failure: null,
    });
    assert.deepEqual({ status: estimate(1).status, minutes: estimate(1).minutes, failure: estimate(1).failure }, { status: 'no_route', minutes: null, failure: null });
    assert.deepEqual(
      { status: estimate(2).status, minutes: estimate(2).minutes, failure: estimate(2).failure },
      { status: 'unavailable', minutes: null, failure: '길찾기 응답 시간 초과' },
    );
    // A provider that answers 0 minutes is not believed.
    assert.deepEqual(
      { status: estimate(3).status, minutes: estimate(3).minutes, failure: estimate(3).failure },
      { status: 'unavailable', minutes: null, failure: '이동시간 값이 올바르지 않습니다.' },
    );
    assert.equal((app.db.prepare('SELECT COUNT(*) AS n FROM travel_estimates WHERE minutes = 0').get() as { n: number }).n, 0);

    // Stored answers are kept; only the failures are asked again.
    script['ulsan-nam→pt-surfing-jinha'] = () => ({ status: 'ok', minutes: 35 });
    script['busan-saha→pt-surfing-dadaepo'] = () => ({ status: 'ok', minutes: 15 });
    app.clock.advance(10 * MINUTE);
    await ensureTravelEstimates(app, pairs);
    assert.deepEqual(provider.travelCalls.slice(4), ['ulsan-nam→pt-surfing-jinha', 'busan-saha→pt-surfing-dadaepo']);
    assert.deepEqual({ status: estimate(2).status, minutes: estimate(2).minutes, fetchedAt: estimate(2).fetchedAt }, { status: 'ok', minutes: 35, fetchedAt: after(10 * MINUTE) });
    assert.equal(estimate(0).fetchedAt, EPOCH);

    // Live estimates are not served in fixed mode, and the synthetic ones not in live mode.
    setDataMode(app, CALM);
    assert.equal(estimate(0).status, 'unavailable');
    await collectMarineData(app);
    assert.deepEqual({ minutes: estimate(0).minutes, provider: estimate(0).provider, origin: estimate(0).origin }, { minutes: 20, provider: '합성 이동시간', origin: 'fixed' });
    setDataMode(app, LIVE);
    assert.deepEqual({ minutes: estimate(0).minutes, provider: estimate(0).provider, origin: estimate(0).origin }, { minutes: 24, provider: '테스트 길찾기', origin: 'live' });

    await assert.rejects(ensureTravelEstimates(app, [{ fromDistrict: 'busan-haeundae', placeId: 'no-such-place' }]), /장소를 찾을 수 없습니다/);
  });
});

// ---------- The batch as background work ----------

test('listeners are called once after every finished batch, also when a dataset failed', async () => {
  await withApp(async (app) => {
    const heard: CollectionSummary[] = [];
    const order: string[] = [];
    const remove = onMarineDataRefreshed(app, (summary) => {
      // The readings and the re-computed assessments are already stored when the listener runs.
      order.push(`rows=${count(app, 'marine_readings')},assessments=${count(app, 'activity_assessments')}`);
      heard.push(summary);
    });
    onMarineDataRefreshed(app, () => {
      throw new Error('a broken listener');
    });
    const later: string[] = [];
    onMarineDataRefreshed(app, async (summary) => {
      later.push(summary.finishedAt);
    });

    const summary = await collectMarineData(app);
    assert.deepEqual(heard, [summary]);
    assert.deepEqual(order, ['rows=10440,assessments=4200']);
    assert.deepEqual(later, [EPOCH], 'a failing listener does not keep the next one from hearing');
    assert.deepEqual(
      { mode: summary.mode, window: summary.window, assessments: summary.assessments, aborted: summary.aborted },
      { mode: CALM, window: { from: '2026-11-27T15:00:00.000Z', to: '2026-12-12T15:00:00.000Z' }, assessments: 4200, aborted: false },
    );

    liveApp(app, [
      {
        id: 'sea',
        label: '테스트 해황',
        read: () => {
          throw new ProviderError('점검 중');
        },
      },
    ]);
    await collectMarineData(app);
    assert.equal(heard.length, 2);
    assert.equal(heard[1]?.datasets[0]?.ok, false);

    remove();
    await collectMarineData(app);
    assert.equal(heard.length, 2);
    assert.equal(later.length, 3);
  });
});

test('the batch runs as a coalesced background job and no HTTP response waits for it', async () => {
  const server = await startTestServer();
  try {
    const { app } = server;
    insertMarinePlaces(app);
    let batches = 0;
    onMarineDataRefreshed(app, () => {
      batches += 1;
    });
    const release = app.jobs.hold();
    scheduleCollection(app);
    scheduleCollection(app);
    scheduleCollection(app);

    const client = server.client();
    const pending = await client.get<{ rows: { name: string; mode: string; detail: string }[]; marine: MarineDataStatus }>('/api/demo/integrations');
    assert.equal(pending.status, 200);
    assert.equal(app.jobs.isPending(COLLECT_JOB), true, 'the response arrived before the batch ran');
    assert.deepEqual(
      { collecting: pending.body.marine.collecting, lastCollectedAt: pending.body.marine.lastCollectedAt, mode: pending.body.marine.mode },
      { collecting: true, lastCollectedAt: null, mode: CALM },
    );
    // Nothing collected yet: the datasets are 미수집, not shown as data.
    assert.deepEqual(
      pending.body.rows.map((row) => [row.name, row.mode]),
      [
        ['로그인', '데모'],
        ['토큰', '데모'],
        ['합성 해황·기상 (잔잔한 주)', '미수집'],
        ['합성 구장 강수확률 (잔잔한 주)', '미수집'],
        ['이동시간·지도', '합성 데이터 (고정 시나리오)'],
        ['생성형 AI', '준비된 문장'],
      ],
    );
    assert.equal(count(app, 'marine_readings'), 0);

    release();
    await app.jobs.idle();
    assert.equal(batches, 1, 'three requests before the job started became one batch');
    const done = await client.get<{ rows: { name: string; mode: string; detail: string }[]; marine: MarineDataStatus }>('/api/demo/integrations');
    assert.deepEqual(
      { collecting: done.body.marine.collecting, lastCollectedAt: done.body.marine.lastCollectedAt, travel: done.body.marine.travel },
      { collecting: false, lastCollectedAt: EPOCH, travel: { provider: '합성 이동시간', origin: 'fixed', stored: 585, failed: 0 } },
    );
    assert.deepEqual(
      done.body.rows.slice(2, 4).map((row) => [row.name, row.mode]),
      [
        ['합성 해황·기상 (잔잔한 주)', '합성 데이터 (고정 시나리오)'],
        ['합성 구장 강수확률 (잔잔한 주)', '합성 데이터 (고정 시나리오)'],
      ],
    );
    assert.equal(done.body.rows[2]!.detail, `합성 데이터 · 마지막 수집 ${formatSeoulDateTime(EPOCH)} · 9360건`);
    assert.equal(JSON.stringify(done.body).includes('Open-Meteo'), false);
  } finally {
    await server.close();
  }
});

test('a batch is due at first start, every 30 minutes of demo time, after a mode switch and after a demo reset', async () => {
  await withApp(async (app) => {
    assert.equal(collectionDue(app), true);
    await collectMarineData(app);
    assert.equal(collectionDue(app), false);
    app.clock.advance(29 * MINUTE);
    assert.equal(collectionDue(app), false);
    app.clock.advance(1 * MINUTE);
    assert.equal(collectionDue(app), true);
    await collectMarineData(app);
    assert.equal(collectionDue(app), false);

    setDataMode(app, STORM);
    assert.equal(collectionDue(app), true);
    await collectMarineData(app);
    assert.equal(collectionDue(app), false);
    // The clock is set back to before the last batch.
    app.clock.advance(-2 * HOUR);
    assert.equal(collectionDue(app), true);

    // A demo reset clears the data and the stored mode: the startup default applies again.
    resetDemo(app);
    assert.deepEqual(dataMode(app), CALM);
    assert.equal(count(app, 'marine_readings') + count(app, 'activity_assessments') + count(app, 'travel_estimates'), 0);
    assert.equal(collectionDue(app), true);
  });
});

test('a demo reset during a batch stops it: nothing from before the reset is written or announced', async () => {
  await withApp(async (app) => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let heard = 0;
    onMarineDataRefreshed(app, () => {
      heard += 1;
    });
    const provider = createFakeProvider({
      datasets: [
        {
          id: 'sea',
          label: '테스트 해황',
          read: async () => {
            await gate;
            return calmSea();
          },
        },
      ],
    });
    app.marine.liveProvider = provider;
    setDataMode(app, LIVE);
    const running = collectMarineData(app);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(provider.readingCalls, ['sea']);
    resetDemo(app);
    open();
    const summary = await running;
    assert.equal(summary.aborted, true);
    assert.equal(heard, 0);
    assert.equal(count(app, 'marine_readings') + count(app, 'marine_dataset_status'), 0);
  });
});

test('DATA_MODE chooses the startup mode; an unknown value is refused, and no weather service is connected', async () => {
  assert.deepEqual(startupDataMode(undefined), CALM);
  assert.deepEqual(startupDataMode('  '), CALM);
  assert.deepEqual(startupDataMode('fixed:storm-week'), STORM);
  assert.deepEqual(startupDataMode('fixed:baseball-past'), { mode: 'fixed', scenario: 'baseball-past' });
  assert.deepEqual(startupDataMode('live'), LIVE);
  for (const invalid of ['sample', 'fixed', 'fixed:', 'fixed:sunny-week', 'LIVE']) {
    assert.throws(() => startupDataMode(invalid), /DATA_MODE 값이 올바르지 않습니다/);
  }
  await withApp(async (app) => {
    configureIntegrations(app, { DATA_MODE: 'fixed:storm-week', WEATHER_MODE: 'live' });
    assert.deepEqual(dataMode(app), STORM);
    assert.equal(app.weather, null, 'the Open-Meteo briefing of earlier records is not connected');
    assert.equal(app.marine.liveProvider, null);
    // A stored mode wins over the startup default until a reset clears it.
    setDataMode(app, CALM);
    assert.deepEqual(dataMode(app), CALM);
    const refused = (error: unknown): boolean =>
      error instanceof HttpError && error.status === 400 && /자료 모드/.test(error.fields?.mode ?? '');
    assert.throws(() => setDataMode(app, { mode: 'fixed', scenario: 'sunny-week' } as unknown as DataMode), refused);
    assert.throws(() => setDataMode(app, 'live' as unknown as DataMode), refused);
    assert.deepEqual(dataMode(app), CALM);
    assert.throws(() => configureIntegrations(app, { DATA_MODE: 'open-meteo' }), /DATA_MODE/);
  });
});

test('the 집결지 map link is built from the place name and coordinates only', () => {
  const url = placeMapUrl({ name: '송정해수욕장', meetingPoint: '송정해수욕장 서핑 구역, 공영주차장 앞', lat: 35.1786, lng: 129.1997 });
  assert.equal(
    url,
    `https://map.kakao.com/link/map/${encodeURIComponent('송정해수욕장 서핑 구역  공영주차장 앞')},35.1786,129.1997`,
  );
  assert.equal(new URL(url).search, '');
  assert.equal(
    placeMapUrl({ name: '사직야구장', meetingPoint: null, lat: 35.194, lng: 129.0615 }),
    `https://map.kakao.com/link/map/${encodeURIComponent('사직야구장')},35.194,129.0615`,
  );
});
