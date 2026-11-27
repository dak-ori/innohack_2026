// Manual only: never part of npm test or scenarios. Prints metadata, never model output/credentials.
import { pathToFileURL } from 'node:url';
import { AI_FAILURE_LABELS, type AiClient } from '../src/server/integrations/ai/contracts.ts';
import { aiConfig, type AiConfig } from '../src/server/integrations/ai/openai.ts';
import { createAiProvider } from '../src/server/integrations/ai/provider.ts';
import { AI_MEETING, PREPARED_OPENING } from '../test/fixtures/ai-meeting.ts';

export async function probeAi(config: AiConfig, client?: AiClient) {
  const ai = createAiProvider({ config, client });
  const result = await ai.opening('manual-probe', AI_MEETING, async () => PREPARED_OPENING);
  return {
    integration: 'ai', checkedAt: new Date().toISOString(), model: ai.status().model,
    outcome: result.source === 'generated' ? 'success' : 'failure', source: result.source,
    errorClass: result.reason, message: result.reason ? AI_FAILURE_LABELS[result.reason] : '실제 AI 호출 성공',
    latencyMs: result.latencyMs,
  };
}

async function main(args: string[]): Promise<number> {
  if (args.length !== 0 && (args.length !== 2 || args[0] !== '--env' || !args[1])) {
    console.log('사용법: node scripts/check-ai.ts [--env <환경 파일 경로>]');
    return 1;
  }
  if (args[1]) {
    try { process.loadEnvFile(args[1]); }
    catch {
      console.log(JSON.stringify({ integration: 'ai', outcome: 'failure', errorClass: 'env_unavailable', message: '지정한 환경 파일을 불러올 수 없습니다.' }));
      return 1;
    }
  }
  try {
    const report = await probeAi(aiConfig(process.env));
    console.log(JSON.stringify(report));
    return report.outcome === 'success' ? 0 : 1;
  } catch {
    console.log(JSON.stringify({ integration: 'ai', outcome: 'failure', errorClass: 'configuration_or_probe', message: 'AI 설정 또는 점검에 실패했습니다.' }));
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await main(process.argv.slice(2));
}
