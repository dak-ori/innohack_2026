import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { createAppContext, FIXED_DEMO_EPOCH } from '../src/server/context.ts';
import { getBalances, topup, verifyLedger } from '../src/server/services/ledger.ts';
import { tokenlessUser } from './helpers.ts';

// R9: real parallelism — 20 worker threads, each with its own SQLite connection to one database file.
test('20 concurrent holds of 5 against 20 available: exactly 4 succeed, available 0, escrow 20', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ledger-concurrency-'));
  try {
    const dbPath = join(dir, 'ledger.db');
    const app = createAppContext({ dbPath, realNow: () => FIXED_DEMO_EPOCH, demoMode: true });
    // An account without the 가입 지급, so exactly 20 tokens are available.
    const userId = tokenlessUser(app, '동시예치');
    topup(app, { userId, amount: 20, idempotencyKey: 'concurrency-topup' });

    const barrier = new SharedArrayBuffer(4);
    const gate = new Int32Array(barrier);
    const workers = Array.from(
      { length: 20 },
      (_, index) =>
        new Worker(new URL('./concurrent-hold.worker.ts', import.meta.url), {
          workerData: { dbPath, epoch: FIXED_DEMO_EPOCH, userId, index, barrier },
        }),
    );
    const exited = workers.map((w) => new Promise((resolve) => w.once('exit', resolve)));
    const ready = workers.map(
      (w) =>
        new Promise<void>((resolve, reject) => {
          w.once('message', () => resolve());
          w.once('error', reject);
        }),
    );
    const outcomes = workers.map(
      (w) =>
        new Promise<{ ok: boolean; code?: string }>((resolve, reject) => {
          w.once('error', reject);
          w.on('message', (m: { ready?: boolean; ok?: boolean; code?: string }) => {
            if (!m.ready) resolve({ ok: m.ok === true, code: m.code });
          });
        }),
    );
    await Promise.all(ready);
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    const results = await Promise.all(outcomes);
    await Promise.all(exited);

    assert.equal(results.filter((r) => r.ok).length, 4);
    assert.deepEqual(
      [...new Set(results.filter((r) => !r.ok).map((r) => r.code))],
      ['insufficient_balance'],
      'every other hold is refused for insufficient balance',
    );
    assert.deepEqual(getBalances(app, userId), { available: 0, escrow: 20 });
    const { min } = app.db.prepare('SELECT MIN(balance) AS min FROM ledger_accounts').get() as { min: number };
    assert.ok(min >= 0);
    assert.equal(verifyLedger(app).ok, true);
    app.db.close();
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
