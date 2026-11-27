// Worker for the concurrency test: opens its own connection to a shared database file, waits
// at a barrier so every worker starts together, then attempts one hold through the service.
import { parentPort, workerData } from 'node:worker_threads';
import { createAppContext } from '../src/server/context.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { hold } from '../src/server/services/ledger.ts';

const { dbPath, epoch, userId, index, barrier } = workerData as {
  dbPath: string;
  epoch: number;
  userId: string;
  index: number;
  barrier: SharedArrayBuffer;
};

const app = createAppContext({ dbPath, realNow: () => epoch, demoMode: true });
const gate = new Int32Array(barrier);
parentPort?.postMessage({ ready: true });
Atomics.wait(gate, 0, 0);
try {
  hold(app, { userId, amount: 5, idempotencyKey: `concurrent-hold-${index}` });
  parentPort?.postMessage({ ok: true });
} catch (error) {
  parentPort?.postMessage({ ok: false, code: error instanceof HttpError ? error.code : String(error) });
} finally {
  app.db.close();
}
