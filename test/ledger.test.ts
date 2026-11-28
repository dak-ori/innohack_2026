import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { HttpError } from '../src/server/http/errors.ts';
import {
  balanceOf,
  correctEntries,
  forfeit,
  getBalances,
  hold,
  holdGroup,
  InsufficientBalanceError,
  listUserEntries,
  release,
  reward,
  runOperation,
  topup,
  transferToUnallocated,
  UNALLOCATED_ACCOUNT,
  verifyLedger,
} from '../src/server/services/ledger.ts';
import { resolveRefund } from '../src/server/services/wallet.ts';
import { insertLegacyRefund, tokenlessUser } from './helpers.ts';

/**
 * Every test works on four accounts that hold no tokens (u65–u68, created after the 64 seeded
 * users, who each hold their 가입 지급), so balances start at zero.
 */
function withApp(fn: (app: AppContext) => void): void {
  const app = createIsolatedContext();
  try {
    const ids = ['장부가', '장부나', '장부다', '장부라'].map((nickname) => tokenlessUser(app, nickname));
    assert.deepEqual(ids, ['u65', 'u66', 'u67', 'u68']);
    fn(app);
  } finally {
    app.db.close();
  }
}

let keySeq = 0;
const key = () => `test-${++keySeq}`;
const fund = (app: AppContext, userId: string, amount: number) => topup(app, { userId, amount, idempotencyKey: key() });
const entryCount = (app: AppContext) => (app.db.prepare('SELECT COUNT(*) AS n FROM ledger_entries').get() as { n: number }).n;
/** Every seeded user holds the 가입 지급; totals below are measured against that baseline. */
const seededTotals = (app: AppContext) => verifyLedger(app).totals;

/** Asserts `fn` throws an InsufficientBalanceError and leaves every table unchanged. */
function assertRefusedUnchanged(app: AppContext, fn: () => unknown): InsufficientBalanceError {
  const before = snapshotData(app.db);
  let caught: unknown;
  assert.throws(fn, (error) => {
    caught = error;
    return error instanceof InsufficientBalanceError && error.status === 422 && error.code === 'insufficient_balance';
  });
  assert.deepEqual(snapshotData(app.db), before, 'a refused operation must change nothing');
  return caught as InsufficientBalanceError;
}

// ---------- R1: entries, transactions, non-negative balances ----------

test('a top-up writes one integer entry and the balance together, timestamped by the demo clock', () =>
  withApp((app) => {
    const { entries } = fund(app, 'u65', 20);
    assert.equal(entries.length, 1);
    assert.deepEqual(
      { type: entries[0]?.type, amount: entries[0]?.amount, from: entries[0]?.from, to: entries[0]?.to },
      { type: 'topup', amount: 20, from: null, to: 'user:u65:available' },
    );
    assert.equal(entries[0]?.createdAt, app.clock.now().toISOString());
    assert.deepEqual(getBalances(app, 'u65'), { available: 20, escrow: 0 });
    assert.equal(verifyLedger(app).ok, true);
  }));

test('non-integer, zero and negative amounts are refused with a validation error', () =>
  withApp((app) => {
    const seeded = entryCount(app);
    for (const amount of [0, -5, 1.5, Number.NaN]) {
      assert.throws(() => topup(app, { userId: 'u65', amount, idempotencyKey: key() }), (e) => e instanceof HttpError && e.code === 'validation');
    }
    assert.equal(entryCount(app), seeded);
  }));

test('ledger entries are append-only and balances can never be stored negative', () =>
  withApp((app) => {
    fund(app, 'u65', 5);
    assert.throws(() => app.db.prepare('UPDATE ledger_entries SET amount = 500').run(), /append-only/);
    assert.throws(() => app.db.prepare('UPDATE ledger_accounts SET balance = -1').run(), /CHECK constraint failed/);
    assert.deepEqual(getBalances(app, 'u65'), { available: 5, escrow: 0 });
  }));

