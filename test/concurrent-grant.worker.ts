// Worker for the concurrency test: opens its own connection to a shared database file, waits at a
// barrier so every worker starts together, then sends the same 관리자 재지급 request through the service.
import { parentPort, workerData } from 'node:worker_threads';
import { createAppContext } from '../src/server/context.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { grantTokensByOperator } from '../src/server/services/wallet.ts';

const { dbPath, epoch, operatorId, input, barrier } = workerData as {
  dbPath: string;
  epoch: number;
  operatorId: string;
  input: unknown;
  barrier: SharedArrayBuffer;
};

const app = createAppContext({ dbPath, realNow: () => epoch, demoMode: true });
const gate = new Int32Array(barrier);
parentPort?.postMessage({ ready: true });
Atomics.wait(gate, 0, 0);
try {
  parentPort?.postMessage({ ok: true, result: grantTokensByOperator(app, operatorId, input) });
} catch (error) {
  parentPort?.postMessage({ ok: false, code: error instanceof HttpError ? error.code : String(error) });
} finally {
  app.db.close();
}
