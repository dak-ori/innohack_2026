import type { AppContext } from '../server/context.ts';
import type { CategoryId } from '../shared/domain.ts';
import { check, type Scenario } from './harness.ts';
import { balancesOf,dayKey,factLedger,fixtureUser,form,requestOf } from './match-fixtures.ts';
import { registerRequest } from '../server/services/match-requests.ts';
import { demoAttendance,getAttendance,meetingRow,offlineCheckin,onlinePresence,closeAttendance } from '../server/services/attendance.ts';

export async function attendanceFixture(app:AppContext,category:CategoryId='futsal',labels=['A','B','C','D'],settle=true){
 const users=labels.map(label=>fixtureUser(app,label,{tokens:20}));const windows=[{date:dayKey(app,3),start:'19:00',end:'22:00'}];
 for(const u of users)registerRequest(app,u.id,form(app,u,category,{windows,sizeMin:users.length,sizeMax:users.length}));
 if(settle)await app.jobs.idle();else for(let n=0;!requestOf(app,users[0]!,category).meeting;n++){check(n<1000,'matching blocked');await new Promise(r=>setImmediate(r));}
 const meeting=requestOf(app,users[0]!,category).meeting;check(meeting !== null,'group missing');
 return {users,id:meeting.id};
}
export function verifyFixtureMember(app:AppContext,id:string,userId:string){
 const demo=demoAttendance(app,id);check(demo.venue !== null,'offline venue missing');
 offlineCheckin(app,id,userId,{factor:'location',source:'demo',lat:demo.venue.lat,lng:demo.venue.lng});
 offlineCheckin(app,id,userId,{factor:'code',source:'typed',code:demo.code});
}
export const offlineNormal:Scenario={id:'offline-normal',title:'위치와 현장 코드 출석, 예치금 반환',async run(run){
 const {app,fact}=run;const {users,id}=await attendanceFixture(app);const demo=demoAttendance(app,id);check(demo.venue !== null,'venue missing');
 const location={factor:'location',source:'demo',lat:demo.venue.lat,lng:demo.venue.lng};let rejected=false;
 try{offlineCheckin(app,id,users[0]!.id,location);}catch{rejected=true;}check(rejected,'early checkin accepted');fact('early_checkin','rejected_outside_window');
 app.clock.set(new Date(meetingRow(app,id).starts_at));const pending=offlineCheckin(app,id,users[0]!.id,location).own.status;check(pending==='pending','one factor verified');fact('location_only_status',pending);
 for(const u of users)verifyFixtureMember(app,id,u.id);
 const statuses=users.map(u=>getAttendance(app,id,u.id).own.status);check(statuses.every(s=>s==='verified'),'attendance failed');fact('attendance',statuses.join(','));
 const balances=balancesOf(app,users);check(balances.every(b=>b.available===20&&b.escrow===0),'wrong balance');fact('balances',balances.map(b=>b.available).join(','));fact('escrow',balances.map(b=>b.escrow).join(','));
 const entries=app.db.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE meeting_id=? AND type='release'").get(id)!.n;check(entries===4,'duplicate returns');fact('return_entries',entries);factLedger(run);
}};
export const onlineNormal:Scenario={id:'online-normal',title:'모의 세션 참여시간 출석',async run(run){
 const {app,fact}=run;const {users,id}=await attendanceFixture(app,'online-study');const meeting=meetingRow(app,id);const start=Date.parse(meeting.starts_at),duration=Date.parse(meeting.ends_at)-start;
 app.clock.set(new Date(start));for(const u of users)onlinePresence(app,id,u.id,{action:'join'});
 app.clock.set(new Date(start+duration*.4));closeAttendance(app);const pending=getAttendance(app,id,users[0]!.id).own.status;check(pending==='pending','early verify');fact('below_threshold_status',pending);
 app.clock.set(new Date(start+duration*.6));closeAttendance(app);
 const statuses=users.map(u=>getAttendance(app,id,u.id).own.status);check(statuses.every(s=>s==='verified'),'attendance failed');fact('attendance',statuses.join(','));
 const balances=balancesOf(app,users);check(balances.every(b=>b.available===20&&b.escrow===0),'wrong balance');fact('balances',balances.map(b=>b.available).join(','));fact('escrow',balances.map(b=>b.escrow).join(','));factLedger(run);
}};