test('an operation that fails after posting rolls back its entries and balances', () =>
  withApp((app) => {
    fund(app, 'u65', 10);
    const before = snapshotData(app.db);
    assert.throws(
      () =>
        runOperation(app, {
          name: 'hold',
          key: key(),
          params: {},
          execute: (post) => {
            post([{ type: 'hold', amount: 4, from: { kind: 'available', userId: 'u65' }, to: { kind: 'escrow', userId: 'u65' }, userId: 'u65', meetingId: null }]);
            throw new Error('crash after posting');
          },
        }),
      /crash after posting/,
    );
    assert.deepEqual(snapshotData(app.db), before);
  }));

test('a hold larger than the available balance fails with the typed error naming the account', () =>
  withApp((app) => {
    fund(app, 'u65', 3);
    const error = assertRefusedUnchanged(app, () => hold(app, { userId: 'u65', amount: 5, idempotencyKey: key() }));
    assert.deepEqual(error.shortfalls, [
      { account: 'user:u65:available', kind: 'available', userId: 'u65', meetingId: null, balance: 3, required: 5, missing: 2 },
    ]);
  }));

test('operations on an unknown user are refused with 404 and write nothing', () =>
  withApp((app) => {
    const seeded = entryCount(app);
    assert.throws(() => fund(app, 'nobody', 5), (e) => e instanceof HttpError && e.status === 404);
    assert.equal(entryCount(app), seeded);
  }));

// ---------- R2: idempotency ----------

test('the same top-up key sent five times applies once and returns the original result', () =>
  withApp((app) => {
    const input = { userId: 'u65', amount: 30, idempotencyKey: 'same-key' };
    const results = Array.from({ length: 5 }, () => topup(app, input));
    for (const result of results) assert.deepEqual(result, results[0]);
    assert.equal(listUserEntries(app, 'u65').length, 1);
    assert.equal(getBalances(app, 'u65').available, 30);
  }));

test('the same key with different parameters or another operation is a 409 and changes nothing', () =>
  withApp((app) => {
    topup(app, { userId: 'u65', amount: 30, idempotencyKey: 'k1' });
    const before = snapshotData(app.db);
    const isConflict = (e: unknown) => e instanceof HttpError && e.status === 409 && e.code === 'idempotency_conflict';
    assert.throws(() => topup(app, { userId: 'u65', amount: 10, idempotencyKey: 'k1' }), isConflict);
    assert.throws(() => topup(app, { userId: 'u66', amount: 30, idempotencyKey: 'k1' }), isConflict);
    assert.throws(() => hold(app, { userId: 'u65', amount: 30, idempotencyKey: 'k1' }), isConflict);
    assert.deepEqual(snapshotData(app.db), before);
  }));

test('a refused operation stores no key, so a retry after funding succeeds', () =>
  withApp((app) => {
    assert.throws(() => hold(app, { userId: 'u65', amount: 5, idempotencyKey: 'retry' }), InsufficientBalanceError);
    fund(app, 'u65', 5);
    hold(app, { userId: 'u65', amount: 5, idempotencyKey: 'retry' });
    assert.deepEqual(getBalances(app, 'u65'), { available: 0, escrow: 5 });
  }));

// ---------- R3: primitives ----------

test('hold and release move tokens between available and escrow, with the related meeting', () =>
  withApp((app) => {
    fund(app, 'u65', 20);
    const held = hold(app, { userId: 'u65', amount: 6, meetingId: 'm1', idempotencyKey: key() });
    assert.equal(held.entries[0]?.meetingId, 'm1');
    assert.deepEqual(getBalances(app, 'u65'), { available: 14, escrow: 6 });
    release(app, { userId: 'u65', amount: 6, meetingId: 'm1', idempotencyKey: key() });
    assert.deepEqual(getBalances(app, 'u65'), { available: 20, escrow: 0 });
    assertRefusedUnchanged(app, () => release(app, { userId: 'u65', amount: 1, idempotencyKey: key() }));
  }));

