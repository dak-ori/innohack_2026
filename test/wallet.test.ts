import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ApiErrorBody, DemoLedgerResponse, RefundView, WalletResponse } from '../src/shared/api.ts';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { correctEntries, getBalances, hold, topup, verifyLedger } from '../src/server/services/ledger.ts';
import { getWallet, resolveRefund } from '../src/server/services/wallet.ts';
import { insertLegacyRefund, startTestServer, tokenlessUser, type TestServer } from './helpers.ts';

let server: TestServer;
before(async () => {
  server = await startTestServer();
});
after(() => server.close());

function withApp(fn: (app: AppContext) => void): void {
  const app = createIsolatedContext();
  try {
    fn(app);
  } finally {
    app.db.close();
  }
}

const isStatus = (status: number) => (e: unknown) => e instanceof HttpError && e.status === status;

// ---------- Authorization ----------

test('wallet calls without a session get 401', async () => {
  const client = server.client();
  assert.equal((await client.get('/api/users/u01/wallet')).status, 401);
});

test("another user's wallet is 403", async () => {
  const client = server.client();
  await client.login('u01');
  const res = await client.get<ApiErrorBody>('/api/users/u02/wallet');
  assert.equal(res.status, 403);
  assert.match(res.body.error.message, /본인/);
});

test('a user reads their own balances, the policy amounts and the 가입 지급 in the history', async () => {
  const client = server.client();
  await client.login('u05');
  const res = await client.get<WalletResponse>('/api/users/u05/wallet');
  assert.equal(res.status, 200);
  const { history, ...rest } = res.body.wallet;
  assert.deepEqual(rest, { available: 100, escrow: 0, escrowTokens: 10, signupGrant: 100, legacyRefunds: [] });
  assert.deepEqual(history.map((h) => [h.label, h.type, h.amount, h.availableDelta, h.escrowDelta, h.meetingId]), [
    ['가입 지급', 'topup', 100, 100, 0, null],
  ]);
});

// ---------- No charge, no refund request ----------

test('the wallet is read-only: the mock top-up and refund routes are gone', async () => {
  const client = server.client();
  await client.login('u06');
  assert.equal((await client.post('/api/users/u06/wallet/topups', { tokens: 30, method: 'easy-pay', idempotencyKey: 'u06-a' })).status, 404);
  assert.equal((await client.post('/api/users/u06/wallet/refunds', { amount: 3, idempotencyKey: 'u06-r' })).status, 404);
  assert.deepEqual(getBalances(server.app, 'u06'), { available: 100, escrow: 0 });
});

// ---------- Mock refunds recorded before the pivot ----------

test('a pending refund from before the pivot completes (완료) and resolves once', () =>
  withApp((app) => {
    const user = tokenlessUser(app, '옛환불완료');
    const seededTopups = verifyLedger(app).totals.topups; // every seeded user's 가입 지급
    topup(app, { userId: user, amount: 10, idempotencyKey: 'k1' });
    const refundId = insertLegacyRefund(app, user, 4);
    assert.equal(getBalances(app, user).available, 6);

    const done = resolveRefund(app, refundId, { outcome: 'completed' });
    assert.equal(done.status, 'completed');
    assert.ok(done.resolvedAt);
    assert.deepEqual(resolveRefund(app, refundId, { outcome: 'completed' }), done, 'repeating the same outcome is a no-op');
    assert.throws(() => resolveRefund(app, refundId, { outcome: 'failed' }), isStatus(409));
    assert.equal(getBalances(app, user).available, 6);
    const report = verifyLedger(app);
    assert.equal(report.ok, true);
    assert.deepEqual([report.totals.topups, report.totals.refunds], [seededTopups + 10, 4]);
  }));

