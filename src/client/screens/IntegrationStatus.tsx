import { useCallback,useEffect,useState } from 'react';
import { api,errorMessage } from '../api.ts';
import { Button,Card,Notice,SourceLabel } from '../components/ui.tsx';
export function IntegrationStatus(){
 const [rows,setRows]=useState<{name:string;mode:string;detail:string}[]>([]),[error,setError]=useState('');
 const load=useCallback(async()=>{try{const data=await api<{rows:typeof rows}>('GET','/api/demo/integrations');setRows(data.rows);setError('');}catch(e){setError(errorMessage(e));}},[]);
 useEffect(()=>{void load();const timer=setInterval(()=>void load(),5000);return()=>clearInterval(timer);},[load]);
 return <Card title="외부 연동 상태" actions={<Button variant="secondary" onClick={()=>void load()}>새로고침</Button>}>{error&&<Notice tone="error"><p>{error}</p></Notice>}{rows.length===0?<p>불러오는 중…</p>:<dl className="facts">{rows.map(r=><div key={r.name}><dt>{r.name} <SourceLabel tone={r.mode==='실제 연결'?'real':'mock'}>{r.mode}</SourceLabel></dt><dd>{r.detail}</dd></div>)}</dl>}<p>기기 위치: {typeof navigator.geolocation!=='undefined'?'브라우저 지원 · 본인 모임 화면에서 권한 확인':'지원 안 됨'} · 카메라: {window.isSecureContext?'보안 연결 · QR 스캔 버튼에서 권한 확인':'HTTPS 연결 필요'}</p></Card>;
}