test('a group hold is all-or-nothing and the error names every member who is short', () =>
  withApp((app) => {
    fund(app, 'u65', 10);
    fund(app, 'u66', 2);
    const members = [
      { userId: 'u65', amount: 6 },
      { userId: 'u66', amount: 6 },
      { userId: 'u67', amount: 6 },
    ];
    const error = assertRefusedUnchanged(app, () => holdGroup(app, { meetingId: 'm1', members, idempotencyKey: key() }));
    assert.deepEqual(
      error.shortfalls.map((s) => [s.userId, s.missing]),
      [
        ['u66', 4],
        ['u67', 6],
      ],
    );
    assert.match(error.message, /u66.*4토큰 부족.*u67.*6토큰 부족/);
    assert.deepEqual(getBalances(app, 'u65'), { available: 10, escrow: 0 }, 'the funded member is not debited');

    fund(app, 'u66', 4);
    fund(app, 'u67', 6);
    const { entries } = holdGroup(app, { meetingId: 'm1', members, idempotencyKey: key() });
    assert.equal(entries.length, 3);
    for (const userId of ['u65', 'u66', 'u67']) assert.equal(getBalances(app, userId).escrow, 6);
  }));

test('forfeit, reward and unallocated move escrow through a meeting pool to users and 미배분', () =>
  withApp((app) => {
    const seeded = seededTotals(app);
    fund(app, 'u65', 6);
    hold(app, { userId: 'u65', amount: 6, meetingId: 'm1', idempotencyKey: key() });
    forfeit(app, { userId: 'u65', meetingId: 'm1', amount: 6, idempotencyKey: key() });
    assert.equal(balanceOf(app, { kind: 'pool', meetingId: 'm1' }), 6);
    assert.equal(getBalances(app, 'u65').escrow, 0);

    reward(app, { meetingId: 'm1', userId: 'u66', amount: 2, idempotencyKey: key() });
    reward(app, { meetingId: 'm1', userId: 'u67', amount: 2, idempotencyKey: key() });
    transferToUnallocated(app, { meetingId: 'm1', amount: 2, idempotencyKey: key() });
    assert.equal(balanceOf(app, { kind: 'pool', meetingId: 'm1' }), 0);
    assert.equal(balanceOf(app, { kind: 'unallocated' }), 2);
    assert.equal(getBalances(app, 'u66').available, 2);

    const error = assertRefusedUnchanged(app, () => reward(app, { meetingId: 'm1', userId: 'u66', amount: 1, idempotencyKey: key() }));
    assert.equal(error.shortfalls[0]?.account, 'pool:m1');
    const report = verifyLedger(app);
    assert.equal(report.ok, true);
    assert.deepEqual(report.totals, {
      available: seeded.available + 4,
      escrow: seeded.escrow,
      pools: 0,
      unallocated: 2,
      topups: seeded.topups + 6,
      refunds: 0,
    });
  }));

test('a correction undoes the named entries in one transaction and each entry is corrected once', () =>
  withApp((app) => {
    const seeded = seededTotals(app);
    const topupEntry = fund(app, 'u65', 10).entries[0];
    const holdEntry = hold(app, { userId: 'u65', amount: 10, idempotencyKey: key() }).entries[0];
    assert.ok(topupEntry && holdEntry);

    // Net effect per account is what must be covered: undoing the hold refills available first.
    const { entries } = correctEntries(app, { entryIds: [holdEntry.id, topupEntry.id], idempotencyKey: key() });
    assert.deepEqual(
      entries.map((e) => [e.type, e.correctsEntryId, e.from, e.to]),
      [
        ['correction', holdEntry.id, 'user:u65:escrow', 'user:u65:available'],
        ['correction', topupEntry.id, 'user:u65:available', null],
      ],
    );
    assert.deepEqual(getBalances(app, 'u65'), { available: 0, escrow: 0 });
    assert.equal(verifyLedger(app).totals.topups, seeded.topups, 'a corrected top-up no longer counts');

    assert.throws(
      () => correctEntries(app, { entryIds: [topupEntry.id], idempotencyKey: key() }),
      (e) => e instanceof HttpError && e.code === 'already_corrected',
    );
    assert.throws(
      () => correctEntries(app, { entryIds: [entries[0]?.id ?? 0], idempotencyKey: key() }),
      (e) => e instanceof HttpError && e.code === 'validation',
    );
  }));