test('a failed refund returns the tokens, shows 실패 and can never become 완료', () =>
  withApp((app) => {
    const user = tokenlessUser(app, '옛환불실패');
    topup(app, { userId: user, amount: 10, idempotencyKey: 'k1' });
    const refundId = insertLegacyRefund(app, user, 10);
    assert.equal(getBalances(app, user).available, 0);
    const refundEntry = getWallet(app, user).history[0];
    assert.equal(refundEntry?.type, 'refund');
    assert.throws(
      () => correctEntries(app, { entryIds: [refundEntry?.id ?? 0], idempotencyKey: 'c1' }),
      isStatus(400),
      'only the refund processor may return refunded tokens',
    );
    const failed = resolveRefund(app, refundId, { outcome: 'failed' });
    assert.equal(failed.status, 'failed');
    assert.equal(getBalances(app, user).available, 10);
    assert.throws(() => resolveRefund(app, refundId, { outcome: 'completed' }), isStatus(409));

    const wallet = getWallet(app, user);
    assert.deepEqual(
      wallet.legacyRefunds.map((r) => r.status),
      ['failed'],
    );
    assert.deepEqual(
      wallet.history.map((h) => [h.label, h.type, h.availableDelta]),
      [
        ['정정', 'correction', 10],
        ['이전 모의 환불', 'refund', -10],
        ['이전 모의 충전', 'topup', 10],
      ],
    );
    const report = verifyLedger(app);
    assert.equal(report.ok, true);
    assert.equal(report.totals.refunds, 0);
  }));

test('resolving an unknown refund is 404 and an unknown outcome is 400', () =>
  withApp((app) => {
    assert.throws(() => resolveRefund(app, 99, { outcome: 'completed' }), isStatus(404));
    const user = tokenlessUser(app, '옛환불검증');
    topup(app, { userId: user, amount: 5, idempotencyKey: 'k1' });
    const refundId = insertLegacyRefund(app, user, 5);
    assert.throws(() => resolveRefund(app, refundId, { outcome: 'done' }), isStatus(400));
  }));

// ---------- History and the control panel ----------

test('history is newest first with labels, per-balance changes and the related meeting', () =>
  withApp((app) => {
    hold(app, { userId: 'u01', amount: 10, meetingId: 'm7', idempotencyKey: 'k2' });
    const { history } = getWallet(app, 'u01');
    assert.deepEqual(
      history.map((h) => [h.label, h.type, h.availableDelta, h.escrowDelta, h.meetingId]),
      [
        ['예치', 'hold', -10, 10, 'm7'],
        ['가입 지급', 'topup', 100, 0, null],
      ],
    );
    assert.deepEqual(getBalances(app, 'u01'), { available: 90, escrow: 10 });
    assert.throws(() => getWallet(app, 'nobody'), isStatus(404));
  }));

test('the control panel shows the ledger verification and 미배분, and resolves a refund still pending from before the pivot', async () => {
  const refundId = insertLegacyRefund(server.app, 'u03', 2);

  const panel = await server.client().get<DemoLedgerResponse>('/api/demo/ledger');
  assert.equal(panel.status, 200);
  assert.equal(panel.body.verification.ok, true);
  assert.equal(panel.body.verification.totals.unallocated, 0);
  assert.ok(panel.body.pendingRefunds.some((r) => r.id === refundId && r.nickname === '창원직관하나'));

  const resolved = await server
    .client()
    .post<DemoLedgerResponse & { refund: RefundView }>(`/api/demo/refunds/${refundId}/resolve`, { outcome: 'failed' });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.refund.status, 'failed');
  assert.ok(!resolved.body.pendingRefunds.some((r) => r.id === refundId));
  assert.equal(getBalances(server.app, 'u03').available, 100);
});

test('control-panel ledger endpoints are refused when demo mode is off', async () => {
  const off = await startTestServer({ demoMode: false });
  try {
    assert.equal((await off.client().get('/api/demo/ledger')).status, 403);
    assert.equal((await off.client().post('/api/demo/refunds/1/resolve', { outcome: 'completed' })).status, 403);
  } finally {
    await off.close();
  }
});
