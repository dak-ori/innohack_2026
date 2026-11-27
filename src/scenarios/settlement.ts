import { check,type Scenario } from './harness.ts';
import { attendanceFixture,verifyFixtureMember } from './attendance.ts';
import { balancesOf,factLedger } from './match-fixtures.ts';
import { attendanceRow,checkinWindow,confirmationEnd,demoAttendance,meetingRow,offlineCheckin } from '../server/services/attendance.ts';
import { cancelMeeting,confirmObjection,correctRuling,fileObjection,processMeetingClock,ruleObjection,settleMeeting,settlementView } from '../server/services/settlement.ts';
import { effectiveManner } from '../server/services/reputation.ts';
import { hold } from '../server/services/ledger.ts';
import { snapshotData } from '../server/db.ts';

const ids=['no-show','all-no-show','verification-reversal','meeting-cancelled','objection-approved','uneven-split','correction-after-spend'] as const;
export const settlementScenarios:Scenario[]=ids.map(id=>({id,title:`출석 정산 · ${id}`,async run(run){
 const {app,fact}=run;const allAbsent=id==='all-no-show';const count=id==='uneven-split'?5:4;
 const {users,id:meetingId}=await attendanceFixture(app,'futsal',['A','B','C','D','E'].slice(0,count));const meeting=meetingRow(app,meetingId),last=users.at(-1)!;
 const balances=()=>balancesOf(app,users).map(b=>b.available).join(',');const attendance=()=>users.map(u=>attendanceRow(app,meetingId,u.id).status).join(',');const manner=()=>users.map(u=>effectiveManner(app,u.id).toFixed(1)).join(',');
 if(id==='meeting-cancelled'){
  cancelMeeting(app,meetingId,{reason:'기상 악화'});fact('meeting_status',meetingRow(app,meetingId).status);fact('balances',balances());fact('escrow',balancesOf(app,users).map(b=>b.escrow).join(','));fact('penalties',app.db.prepare('SELECT COUNT(*) AS n FROM penalties').get()!.n as number);fact('manner',manner());check(balances()==='20,20,20,20','cancellation balance');factLedger(run);return;
 }
 app.clock.set(new Date(meeting.starts_at));if(!allAbsent)for(const user of users.slice(0,-1))verifyFixtureMember(app,meetingId,user.id);
 if(id==='verification-reversal'){
  const data=demoAttendance(app,meetingId);check(data.venue!==null,'venue missing');offlineCheckin(app,meetingId,last.id,{factor:'location',source:'demo',lat:data.venue.lat,lng:data.venue.lng});
 }
 app.clock.set(new Date(checkinWindow(meeting).close+1));processMeetingClock(app);
 if(id==='no-show'){fact('before_window_end',attendanceRow(app,meetingId,last.id).status);check(attendanceRow(app,meetingId,last.id).status==='unverified','premature no-show');}
 if(id==='objection-approved'){
  fileObjection(app,meetingId,last.id,{body:'함께 참석했지만 코드 확인에 실패했습니다.'});confirmObjection(app,meetingId,users[0]!.id,last.id);fact('after_confirmation_only',attendanceRow(app,meetingId,last.id).status);check(attendanceRow(app,meetingId,last.id).status==='objection_pending','witness changed status');ruleObjection(app,meetingId,last.id,{decision:'approve',note:'증빙 확인'});
  fact('attendance',attendance());fact('balances',balances());fact('penalties',app.db.prepare('SELECT COUNT(*) AS n FROM penalties').get()!.n as number);check(balances()==='20,20,20,20','approval balance');factLedger(run);return;
 }
 app.clock.set(new Date(confirmationEnd(meeting)+1));processMeetingClock(app);
 if(id==='verification-reversal'){
  fact('after_settlement',balances());check(balances()==='22,22,22,14','settlement balance');correctRuling(app,meetingId,last.id,{note:'현장 증빙 추가 확인'});fact('after_correction',balances());check(balances()==='20,20,20,20','correction balance');fact('unallocated',settlementView(app,meetingId,last.id).unallocated);fact('manner',manner());fact('penalty_status',app.db.prepare('SELECT status FROM penalties WHERE user_id=?').get(last.id)!.status as string);fact('attendance',attendance());const before=JSON.stringify(snapshotData(app.db));correctRuling(app,meetingId,last.id,{note:'재요청'});check(before===JSON.stringify(snapshotData(app.db)),'duplicate correction changed state');fact('recorrect','noop');
 }else if(id==='correction-after-spend'){
  hold(app,{userId:users[0]!.id,amount:21,idempotencyKey:'spent-reward-hold'});correctRuling(app,meetingId,last.id,{note:'참석 증빙 확인, 보상금 잔액 부족'});
  const correction=app.db.prepare('SELECT * FROM ruling_corrections WHERE meeting_id=? AND user_id=?').get(meetingId,last.id)!;
  fact('penalty_status',app.db.prepare('SELECT status FROM penalties WHERE user_id=?').get(last.id)!.status as string);fact('tokens_restored',correction.tokens_restored===1);fact('unreturned',correction.unreturned as number);fact('manual_handling',correction.unreturned===6?'required':'none');fact('negative_balances',app.db.prepare('SELECT COUNT(*) AS n FROM ledger_accounts WHERE balance<0').get()!.n as number);check(correction.tokens_restored===0&&correction.unreturned===6,'missing manual state');
 }else{
  if(id!=='uneven-split')fact('attendance',attendance());fact('balances',balances());fact('unallocated',settlementView(app,meetingId,last.id).unallocated);if(id!=='uneven-split')fact('manner',manner());fact('meeting_status',meetingRow(app,meetingId).status);
  const expected=allAbsent?'20,20,20,20':id==='uneven-split'?'21,21,21,21,14':'22,22,22,14';check(balances()===expected,'wrong settlement balance');check(settlementView(app,meetingId,last.id).unallocated===(id==='uneven-split'?2:0),'wrong remainder');
  if(id==='no-show'){check(settleMeeting(app,meetingId)===false,'resettlement');fact('resettle','noop');}
 }
 factLedger(run);
}}));
