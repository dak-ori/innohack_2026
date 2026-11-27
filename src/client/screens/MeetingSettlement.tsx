import { useCallback,useEffect,useState } from 'react';
import type { MeetingAttendance } from '../../shared/attendance.ts';
import type { SettlementView } from '../../shared/settlement.ts';
import { ledgerEntryTypeLabel } from '../../shared/domain.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { api,errorMessage } from '../api.ts';
import { Button,Card,Field,Notice } from '../components/ui.tsx';

export function MeetingSettlement({meeting,userId,onChange}:{meeting:MeetingAttendance;userId:string;onChange:()=>Promise<void>}){
 const [data,setData]=useState<SettlementView|null>(null),[error,setError]=useState(''),[body,setBody]=useState(''),[busy,setBusy]=useState(false);
 const load=useCallback(async()=>{try{setData(await api<SettlementView>('GET',`/api/meetings/${meeting.id}/settlement`));setError('');}catch(e){setError(errorMessage(e));}},[meeting.id]);
 useEffect(()=>{void load();},[load,meeting.now]);
 async function action(path:string,payload:unknown={}){setBusy(true);try{await api('POST',`/api/meetings/${meeting.id}/${path}`,payload);await load();await onChange();setBody('');}catch(e){setError(errorMessage(e));}finally{setBusy(false);}}
 const minutes=data?Math.max(0,Math.ceil((Date.parse(data.confirmationEndsAt)-Date.parse(meeting.now))/60000)):0;
 return <Card title="출석 확인 · 이의 신청 · 정산">
  {error&&<Notice tone="error"><p>{error}</p><Button onClick={()=>void load()}>다시 시도</Button></Notice>}
  {!data?<p>불러오는 중…</p>:<>
   <p>출석 확인 기간: {formatSeoulDateTime(data.confirmationEndsAt)}까지 · {minutes}분 남음</p>
   {meeting.own.status==='unverified'&&minutes>0&&<form onSubmit={e=>{e.preventDefault();void action('objection',{body});}}><Field label="이의 사유 (500자 이내)" htmlFor="objection-body"><textarea id="objection-body" value={body} maxLength={500} onChange={e=>setBody(e.target.value)} required/></Field><Button disabled={busy||!body.trim()} type="submit">이의 신청</Button></form>}
   {data.objections.map(o=><div className="stack" key={o.userId}><p><strong>{o.nickname}</strong> · {o.ruling==='approve'?'승인':o.ruling==='reject'?'거절':'판정 대기'}</p><p>{o.body}</p><p>함께 있었어요: {o.confirmations.map(c=>c.nickname).join(', ')||'아직 없음'} (판정 참고 자료)</p>{o.note&&<p>판정 사유: {o.note}</p>}{o.ruling===null&&o.userId!==userId&&meeting.own.status==='verified'&&<Button variant="secondary" disabled={busy||o.confirmations.some(c=>c.userId===userId)} onClick={()=>void action(`objections/${o.userId}/confirm`)}>함께 있었어요</Button>}</div>)}
   <p>참여 취소 기한: {formatSeoulDateTime(data.cancellationDeadline)}</p>
   {data.status==='confirmed'&&meeting.own.status!=='cancelled'&&(Date.parse(meeting.now)<=Date.parse(data.cancellationDeadline)?<Button variant="danger" disabled={busy} onClick={()=>void action('cancel')}>참여 취소 · 예치금 반환</Button>:<p className="small muted">무료 취소 기한이 지났습니다. 불참 시 노쇼 확인 후 예치금 몰수와 매너 감점이 적용됩니다.</p>)}
   {data.corrections.map(c=><Notice key={c.userId} tone={c.tokensRestored?'success':'error'}><p>{meeting.members.find(m=>m.userId===c.userId)?.nickname}: {c.tokensRestored?'판정 및 토큰 정정 완료':`토큰 미반환 ${c.unreturned} — 수동 처리 필요`}</p></Notice>)}
   {(data.status==='settled'||data.status==='cancelled')&&<><p>미배분 {data.unallocated}토큰 · 배분 정책 미정</p><ul>{data.entries.map(e=><li key={e.id}>{e.nickname??'미배분'} · {ledgerEntryTypeLabel(e.type)} {e.amount}토큰{e.correctsEntryId&&` (내역 ${e.correctsEntryId} 정정)`}</li>)}</ul></>}
  </>}
 </Card>;
}
