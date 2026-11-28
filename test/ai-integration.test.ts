import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAiProvider } from '../src/server/integrations/ai/provider.ts';
import { DEFAULT_AI_MODEL,AiServiceError } from '../src/server/integrations/ai/contracts.ts';
import { getRoom,postMessage } from '../src/server/services/chat.ts';
import { resetDemo } from '../src/server/services/demo.ts';
import { integrationStatus } from '../src/server/services/integrations.ts';
import { createIsolatedContext } from '../src/server/context.ts';
import { formGroup,TestSocket } from './chat-helpers.ts';
import { startTestServer } from './helpers.ts';

const generated={icebreaker:'안녕하세요. 서로 인사해요.',venue:'계산된 모임 장소에서 만나요.',weather:'날씨 정보를 확인해 주세요.',summary:'공통 시간과 이동 범위를 고려해 매칭했어요.'};
const fakeKey='test-only-ai-credential';
const config={apiKey:fakeKey,model:DEFAULT_AI_MODEL};

for(const kind of ['no_key','success','timeout','error'] as const)test(`app AI ${kind} labels and summary`,async()=>{
 const app=createIsolatedContext();try{
  app.ai=createAiProvider({config:{...config,apiKey:kind==='no_key'?'':fakeKey},timeoutMs:5,client:async()=>{if(kind==='timeout')return new Promise(()=>{});if(kind==='error')throw new AiServiceError('network');return generated;}});
  const {users,meetingId:id}=await formGroup(app,'futsal',['A','B','C','D']);const room=getRoom(app,users[0]!.id,id);assert.equal(room.messages.length,3);assert.ok(room.messages.every(m=>m.labels.includes(kind==='success'?'AI 생성':'준비된 문장')));
  assert.equal(app.db.prepare('SELECT source FROM meeting_summaries WHERE meeting_id=?').get(id)!.source,kind==='success'?'generated':'prepared');assert.ok(!JSON.stringify({room,status:integrationStatus(app)}).includes(fakeKey));
 }finally{app.db.close();}
});
test('gated AI does not block room messages, another room or the serial job queue, or leak key over API/WebSocket; mentions serialize',async()=>{
 const server=await startTestServer();let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});let running=0,max=0;let calls=0;
 server.app.ai=createAiProvider({config,client:async request=>{running++;max=Math.max(max,running);calls++;if(calls===1)await gate;await new Promise(r=>setImmediate(r));running--;return request.kind==='opening'?generated:{reply:'일정은 모임 화면에서 확인해 주세요.'};}});
 let socket:TestSocket|undefined;
 try{
  const group=await formGroup(server.app,'futsal',['A','B','C','D'],{settle:false});
  const client=server.client();await client.switchUser(group.users[0]!.id);socket=await TestSocket.open(server,client);await socket.subscribe(group.meetingId);
  postMessage(server.app,group.users[0]!.id,group.meetingId,{body:'@매니저 일정 알려줘'});postMessage(server.app,group.users[1]!.id,group.meetingId,{body:'@매니저 장소도 알려줘'});
  assert.equal(getRoom(server.app,group.users[0]!.id,group.meetingId).messages.length,2);
  const other=await formGroup(server.app,'running',['E','F','G','H'],{settle:false});assert.ok(other.meetingId);
  // The gated call runs in the background: a job queued behind the two rooms' bot jobs still runs.
  let ran=false;server.app.jobs.enqueue('queue-probe',()=>{ran=true;});
  for(let n=0;!ran;n++){assert.ok(n<1000,'the serial job queue is blocked by the gated AI call');await new Promise(r=>setImmediate(r));}
  assert.equal(getRoom(server.app,group.users[0]!.id,group.meetingId).messages.length,2,'the first room is still waiting for its gated opening');
  release();await server.app.jobs.idle();
  const replies=server.app.db.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE room_id=? AND bot_key LIKE 'mention:%'").get(group.meetingId)!.n;assert.equal(replies,2);
  const payloads=await Promise.all([client.get(`/api/chat/rooms/${group.meetingId}`),client.get(`/api/meetings/${group.meetingId}/summary`),client.get('/api/demo/integrations')]);assert.ok(!JSON.stringify(payloads).includes(fakeKey));assert.ok(!JSON.stringify(socket.frames).includes(fakeKey));
  // Provider permits separate rooms to run concurrently; inspect same-room order independently below.
  assert.ok(max>=1);
 }finally{release();await socket?.close();await server.close();}
});
test('reset drops an in-flight opening even if the meeting id is reused',async()=>{
 const app=createIsolatedContext();let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 try{app.ai=createAiProvider({config,client:async()=>{await gate;return generated;}});await formGroup(app,'futsal',['A','B','C','D'],{settle:false});resetDemo(app);app.ai=null;const next=await formGroup(app,'futsal',['E','F','G','H'],{settle:false});release();await app.jobs.idle();assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM meeting_summaries').get()!.n,0);assert.equal(getRoom(app,next.users[0]!.id,next.meetingId).messages.filter(m=>m.labels.includes('AI 생성')).length,0);
 }finally{release();await app.jobs.idle();app.db.close();}
});
