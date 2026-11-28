import { randomBytes } from 'node:crypto';
import type { AttendanceStatus, MeetingAttendance } from '../../shared/attendance.ts';
import type { CategoryId, DistrictId, MeetingStatus } from '../../shared/domain.ts';
import { districtLabel } from '../../shared/domain.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { forbidden, HttpError, notFound, validationError } from '../http/errors.ts';
import { LEGACY_POLICY } from '../policy.ts';
import { release } from './ledger.ts';
import { notify } from './notifications.ts';

export interface MeetingRow { id: string; category: CategoryId; status: MeetingStatus; starts_at: string; ends_at: string; escrow_amount: number; venue_id: string | null; }
export interface AttendanceRow { meeting_id: string; user_id: string; status: AttendanceStatus; location_ok: number; code_ok: number; mock: number; returned: number; verified_at: string | null; }
export function meetingRow(app: AppContext, id: string): MeetingRow {
  const row = app.db.prepare('SELECT * FROM meetings WHERE id = ?').get(id) as unknown as MeetingRow | undefined;
  if (!row || row.status === 'escrow_failed') throw notFound('확정된 모임을 찾을 수 없습니다.');
  return row;
}
export function initializeAttendance(app: AppContext, meetingId: string): void {
  transaction(app.db, () => {
    meetingRow(app, meetingId);
    app.db.prepare('INSERT OR IGNORE INTO meeting_checkin(meeting_id,code) VALUES (?,?)').run(meetingId, randomBytes(12).toString('hex'));
    app.db.prepare('INSERT OR IGNORE INTO attendance(meeting_id,user_id) SELECT meeting_id,user_id FROM meeting_members WHERE meeting_id = ?').run(meetingId);
  });
}
export function attendanceRow(app: AppContext, meetingId: string, userId: string): AttendanceRow {
  const row = app.db.prepare('SELECT * FROM attendance WHERE meeting_id = ? AND user_id = ?').get(meetingId, userId) as unknown as AttendanceRow | undefined;
  if (!row) throw forbidden('본인이 참여한 모임의 출석만 확인할 수 있습니다.');
  return row;
}
export function venueRow(app: AppContext, meeting: MeetingRow) {
  if(!meeting.venue_id)return null;
  const row=app.db.prepare('SELECT rowid AS number,name,district,lat,lng FROM venues WHERE id = ?').get(meeting.venue_id) as {number:number;name:string;district:DistrictId;lat:number;lng:number};
  // Seeded venues are fictional businesses; their addresses must be explicitly fictional too.
  return {name:row.name,district:row.district,lat:row.lat,lng:row.lng,address:`${districtLabel(row.district)} 시연로 ${row.number} (가상 주소)`};
}
export function setDemoLocation(app:AppContext,meetingId:string,userId:string,input:unknown){
  refuseCurrentMeeting(app, meetingId);
  if(!app.demoMode)throw forbidden('데모 모드에서만 사용할 수 있습니다.');
  attendanceRow(app,meetingId,userId);const body=input as {lat?:unknown;lng?:unknown}|undefined;
  const lat=body?.lat,lng=body?.lng;
  if(typeof lat!=='number'||typeof lng!=='number'||!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)throw validationError({location:'올바른 위도와 경도를 입력해 주세요.'});
  app.db.prepare('INSERT INTO demo_locations VALUES (?,?,?,?) ON CONFLICT(meeting_id,user_id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng').run(meetingId,userId,lat,lng);
  return {lat,lng};
}
export function checkinWindow(meeting: MeetingRow): { open: number; close: number } {
  const start = Date.parse(meeting.starts_at);
  return { open: start - LEGACY_POLICY.attendance.beforeMinutes * 60_000, close: start + LEGACY_POLICY.attendance.afterMinutes * 60_000 };
}
export const confirmationEnd = (meeting: MeetingRow) => Date.parse(meeting.ends_at) + LEGACY_POLICY.confirmationHours * 3_600_000;
export function greatCircleMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat-a.lat)*rad/2)**2 + Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((b.lng-a.lng)*rad/2)**2;
  return 6_371_000 * 2 * Math.asin(Math.sqrt(Math.min(1,h)));
}
export function returnEscrow(app: AppContext, meeting: MeetingRow, userId: string, reason = '출석 확인'): void {
  const row = attendanceRow(app, meeting.id, userId);
  if (row.returned) return;
  release(app, { userId, meetingId: meeting.id, amount: meeting.escrow_amount, idempotencyKey: `attendance:${meeting.id}:${userId}:release` });
  app.db.prepare('UPDATE attendance SET returned = 1 WHERE meeting_id = ? AND user_id = ?').run(meeting.id,userId);
  notify(app,userId,{ type:'escrow_returned',title:'예치금 반환',body:`${reason}으로 ${meeting.escrow_amount}토큰을 반환했습니다.`,link:`/meetings/${meeting.id}` });
}
export function verifyAttendance(app: AppContext, meeting: MeetingRow, userId: string): void {
  transaction(app.db, () => {
    app.db.prepare("UPDATE attendance SET status = 'verified', verified_at = COALESCE(verified_at, ?) WHERE meeting_id = ? AND user_id = ?").run(app.clock.now().toISOString(),meeting.id,userId);
    returnEscrow(app,meeting,userId);
  });
}
/** The two-factor and online flows below belong to meetings from before the pivot; a current meeting uses qr-attendance.ts. */
export function refuseCurrentMeeting(app: AppContext, meetingId: string): void {
  const row = app.db.prepare('SELECT policy_version FROM meetings WHERE id = ?').get(meetingId) as { policy_version: number } | undefined;
  if (row && row.policy_version !== 1) throw new HttpError(409, 'current_meeting', '새 정책 모임에는 이전 출석·취소·정정 도구를 사용할 수 없습니다. 모임 화면을 이용해 주세요.');
}
function active(app: AppContext, meetingId: string, userId: string): MeetingRow {
  const meeting = meetingRow(app,meetingId);
  const row = attendanceRow(app,meetingId,userId);
  if (meeting.status !== 'confirmed' || row.status === 'cancelled') throw validationError({ attendance:'진행 중인 모임에서만 출석할 수 있습니다.' });
  return meeting;
}
function record(app: AppContext, meetingId: string, userId: string, factor: string, result: string, source: string, location?: { lat: number; lng: number; distance: number }): void {
  app.db.prepare('INSERT INTO attendance_attempts(meeting_id,user_id,factor,result,source,lat,lng,distance,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(meetingId,userId,factor,result,source,location?.lat ?? null,location?.lng ?? null,location?.distance ?? null,app.clock.now().toISOString());
}
export function offlineCheckin(app: AppContext, meetingId: string, userId: string, input: unknown): MeetingAttendance {
  refuseCurrentMeeting(app,meetingId);
  const meeting = active(app,meetingId,userId);
  const venue = venueRow(app,meeting);
  if (!venue) throw validationError({ attendance:'온라인 모임은 모의 세션에 입장해 주세요.' });
  const body = input as Record<string,unknown> | undefined;
  const factor = body?.factor;
  if (factor !== 'location' && factor !== 'code') throw validationError({ factor:'위치 또는 코드를 선택해 주세요.' });
  const source = body?.source;
  if (factor === 'location' ? source !== 'device' && source !== 'demo' : source !== 'camera' && source !== 'typed') throw validationError({ source:'확인 방식을 선택해 주세요.' });
  if (source === 'demo' && !app.demoMode) throw forbidden('데모 위치는 데모 모드에서만 사용할 수 있습니다.');
  const now = app.clock.now().getTime(); const window = checkinWindow(meeting);
  if (now < window.open || now > window.close) throw validationError({ attendance:'체크인 가능 시간이 아닙니다.' });
  transaction(app.db, () => {
    let passed: boolean;
    if (factor === 'location') {
      const saved=source==='demo'&&body?.lat===undefined?app.db.prepare('SELECT lat,lng FROM demo_locations WHERE meeting_id=? AND user_id=?').get(meetingId,userId) as {lat:number;lng:number}|undefined:undefined;
      const lat = saved?.lat??body?.lat, lng = saved?.lng??body?.lng;
      if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat)>90 || Math.abs(lng)>180) throw validationError({ location:'올바른 위도와 경도를 입력해 주세요.' });
      const distance = greatCircleMeters({lat,lng},venue);
      passed = distance <= LEGACY_POLICY.attendance.radiusMeters;
      record(app,meetingId,userId,factor,passed?'passed':'outside_radius',String(source),{lat,lng,distance});
    } else {
      const expected = app.db.prepare('SELECT code FROM meeting_checkin WHERE meeting_id = ?').get(meetingId) as {code:string};
      passed = typeof body?.code === 'string' && body.code.trim() === expected.code;
      record(app,meetingId,userId,factor,passed?'passed':'wrong_code',String(source));
    }
    if (passed) app.db.prepare(`UPDATE attendance SET ${factor === 'location'?'location_ok':'code_ok'} = 1, mock = MAX(mock, ?) WHERE meeting_id = ? AND user_id = ?`).run(source === 'demo' || source === 'typed'?1:0,meetingId,userId);
    const row = attendanceRow(app,meetingId,userId);
    if (row.location_ok && row.code_ok && row.status === 'pending') verifyAttendance(app,meeting,userId);
  });
  return getAttendance(app,meetingId,userId);
}
export function onlineDuration(app: AppContext, meeting: MeetingRow, userId: string): number {
  const rows = app.db.prepare('SELECT joined_at,left_at FROM online_intervals WHERE meeting_id = ? AND user_id = ?').all(meeting.id,userId) as { joined_at:string;left_at:string|null }[];
  // Merge clipped intervals as well: the demo clock can be moved backwards by the presenter.
  const intervals = rows.map(r => [Math.max(Date.parse(meeting.starts_at),Date.parse(r.joined_at)),Math.min(Date.parse(meeting.ends_at),r.left_at?Date.parse(r.left_at):app.clock.now().getTime())] as const).filter(([s,e]) => e>s).sort((a,b)=>a[0]-b[0]);
  let end=-Infinity,total=0;
  for(const [s,e] of intervals) { total += Math.max(0,e-Math.max(s,end)); end=Math.max(end,e); }
  return total;
}
export function updateOnline(app: AppContext, meeting: MeetingRow, userId: string): void {
  const row = attendanceRow(app,meeting.id,userId);
  if (row.status === 'pending' && onlineDuration(app,meeting,userId) >= (Date.parse(meeting.ends_at)-Date.parse(meeting.starts_at))*LEGACY_POLICY.attendance.onlineFraction) verifyAttendance(app,meeting,userId);
}
export function onlinePresence(app: AppContext, meetingId: string, userId: string, input: unknown): MeetingAttendance {
  refuseCurrentMeeting(app,meetingId);
  const meeting = meetingRow(app,meetingId);
  attendanceRow(app,meetingId,userId);
  if (meeting.category !== 'online-study') throw validationError({ session:'온라인 모임에서만 입장할 수 있습니다.' });
  const action = (input as {action?:unknown} | undefined)?.action;
  if(action !== 'join' && action !== 'leave') throw validationError({action:'입장 또는 퇴장을 선택해 주세요.'});
  if(action==='join') {active(app,meetingId,userId);if(app.clock.now().getTime()>=Date.parse(meeting.ends_at))throw validationError({session:'세션이 종료되었습니다.'});}
  transaction(app.db,()=>{
    const now=app.clock.now().toISOString();
    if(action==='join') app.db.prepare('INSERT OR IGNORE INTO online_intervals(meeting_id,user_id,joined_at) VALUES (?,?,?)').run(meetingId,userId,now);
    else app.db.prepare('UPDATE online_intervals SET left_at = ? WHERE meeting_id = ? AND user_id = ? AND left_at IS NULL').run(now,meetingId,userId);
    app.db.prepare('UPDATE attendance SET mock = 1 WHERE meeting_id = ? AND user_id = ?').run(meetingId,userId);
    record(app,meetingId,userId,'session',action,'mock_session');
    updateOnline(app,meeting,userId);
  });
  return getAttendance(app,meetingId,userId);
}
export function closeAttendance(app: AppContext): void {
  transaction(app.db,()=>{
    const meetings = app.db.prepare("SELECT * FROM meetings WHERE status = 'confirmed' AND policy_version = 1").all() as unknown as MeetingRow[];
    for(const meeting of meetings) {
      const online=meeting.category==='online-study';
      if(online) {
        const members=app.db.prepare("SELECT user_id FROM attendance WHERE meeting_id = ? AND status = 'pending'").all(meeting.id) as {user_id:string}[];
        for(const member of members) updateOnline(app,meeting,member.user_id);
      }
      if(online?app.clock.now().getTime()>=Date.parse(meeting.ends_at):app.clock.now().getTime()>checkinWindow(meeting).close) app.db.prepare("UPDATE attendance SET status = 'unverified' WHERE meeting_id = ? AND status = 'pending'").run(meeting.id);
    }
  });
}
export function getAttendance(app: AppContext, meetingId: string, userId: string): MeetingAttendance {
  const meeting=meetingRow(app,meetingId);
  attendanceRow(app,meetingId,userId);
  closeAttendance(app);
  const own=attendanceRow(app,meetingId,userId), window=checkinWindow(meeting);
  const members=app.db.prepare('SELECT a.user_id AS userId,u.nickname,a.status FROM attendance a JOIN users u ON u.id=a.user_id WHERE a.meeting_id=? ORDER BY a.rowid').all(meetingId) as unknown as MeetingAttendance['members'];
  const attempts=app.db.prepare('SELECT factor,result,source,lat,lng,distance,created_at AS createdAt FROM attendance_attempts WHERE meeting_id=? AND user_id=? ORDER BY id').all(meetingId,userId) as unknown as MeetingAttendance['own']['attempts'];
  const weather=app.db.prepare('SELECT briefing FROM meeting_weather WHERE meeting_id=?').get(meetingId) as {briefing:string}|undefined;
  return {weather:weather?JSON.parse(weather.briefing) as MeetingAttendance['weather']:null,id:meeting.id,category:meeting.category,status:meeting.status,startsAt:meeting.starts_at,endsAt:meeting.ends_at,now:app.clock.now().toISOString(),venue:venueRow(app,meeting),opensAt:new Date(window.open).toISOString(),closesAt:new Date(window.close).toISOString(),confirmationEndsAt:new Date(confirmationEnd(meeting)).toISOString(),members,
    own:{status:own.status,locationOk:!!own.location_ok,codeOk:!!own.code_ok,mock:!!own.mock,returned:!!own.returned,joined:!!app.db.prepare('SELECT 1 FROM online_intervals WHERE meeting_id=? AND user_id=? AND left_at IS NULL').get(meetingId,userId),minutes:onlineDuration(app,meeting,userId)/60_000,requiredMinutes:(Date.parse(meeting.ends_at)-Date.parse(meeting.starts_at))/60_000*LEGACY_POLICY.attendance.onlineFraction,attempts,demoLocation:app.demoMode?(app.db.prepare('SELECT lat,lng FROM demo_locations WHERE meeting_id=? AND user_id=?').get(meetingId,userId) as {lat:number;lng:number}|undefined)??null:null}};
}
export function demoAttendance(app: AppContext,meetingId:string) {
  refuseCurrentMeeting(app, meetingId);
  if(!app.demoMode) throw forbidden('데모 모드에서만 사용할 수 있습니다.');
  const meeting=meetingRow(app,meetingId);
  const code=app.db.prepare('SELECT code FROM meeting_checkin WHERE meeting_id=?').get(meetingId) as {code:string};
  const users=app.db.prepare('SELECT user_id FROM attendance WHERE meeting_id=?').all(meetingId) as {user_id:string}[];
  return { code:code.code, venue:venueRow(app,meeting), members:users.map(u=>({userId:u.user_id,...getAttendance(app,meetingId,u.user_id)})) };
}
