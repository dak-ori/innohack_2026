// `npm run scenario -- <id|all|list>` — see the scenario runner contract in docs/architecture.md.
import { createIsolatedContext } from '../server/context.ts';
import { ScenarioFailure, type Scenario } from './harness.ts';
import { scenarios } from './registry.ts';

async function runScenario(scenario: Scenario): Promise<boolean> {
  const app = createIsolatedContext();
  try {
    await scenario.run({
      app,
      fact: (key, value) => console.log(`FACT ${key}=${value}`),
    });
    console.log(`SCENARIO ${scenario.id} PASS`);
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (!(error instanceof ScenarioFailure)) console.error(error);
    console.log(`SCENARIO ${scenario.id} FAIL: ${reason}`);
    return false;
  } finally {
    await app.jobs.idle();
    app.db.close();
  }
}

async function main(arg: string | undefined): Promise<number> {
  if (arg === 'list') {
    for (const scenario of scenarios) console.log(scenario.id);
    return 0;
  }
  if (arg === 'all') {
    let passed = 0;
    for (const scenario of scenarios) if (await runScenario(scenario)) passed += 1;
    const n = scenarios.length;
    console.log(passed === n ? `SCENARIOS ALL PASS (${n}/${n})` : `SCENARIOS FAILED (${passed}/${n})`);
    return passed === n ? 0 : 1;
  }
  if (!arg) {
    console.log('사용법: npm run scenario -- <id|all|list>');
    return 1;
  }
  const scenario = scenarios.find((s) => s.id === arg);
  if (!scenario) {
    console.log(`SCENARIO ${arg} FAIL: unknown scenario (npm run scenario -- list)`);
    return 1;
  }
  return (await runScenario(scenario)) ? 0 : 1;
}

process.exitCode = await main(process.argv[2]);
