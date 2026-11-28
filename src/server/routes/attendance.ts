import { QRCodeWriter, BarcodeFormat } from '@zxing/library';
import { demoRoute, ensureSelf, userRoute } from '../http/router.ts';
import { getAttendance, offlineCheckin, onlinePresence, demoAttendance, meetingRow, checkinWindow, confirmationEnd, setDemoLocation } from '../services/attendance.ts';
import { setClock } from '../services/demo.ts';
import { validationError } from '../http/errors.ts';

export const attendanceRoutes = [
  userRoute('GET','/api/meetings/:id/attendance',c=>getAttendance(c.app,c.params.id??'',c.session.userId)),
  userRoute('POST','/api/meetings/:id/users/:userId/checkin',c=>{ ensureSelf(c,c.params.userId??''); return offlineCheckin(c.app,c.params.id??'',c.session.userId,c.body); }),
  userRoute('POST','/api/meetings/:id/users/:userId/presence',c=>{ ensureSelf(c,c.params.userId??''); return onlinePresence(c.app,c.params.id??'',c.session.userId,c.body); }),
  demoRoute('GET','/api/demo/meetings',c=>({ meetings:c.app.db.prepare("SELECT id,category,status,kind,starts_at AS startsAt FROM meetings WHERE status <> 'escrow_failed' ORDER BY created_at DESC").all() })),
  demoRoute('POST','/api/demo/meetings/:id/location',c=>{
    const userId=(c.body as {userId?:unknown}|undefined)?.userId;
    if(typeof userId!=='string')throw validationError({userId:'멤버를 선택해 주세요.'});
    return setDemoLocation(c.app,c.params.id??'',userId,c.body);
  }),
  demoRoute('GET','/api/demo/meetings/:id/attendance',c=>{
    const data=demoAttendance(c.app,c.params.id??'');
    const matrix=new QRCodeWriter().encode(data.code,BarcodeFormat.QR_CODE,240,240,new Map());
    let path='';
    for(let y=0;y<matrix.getHeight();y++) for(let x=0;x<matrix.getWidth();x++) if(matrix.get(x,y)) path+=`M${x},${y}h1v1h-1z`;
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><rect width="240" height="240" fill="white"/><path d="${path}" fill="black"/></svg>`;
    return {...data,qr:`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`};
  }),
  demoRoute('POST','/api/demo/meetings/:id/verify',c=>{
    const id=c.params.id??'', body=c.body as {userId?:unknown}|undefined;
    if(typeof body?.userId!=='string') throw validationError({userId:'멤버를 선택해 주세요.'});
    const data=demoAttendance(c.app,id);
    if(!data.venue) throw validationError({attendance:'온라인 모임은 세션 입장과 시간 경과를 사용해 주세요.'});
    offlineCheckin(c.app,id,body.userId,{factor:'location',source:'demo',lat:data.venue.lat,lng:data.venue.lng});
    return offlineCheckin(c.app,id,body.userId,{factor:'code',source:'typed',code:data.code});
  }),
  demoRoute('POST','/api/demo/meetings/:id/clock',c=>{
    const meeting=meetingRow(c.app,c.params.id??''); const target=(c.body as {target?:unknown}|undefined)?.target;
    const window=checkinWindow(meeting);
    const time=target==='open'?window.open:target==='start'?Date.parse(meeting.starts_at):target==='close'?window.close+1:target==='end'?Date.parse(meeting.ends_at)+1:target==='confirmation'?confirmationEnd(meeting)+1:null;
    if(time===null) throw validationError({target:'시간 바로가기를 선택해 주세요.'});
    return setClock(c.app,{at:new Date(time).toISOString()});
  }),
];
