import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import type { TokenGrantResponse } from '../src/shared/api.ts';
import { createAppContext, FIXED_DEMO_EPOCH, type AppContext } from '../src/server/context.ts';
import { getBalances, topup, verifyLedger } from '../src/server/services/ledger.ts';
import { tokenlessUser } from './helpers.ts';

interface Outcome {
  ok: boolean;
  code?: string;
  result?: unknown;
}

/**
 * Real parallelism: one worker thread per entry of `tasks`, each with its own SQLite connection
 * to the database file, all released together from a barrier.
 */
async function race(workerFile: string, dbPath: string, tasks: readonly Record<string, unknown>[]): Promise<Outcome[]> {
  const barrier = new SharedArrayBuffer(4);
  const gate = new Int32Array(barrier);
  const workers = tasks.map(
    (task) => new Worker(new URL(workerFile, import.meta.url), { workerData: { dbPath, epoch: FIXED_DEMO_EPOCH, barrier, ...task } }),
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
      new Promise<Outcome>((resolve, reject) => {
        w.once('error', reject);
        w.on('message', (m: { ready?: boolean } & Partial<Outcome>) => {
          if (!m.ready) resolve({ ok: m.ok === true, code: m.code, result: m.result });
        });
      }),
  );
  await Promise.all(ready);
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  const results = await Promise.all(outcomes);
  await Promise.all(exited);
  return results;
}

async function withDatabaseFile(fn: (app: AppContext, dbPath: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'ledger-concurrency-'));
  try {
    const dbPath = join(dir, 'ledger.db');
    const app = createAppContext({ dbPath, realNow: () => FIXED_DEMO_EPOCH, demoMode: true });
    try {
      await fn(app, dbPath);
    } finally {
      app.db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

test('20 concurrent holds of 5 against 20 available: exactly 4 succeed, available 0, escrow 20', () =>
  withDatabaseFile(async (app, dbPath) => {
    // An account without the 가입 지급, so exactly 20 tokens are available.
    const userId = tokenlessUser(app, '동시예치');
    topup(app, { userId, amount: 20, idempotencyKey: 'concurrency-topup' });

    const results = await race(
      './concurrent-hold.worker.ts',
      dbPath,
      Array.from({ length: 20 }, (_, index) => ({ userId, index })),
    );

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
  }));

test('one 관리자 재지급 request sent by 12 connections at once is granted exactly once', () =>
  withDatabaseFile(async (app, dbPath) => {
    const userId = tokenlessUser(app, '동시재지급');
    const input = { userId, amount: 100, reason: '동시 재시도', idempotencyKey: 'concurrent-grant' };

    const results = await race(
      './concurrent-grant.worker.ts',
      dbPath,
      Array.from({ length: 12 }, () => ({ operatorId: 'u08', input })),
    );

    assert.deepEqual(results.map((r) => [r.ok, r.code]), Array.from({ length: 12 }, () => [true, undefined]));
    const [first] = results as { result: TokenGrantResponse }[];
    for (const r of results) assert.deepEqual(r.result, first?.result, 'every connection got the original result');
    assert.deepEqual(first?.result.balances, { available: 100, escrow: 0 });
    assert.deepEqual(getBalances(app, userId), { available: 100, escrow: 0 });
    const grants = app.db.prepare("SELECT COUNT(*) AS n FROM token_grants WHERE kind = 'admin'").get() as { n: number };
    assert.equal(grants.n, 1);
    assert.equal(verifyLedger(app).ok, true);
  }));