test('a correction that a balance cannot cover fails whole, naming the account and the missing amount', () =>
  withApp((app) => {
    const firstTopup = fund(app, 'u65', 10).entries[0];
    const secondTopup = fund(app, 'u65', 4).entries[0];
    hold(app, { userId: 'u65', amount: 12, idempotencyKey: key() });
    assert.ok(firstTopup && secondTopup);
    // available is 2: undoing both top-ups needs 14.
    const error = assertRefusedUnchanged(app, () =>
      correctEntries(app, { entryIds: [secondTopup.id, firstTopup.id], idempotencyKey: key() }),
    );
    assert.deepEqual(error.shortfalls.map((s) => [s.account, s.missing]), [['user:u65:available', 12]]);
  }));

// ---------- R8: verification and the randomized consistency test ----------

test('verifyLedger reports the first discrepancy when a stored balance disagrees with the entries', () =>
  withApp((app) => {
    fund(app, 'u65', 10);
    app.db.prepare("UPDATE ledger_accounts SET balance = 9 WHERE id = 'user:u65:available'").run();
    const report = verifyLedger(app);
    assert.equal(report.ok, false);
    assert.match(report.discrepancy ?? '', /user:u65:available.*9.*10/);
  }));

test('verifyLedger detects a broken conservation total', () =>
  withApp((app) => {
    fund(app, 'u65', 10);
    // A balance that matches its own entries but came from nowhere (no top-up behind it).
    app.db.exec(`INSERT INTO ledger_accounts (id, kind, balance) VALUES ('${UNALLOCATED_ACCOUNT}', 'unallocated', 3)`);
    app.db.exec(
      `INSERT INTO ledger_entries (type, amount, from_account, to_account, operation_key, created_at)
       VALUES ('unallocated', 3, NULL, '${UNALLOCATED_ACCOUNT}', 'forged', '2026-11-28T00:00:00.000Z')`,
    );
    const report = verifyLedger(app);
    assert.equal(report.ok, false);
    assert.match(report.discrepancy ?? '', /보존 법칙/);
  }));

