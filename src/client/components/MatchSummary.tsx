import { useEffect,useState } from 'react';
import type { MeetingView } from '../../shared/api.ts';
import { api,errorMessage } from '../api.ts';
import { Button,SourceLabel } from './ui.tsx';
export function MatchSummary({meetingId}:{meetingId:string}){
 const [summary,setSummary]=useState<MeetingView['aiSummary']>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0);
 useEffect(()=>{let stopped=false;let timer:ReturnType<typeof setTimeout>;let attempts=0;
  async function load(){try{const result=await api<{summary:MeetingView['aiSummary']}>('GET',`/api/meetings/${meetingId}/summary`);if(stopped)return;setSummary(result.summary);setError('');if(!result.summary&&attempts++<20)timer=setTimeout(()=>void load(),2000);}catch(e){if(!stopped)setError(errorMessage(e));}}
  void load();return()=>{stopped=true;clearTimeout(timer);};
 },[meetingId,retry]);
 return <div className="stack">{summary?<><SourceLabel tone={summary.source==='generated'?'real':'mock'}>{summary.label}</SourceLabel><p>{summary.body}</p></>:<p className="muted small">요약 준비 중 · 아래 계산 근거는 바로 확인할 수 있습니다.</p>}{error&&<p role="alert">{error}</p>}{!summary&&<Button variant="ghost" onClick={()=>setRetry(r=>r+1)}>요약 새로고침</Button>}</div>;
}
