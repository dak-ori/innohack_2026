import type { AppContext } from '../server/context.ts';
import { DEMO_GAME_IDS } from '../server/baseball-games.ts';
import { answerProposal, listProposalCards } from '../server/services/consent.ts';
import { registerRequest } from '../server/services/match-requests.ts';
import { collectMarineData } from '../server/services/marine-data.ts';
import { checkinCode, codeCheckin } from '../server/services/qr-attendance.ts';
import { processMeetingClock } from '../server/services/meeting-clock.ts';
import { getBalances } from '../server/services/ledger.ts';
import { noShowSettlementView } from '../server/services/noshow-settlement.ts';
import { recheckWeather, switchDataScenario } from '../server/services/weather-watch.ts';
import { declareRainout } from '../server/services/baseball.ts';
import { check, factLedger, type Scenario } from './harness.ts';

async function confirm(app: AppContext, baseball = false) {
  const ids = baseball ? ['u04', 'u08', 'u03'] : ['u01', 'u06', 'u07'];
  await collectMarineData(app);
  for (const id of ids) registerRequest(app, id, { confirmed: true, source: 'form', conditions: baseball
    ? { kind: 'fixed', category: 'baseball', gameId: DEMO_GAME_IDS.rainout, zone: 'infield', sizeMin: 3, sizeMax: 3 }
    : { kind: 'conditional', category: 'surfing', period: { from: '2026-11-28', to: '2026-11-28' },
      timeBand: { start: '10:00', end: '12:00' }, skill: 2, sizeMin: 3, sizeMax: 3,
      departure: 'busan-haeundae', maxTravelMinutes: 90, preferredPlaceId: 'pt-surfing-songjeong' } });
  await app.jobs.idle();
  const proposal = listProposalCards(app, ids[0]!).proposals[0]?.proposal;
  check(Boolean(proposal), 'a proposal must be created');
  let meetingId: string | null = null;
  for (const id of ids) meetingId = answerProposal(app, id, proposal!.id, { answer: 'accept' }).proposal.proposal.meetingId;
  check(meetingId !== null, 'unanimous consent must confirm');
  await app.jobs.idle();
  check(ids.every((id) => getBalances(app, id).available === 90 && getBalances(app, id).escrow === 10), 'confirmation balances 90/10');
  return { ids, meetingId, startsAt: proposal!.startsAt };
}

export const marineNoShow: Scenario = { id: 'marine-noshow', title: '송정 3명 동의·채팅·2명 출석·1명 노쇼', async run(s) {
  const { app, fact } = s; const m = await confirm(app);
  app.clock.set(new Date(m.startsAt));
  const code = checkinCode(app, m.meetingId).code;
  for (const id of m.ids.slice(0, 2)) codeCheckin(app, m.meetingId, id, { code });
  app.clock.advance(15 * 60_000 + 1);
  processMeetingClock(app); processMeetingClock(app);
  const balances = m.ids.map((id) => getBalances(app, id));
  fact('balances', balances.map((b) => b.available).join('/'));
  check(balances.map((b) => b.available).join('/') === '102/102/90', 'expected 102/102/90');
  check(balances.every((b) => b.escrow === 0), 'escrow must be zero');
  const unallocated = noShowSettlementView(app, m.meetingId, m.ids[0]!).unallocated;
  fact('unallocated', unallocated); check(unallocated === 6, 'expected unallocated 6'); factLedger(s);
} };
export const marineWeather: Scenario = { id: 'marine-weather', title: '악천후 전원 반환', async run(s) {
  const m = await confirm(s.app); await switchDataScenario(s.app, { scenario: 'storm-week' });
  recheckWeather(s.app, 'u01'); recheckWeather(s.app, 'u01');
  check(m.ids.every((id) => { const b = getBalances(s.app, id); return b.available === 100 && b.escrow === 0; }), 'expected weather 100/0');
  s.fact('balances', '100/100/100'); factLedger(s);
} };
export const marineBaseball: Scenario = { id: 'marine-baseball', title: '야구 직관 동의·우천취소', async run(s) {
  const m = await confirm(s.app, true);
  declareRainout(s.app, 'u01', DEMO_GAME_IDS.rainout, { source: 'synthetic demo' });
  declareRainout(s.app, 'u01', DEMO_GAME_IDS.rainout, { source: 'synthetic demo' });
  check(m.ids.every((id) => { const b = getBalances(s.app, id); return b.available === 100 && b.escrow === 0; }), 'expected baseball 100/0');
  s.fact('balances', '100/100/100'); factLedger(s);
} };