/** Deterministic PRNG (mulberry32). */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('the ledger stays consistent across a few hundred random valid and invalid operations', () =>
  withApp((app) => {
    const random = prng(20261128);
    const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
    const users = ['u65', 'u66', 'u67', 'u68'];
    const meetings = ['m1', 'm2', 'm3'];
    const done: { run: (k: string) => unknown; key: string; result: unknown; vary: (k: string) => unknown }[] = [];
    const tally = { ok: 0, refused: 0, replayed: 0 };
    const expectedCodes = new Set(['insufficient_balance', 'validation', 'idempotency_conflict', 'already_corrected', 'not_found', 'refund_resolved']);

    const operations: (() => { run: (k: string) => unknown; vary: (k: string) => unknown })[] = [
      () => {
        const [userId, amount] = [pick(users), int(1, 30)];
        return { run: (k) => topup(app, { userId, amount, idempotencyKey: k }), vary: (k) => topup(app, { userId, amount: amount + 1, idempotencyKey: k }) };
      },
      () => {
        const [userId, amount, meetingId] = [pick(users), int(1, 15), pick(meetings)];
        return { run: (k) => hold(app, { userId, amount, meetingId, idempotencyKey: k }), vary: (k) => hold(app, { userId, amount, idempotencyKey: k }) };
      },
      () => {
        const [userId, amount] = [pick(users), int(1, 15)];
        return { run: (k) => release(app, { userId, amount, idempotencyKey: k }), vary: (k) => release(app, { userId, amount: amount + 2, idempotencyKey: k }) };
      },
      () => {
        const members = users.filter(() => random() < 0.6).map((userId) => ({ userId, amount: int(1, 10) }));
        const meetingId = pick(meetings);
        return { run: (k) => holdGroup(app, { meetingId, members, idempotencyKey: k }), vary: (k) => holdGroup(app, { meetingId: 'mx', members, idempotencyKey: k }) };
      },
      () => {
        const [userId, meetingId, amount] = [pick(users), pick(meetings), int(1, 10)];
        return { run: (k) => forfeit(app, { userId, meetingId, amount, idempotencyKey: k }), vary: (k) => forfeit(app, { userId, meetingId, amount: amount + 1, idempotencyKey: k }) };
      },
      () => {
        const [userId, meetingId, amount] = [pick(users), pick(meetings), int(1, 8)];
        return { run: (k) => reward(app, { meetingId, userId, amount, idempotencyKey: k }), vary: (k) => reward(app, { meetingId, userId, amount: amount + 1, idempotencyKey: k }) };
      },
      () => {
        const [meetingId, amount] = [pick(meetings), int(1, 5)];
        return { run: (k) => transferToUnallocated(app, { meetingId, amount, idempotencyKey: k }), vary: (k) => transferToUnallocated(app, { meetingId, amount: amount + 1, idempotencyKey: k }) };
      },
      () => {
        const max = (app.db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM ledger_entries').get() as { n: number }).n;
        const entryIds = [...new Set([int(1, max + 2), int(1, max + 2)])];
        return { run: (k) => correctEntries(app, { entryIds, idempotencyKey: k }), vary: (k) => correctEntries(app, { entryIds: [...entryIds, max + 99], idempotencyKey: k }) };
      },
      () => {
        const pending = app.db.prepare("SELECT id FROM refunds WHERE status = 'requested'").all() as { id: number }[];
        const refundId = pending.length > 0 ? pick(pending).id : 999;
        const outcome = pick(['completed', 'failed'] as const);
        return { run: () => resolveRefund(app, refundId, { outcome }), vary: () => resolveRefund(app, refundId, { outcome: outcome === 'failed' ? 'completed' : 'failed' }) };
      },
      () => {
        const amount = pick([0, -4, 2.5, 1e12]);
        return { run: (k) => hold(app, { userId: pick(users), amount, idempotencyKey: k }), vary: (k) => hold(app, { userId: 'u65', amount, idempotencyKey: k }) };
      },
    ];

    // Mock refunds still pending from before the pivot, for the resolve operation above to work through.
    for (const userId of users) {
      fund(app, userId, 12);
      for (const amount of [1, 2, 3]) insertLegacyRefund(app, userId, amount);
    }

    for (let step = 0; step < 400; step += 1) {
      const before = snapshotData(app.db);
      const roll = random();
      try {
        if (roll < 0.1 && done.length > 0) {
          const previous = pick(done);
          assert.deepEqual(previous.run(previous.key), previous.result, `step ${step}: a replay must return the original result`);
          assert.deepEqual(snapshotData(app.db), before, `step ${step}: a replay must write nothing`);
          tally.replayed += 1;
        } else if (roll < 0.15 && done.length > 0) {
          const previous = pick(done);
          previous.vary(previous.key);
          assert.fail(`step ${step}: a reused key with different parameters must be refused`);
        } else {
          const op = pick(operations)();
          const k = `rnd-${step}`;
          const result = op.run(k);
          done.push({ ...op, key: k, result });
          tally.ok += 1;
        }
      } catch (error) {
        if (!(error instanceof HttpError) || !expectedCodes.has(error.code)) throw error;
        assert.deepEqual(snapshotData(app.db), before, `step ${step}: refused ${error.code} must change nothing`);
        tally.refused += 1;
      }
      const report = verifyLedger(app);
      assert.equal(report.ok, true, `step ${step}: ${report.discrepancy}`);
      const { min } = app.db.prepare('SELECT COALESCE(MIN(balance), 0) AS min FROM ledger_accounts').get() as { min: number };
      assert.ok(min >= 0, `step ${step}: negative balance ${min}`);
      const { mismatched } = app.db
        .prepare(
          `SELECT COUNT(*) AS mismatched FROM refunds r LEFT JOIN ledger_entries c ON c.corrects_entry_id = r.entry_id
           WHERE (r.status = 'failed') <> (c.id IS NOT NULL)`,
        )
        .get() as { mismatched: number };
      assert.equal(mismatched, 0, `step ${step}: a refund's state disagrees with the ledger`);
    }
    assert.ok(tally.ok >= 100 && tally.refused >= 50 && tally.replayed >= 10, `coverage: ${JSON.stringify(tally)}`);
  }));
