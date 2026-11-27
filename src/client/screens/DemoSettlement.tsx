import { useEffect,useState,useCallback } from 'react';
import type { MeetingAttendance } from '../../shared/attendance.ts';
import type { SettlementView } from '../../shared/settlement.ts';
import { api,errorMessage } from '../api.ts';
import { Button,Field,Notice } from '../components/ui.tsx';

export function DemoSettlement({id,members,onChange}:{id:string;members:MeetingAttendance['members'];onChange:()=>Promise<void>}){
 const [data,setData]=useState<SettlementView|null>(null),[error,setError]=useState(''),[note,setNote]=useState(''),[reason,setReason]=useState('기상 악화'),[busy,setBusy]=useState(false);
 const [missing,setMissing]=useState<string[]>([]);
 const load=useCallback(async()=>{try{setData(await api<SettlementView>('GET',`/api/demo/meetings/${id}/settlement`));setError('');}catch(e){setError(errorMessage(e));}},[id]);
 useEffect(()=>{void load();},[load,members]);
 async function action(path:string,body:unknown){setBusy(true);try{await api('POST',`/api/demo/meetings/${id}/${path}`,body);await load();await onChange();}catch(e){setError(errorMessage(e));}finally{setBusy(false);}}
 return <section className="stack"><h3>운영자 판정 · 취소</h3>{error&&<Notice tone="error"><p>{error}</p></Notice>}
  <Field label="판정·정정 사유" htmlFor="ruling-note"><textarea id="ruling-note" value={note} maxLength={500} onChange={e=>setNote(e.target.value)}/></Field>
  {data?.objections.filter(o=>!o.ruling).map(o=><div key={o.userId}><p>{o.nickname}: {o.body}</p><p>증언: {o.confirmations.map(c=>c.nickname).join(', ')||'없음'}</p><div className="button-row"><Button disabled={busy||!note.trim()} onClick={()=>void action(`objections/${o.userId}/rule`,{decision:'approve',note})}>승인</Button><Button variant="danger" disabled={busy||!note.trim()} onClick={()=>void action(`objections/${o.userId}/rule`,{decision:'reject',note})}>거절</Button></div></div>)}
  {data?.status==='settled'&&members.filter(m=>m.status==='no_show').map(m=><Button key={m.userId} disabled={busy||!note.trim()} onClick={()=>void action(`corrections/${m.userId}`,{note})}>{m.nickname} 출석 판정 정정</Button>)}
  {data?.corrections.map(c=><p key={c.userId}>{members.find(m=>m.userId===c.userId)?.nickname}: {c.tokensRestored?'정정 완료':`토큰 미반환 ${c.unreturned} — 수동 처리 필요`}</p>)}
  <Field label="모임 취소 사유" htmlFor="cancel-reason"><select id="cancel-reason" value={reason} onChange={e=>setReason(e.target.value)}>{['기상 악화','인증 장애','장소 이용 불가','기타'].map(r=><option key={r}>{r}</option>)}</select></Field>
  <Button variant="danger" disabled={busy||data?.status!=='confirmed'} onClick={()=>void action('cancel',{reason})}>장소 대체 확인 / 모임 취소</Button>
  <p className="small muted">장소 이용 불가는 다른 적합한 장소를 먼저 배정합니다. 남은 장소가 없으면 취소합니다.</p>
  <Button variant="secondary" disabled={busy} onClick={()=>void action('clock',{target:'confirmation'})}>출석 확인 기간 종료 후로 이동</Button>
  <fieldset><legend>노쇼 만들기 · 미확인으로 남길 가상 멤버</legend>{members.filter(m=>m.status==='pending').map(m=><label className="checkbox-row" key={m.userId}><input type="checkbox" checked={missing.includes(m.userId)} onChange={e=>setMissing(e.target.checked?[...missing,m.userId]:missing.filter(u=>u!==m.userId))}/>{m.nickname}</label>)}<Button disabled={busy||missing.length===0} onClick={()=>void action('no-show',{userIds:missing})}>다른 멤버 출석 확인 후 체크인 종료</Button></fieldset>
 </section>;
}
