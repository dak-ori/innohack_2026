import { createAiProvider } from '../server/integrations/ai/provider.ts';
import { AiServiceError,DEFAULT_AI_MODEL } from '../server/integrations/ai/contracts.ts';
import { getRoom,postMessage } from '../server/services/chat.ts';
import { integrationStatus } from '../server/services/integrations.ts';
import { attendanceFixture } from './attendance.ts';
import { check,type Scenario } from './harness.ts';
import { factLedger } from './match-fixtures.ts';

const opening={icebreaker:'서로 소개하며 인사해요.',venue:'모임 화면의 장소에서 만나요.',weather:'표시된 날씨와 파고를 확인해 주세요.',summary:'공통 시간, 숙련도, 이동 범위를 고려한 매칭입니다.'};
export const aiIntegration:Scenario={id:'ai-integration',title:'생성형 AI와 준비된 문장 전환',async run(run){
 const {app,fact}=run;const key='fixture-credential-not-a-real-key';
 for(const kind of ['no_key','success','timeout','error'] as const){
  app.ai=createAiProvider({config:{apiKey:kind==='no_key'?undefined:key,model:DEFAULT_AI_MODEL},timeoutMs:5,client:async()=>{if(kind==='timeout')return new Promise(()=>{});if(kind==='error')throw new AiServiceError('network');return opening;}});
  const {id,users}=await attendanceFixture(app);const source=app.ai.status().lastResult?.source;check(source===(kind==='success'?'generated':'prepared'),'wrong AI source');fact(`ai_${kind}`,source!);check(!JSON.stringify(getRoom(app,users[0]!.id,id)).includes(key),'key leaked');
 }
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});let first=true;
 app.ai=createAiProvider({config:{apiKey:key,model:DEFAULT_AI_MODEL},client:async request=>{if(first){first=false;await gate;}return request.kind==='opening'?opening:{reply:'모임 화면에서 확인해 주세요.'};}});
 try{
  const {id,users}=await attendanceFixture(app,'futsal',['A','B','C','D'],false);
  const before=getRoom(app,users[0]!.id,id);postMessage(app,users[0]!.id,id,{body:'@매니저 알려주세요'});check(before.messages.length===0&&getRoom(app,users[0]!.id,id).messages.length===1,'room blocked');fact('room_blocked_by_ai',false);
  release();await app.jobs.idle();const replies=app.db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE room_id=? AND bot_key LIKE 'mention:%'").get(id)!.n as number;check(replies===1,'reply count');
  const leaked=JSON.stringify({room:getRoom(app,users[0]!.id,id),status:integrationStatus(app)}).includes(key);check(!leaked,'key leaked');fact('key_in_client_payload',leaked);fact('mention_reply',replies);factLedger(run);
 }finally{release();await app.jobs.idle();}
}};
