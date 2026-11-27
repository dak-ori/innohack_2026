// Manual integration probe: env values never leave this process or appear in output.
import { aiConfig } from '../src/server/integrations/ai/openai.ts';
import { probeAi } from './check-ai.ts';
import { createOpenMeteoClient,WeatherError } from '../src/server/integrations/weather/open-meteo.ts';

const args=process.argv.slice(2);
async function main(){
 if(args.length!==0&&(args.length!==2||args[0]!=='--env'||!args[1])){console.log('사용법: npm run check:live -- --env <환경 파일 경로>');return 1;}
 if(args[1])try{process.loadEnvFile(args[1]);}catch{console.log(JSON.stringify({integration:'ai',outcome:'failure',errorClass:'env_unavailable',message:'환경 파일을 불러올 수 없습니다.'}));return 1;}
 let ai;
 try{ai=await probeAi(aiConfig(process.env));}catch{console.log(JSON.stringify({integration:'ai',outcome:'failure',errorClass:'configuration_or_probe'}));return 1;}
 console.log(JSON.stringify(ai));
 if(ai.errorClass==='no_key')return 1;
 let failed=ai.outcome!=='success';
 if(process.env.WEATHER_MODE==='sample'){console.log(JSON.stringify({integration:'weather',outcome:'sample',message:'샘플 모드로 설정됨'}));return failed?1:0;}
 const start=Date.now();
 try{await createOpenMeteoClient(fetch)({latitude:35.1786,longitude:129.1997,meetingStart:new Date(start).toISOString(),marine:true},AbortSignal.timeout(8000));console.log(JSON.stringify({integration:'weather',provider:'Open-Meteo',checkedAt:new Date().toISOString(),outcome:'success',latencyMs:Date.now()-start}));}
 catch(e){failed=true;console.log(JSON.stringify({integration:'weather',provider:'Open-Meteo',outcome:'failure',errorClass:e instanceof WeatherError?e.code:'network',latencyMs:Date.now()-start}));}
 return failed?1:0;
}
process.exitCode=await main();
