import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIsolatedContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { offlineCheckin, getAttendance, demoAttendance, onlinePresence, closeAttendance, meetingRow, checkinWindow, greatCircleMeters,setDemoLocation } from '../src/server/services/attendance.ts';
import { getBalances, verifyLedger } from '../src/server/services/ledger.ts';
import { setClock } from '../src/server/services/demo.ts';
import { formGroup } from './chat-helpers.ts';
import { startTestServer } from './helpers.ts';

test('offline window, both factor orders, wrong values, source labels and exactly-once escrow return',async()=>{
 const app=createIsolatedContext();try{
  const {users,meetingId:id}=await formGroup(app,'futsal',['A','B','C','D']); const a=users[0]!,b=users[1]!;
  const demo=demoAttendance(app,id);assert.ok(demo.venue);
  const location={factor:'location',source:'device',lat:demo.venue.lat,lng:demo.venue.lng}; const code={factor:'code',source:'camera',code:demo.code};
  const before=snapshotData(app.db);
  assert.throws(()=>offlineCheckin(app,id,a.id,location),/validation|입력/i);assert.deepEqual(snapshotData(app.db),before);
  setClock(app,{at:new Date(checkinWindow(meetingRow(app,id)).open).toISOString()});
  assert.equal(offlineCheckin(app,id,a.id,location).own.status,'pending');
  assert.equal(offlineCheckin(app,id,a.id,{...code,code:'WRONG'}).own.codeOk,false);
  assert.equal(offlineCheckin(app,id,a.id,code).own.status,'verified');assert.equal(getAttendance(app,id,a.id).own.mock,false);
  offlineCheckin(app,id,a.id,code);offlineCheckin(app,id,a.id,location);
  assert.deepEqual(getBalances(app,a.id),{available:20,escrow:0});
  assert.equal(offlineCheckin(app,id,b.id,{...code,source:'typed'}).own.status,'pending');
  const outside=offlineCheckin(app,id,b.id,{...location,source:'demo',lat:demo.venue.lat+.009});assert.equal(outside.own.locationOk,false);assert.ok(outside.own.attempts.at(-1)!.distance!>900);
  assert.equal(offlineCheckin(app,id,b.id,{...location,source:'demo'}).own.mock,true);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE meeting_id=? AND user_id=? AND type='release'").get(id,a.id)!.n,1);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND type='escrow_returned'").get(a.id)!.n,1);
  setClock(app,{at:new Date(checkinWindow(meetingRow(app,id)).close+1).toISOString()});
  assert.equal(getAttendance(app,id,users[2]!.id).own.status,'unverified');assert.deepEqual(getBalances(app,users[2]!.id),{available:14,escrow:6});
  assert.equal(verifyLedger(app).ok,true);
 }finally{app.db.close();}
});

test('online counts union of joined scheduled intervals, not page views; threshold and closing release once',async()=>{
 const app=createIsolatedContext();try{
  const {users,meetingId:id}=await formGroup(app,'online-study',['A','B','C','D']); const a=users[0]!,b=users[1]!;const meeting=meetingRow(app,id);const start=Date.parse(meeting.starts_at),duration=Date.parse(meeting.ends_at)-start;
  app.clock.set(new Date(start-60_000));onlinePresence(app,id,a.id,{action:'join'});onlinePresence(app,id,a.id,{action:'join'});
  app.clock.set(new Date(start+duration*.25));onlinePresence(app,id,a.id,{action:'leave'});
  app.clock.set(new Date(start+duration*.4));assert.equal(getAttendance(app,id,a.id).own.status,'pending');assert.equal(getAttendance(app,id,b.id).own.minutes,0);
  onlinePresence(app,id,a.id,{action:'join'});app.clock.set(new Date(start+duration*.65));closeAttendance(app);
  assert.equal(getAttendance(app,id,a.id).own.status,'verified');assert.deepEqual(getBalances(app,a.id),{available:20,escrow:0});
  app.clock.set(new Date(start+duration+1));closeAttendance(app);closeAttendance(app);assert.equal(getAttendance(app,id,b.id).own.status,'unverified');assert.equal(verifyLedger(app).ok,true);
 }finally{app.db.close();}
});

test('attendance HTTP ownership, coordinate privacy, random code secrecy and demo guard',async()=>{
 const server=await startTestServer();try{
  const {users,meetingId:id}=await formGroup(server.app,'futsal',['A','B','C','D']); const a=users[0]!,b=users[1]!;
  const client=server.client();await client.switchUser(a.id);
  const anon=server.client();assert.equal((await anon.get(`/api/meetings/${id}/attendance`)).status,401);
  assert.equal((await client.post(`/api/meetings/${id}/users/${b.id}/checkin`,{factor:'code',source:'typed',code:'x'})).status,403);
  const data=demoAttendance(server.app,id);assert.ok(data.venue);setClock(server.app,{at:meetingRow(server.app,id).starts_at});
  offlineCheckin(server.app,id,b.id,{factor:'location',source:'device',lat:data.venue.lat,lng:data.venue.lng});
  const result=await client.get(`/api/meetings/${id}/attendance`);assert.equal(result.status,200);
  const json=JSON.stringify(result.body);assert.ok(!json.includes(data.code));
  const view=getAttendance(server.app,id,a.id);assert.deepEqual(Object.keys(view.members[1]!).sort(),['nickname','status','userId']);assert.deepEqual(view.own.attempts,[]);
  server.app.demoMode=false;assert.equal((await anon.get(`/api/demo/meetings/${id}/attendance`)).status,403);
  assert.throws(()=>offlineCheckin(server.app,id,a.id,{factor:'location',source:'demo',lat:0,lng:0}));
 }finally{await server.close();}
});

test('great circle distance respects 200m boundary',()=>{const origin={lat:0,lng:0};assert.ok(greatCircleMeters(origin,{lat:199/6371000*180/Math.PI,lng:0})<200);assert.ok(greatCircleMeters(origin,{lat:201/6371000*180/Math.PI,lng:0})>200);});

test('stored operator demo location is private, is used only by an explicit check and stays labeled mock',async()=>{
 const app=createIsolatedContext();try{const {users,meetingId:id}=await formGroup(app,'futsal',['A','B','C','D']);const venue=demoAttendance(app,id).venue!;
 setDemoLocation(app,id,users[0]!.id,{lat:venue.lat,lng:venue.lng});assert.equal(getAttendance(app,id,users[0]!.id).own.locationOk,false);assert.equal(getAttendance(app,id,users[1]!.id).own.demoLocation,null);
 app.clock.set(new Date(meetingRow(app,id).starts_at));const result=offlineCheckin(app,id,users[0]!.id,{factor:'location',source:'demo'});assert.equal(result.own.locationOk,true);assert.equal(result.own.mock,true);assert.match(result.venue!.address,/가상 주소/);
 }finally{app.db.close();}
});
test('online leave at scheduled end records departure and clips time',async()=>{
 const app=createIsolatedContext();try{const {users,meetingId:id}=await formGroup(app,'online-study',['A','B','C','D']);const meeting=meetingRow(app,id);app.clock.set(new Date(meeting.starts_at));onlinePresence(app,id,users[0]!.id,{action:'join'});app.clock.set(new Date(meeting.ends_at));const result=onlinePresence(app,id,users[0]!.id,{action:'leave'});assert.equal(result.own.joined,false);assert.equal(result.own.status,'verified');assert.equal(result.own.minutes,90);assert.equal(getAttendance(app,id,users[1]!.id).own.status,'unverified');
 }finally{app.db.close();}
});
