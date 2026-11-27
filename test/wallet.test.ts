import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ApiErrorBody, DemoLedgerResponse, RefundResponse, RefundView, TopUpResponse, WalletResponse } from '../src/shared/api.ts';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { snapshotData } from '../src/server/db.ts';
import { HttpError } from '../src/server/http/errors.ts';
import { correctEntries, forfeit, getBalances, hold, reward, topup, verifyLedger } from '../src/server/services/ledger.ts';
import { getWallet, refundableAmount, requestRefund, resolveRefund } from '../src/server/services/wallet.ts';
import { startTestServer, type TestServer } from './helpers.ts';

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

// ---------- R6: authorization ----------

test('wallet calls without a session get 401', async () => {
  const client = server.client();
  assert.equal((await client.get('/api/users/u01/wallet')).status, 401);
  assert.equal((await client.post('/api/users/u01/wallet/topups', { tokens: 10, method: 'card', idempotencyKey: 'x' })).status, 401);
  assert.equal((await client.post('/api/users/u01/wallet/refunds', { amount: 1, idempotencyKey: 'x' })).status, 401);
});

test("another user's wallet is 403 for reading, top-up and refund", async () => {
  const client = server.client();
  await client.login('u01');
  assert.equal((await client.get('/api/users/u02/wallet')).status, 403);
  assert.equal((await client.post('/api/users/u02/wallet/topups', { tokens: 10, method: 'card', idempotencyKey: 'x' })).status, 403);
  assert.equal((await client.post('/api/users/u02/wallet/refunds', { amount: 1, idempotencyKey: 'x' })).status, 403);
  assert.deepEqual(getBalances(server.app, 'u02'), { available: 0, escrow: 0 });
});

test('a user reads their own balances, packages and history', async () => {
  const client = server.client();
  await client.login('u05');
  const res = await client.get<WalletResponse>('/api/users/u05/wallet');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.wallet.packages, [
    { tokens: 10, priceKrw: 10_000 },
    { tokens: 30, priceKrw: 30_000 },
    { tokens: 50, priceKrw: 50_000 },
  ]);
  assert.equal(res.body.wallet.tokenPriceKrw, 1000);
  assert.deepEqual([res.body.wallet.available, res.body.wallet.escrow, res.body.wallet.history.length], [0, 0, 0]);
});

// ---------- R4 + R2 over HTTP: mock top-up and idempotency ----------

test('mock top-up credits a package; packages and payment methods are validated', async () => {
  const client = server.client();
  await client.login('u06');
  const ok = await client.post<TopUpResponse>('/api/users/u06/wallet/topups', { tokens: 30, method: 'easy-pay', idempotencyKey: 'u06-a' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.wallet.available, 30);
  assert.equal(ok.body.result.entries[0]?.type, 'topup');

  const badPackage = await client.post<ApiErrorBody>('/api/users/u06/wallet/topups', { tokens: 20, method: 'card', idempotencyKey: 'u06-b' });
  assert.equal(badPackage.status, 400);
  assert.ok(badPackage.body.error.fields?.tokens);
  const badMethod = await client.post<ApiErrorBody>('/api/users/u06/wallet/topups', { tokens: 10, method: 'bank', idempotencyKey: 'u06-c' });
  assert.equal(badMethod.status, 400);
  assert.ok(badMethod.body.error.fields?.method);
  assert.equal(getBalances(server.app, 'u06').available, 30);
});

test('five concurrent top-ups with one key write exactly one entry and return the same result', async () => {
  const client = server.client();
  await client.login('u07');
  const body = { tokens: 10, method: 'card', idempotencyKey: 'u07-concurrent' };
  const responses = await Promise.all(Array.from({ length: 5 }, () => client.post<TopUpResponse>('/api/users/u07/wallet/topups', body)));
  for (const res of responses) {
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.result, responses[0]?.body.result);
  }
  const wallet = (await client.get<WalletResponse>('/api/users/u07/wallet')).body.wallet;
  assert.equal(wallet.history.length, 1);
  assert.equal(wallet.available, 10);
});

test('the same top-up key with a different package or method is 409 and changes nothing', async () => {
  const client = server.client();
  await client.login('u08');
  await client.post('/api/users/u08/wallet/topups', { tokens: 10, method: 'card', idempotencyKey: 'u08-k' });
  const before = snapshotData(server.app.db);
  const otherPackage = await client.post<ApiErrorBody>('/api/users/u08/wallet/topups', { tokens: 50, method: 'card', idempotencyKey: 'u08-k' });
  assert.equal(otherPackage.status, 409);
  assert.equal(otherPackage.body.error.code, 'idempotency_conflict');
  const otherMethod = await client.post('/api/users/u08/wallet/topups', { tokens: 10, method: 'easy-pay', idempotencyKey: 'u08-k' });
  assert.equal(otherMethod.status, 409);
  assert.deepEqual(snapshotData(server.app.db), before);
});

// ---------- R5: refunds ----------

test('refundable is min(available, top-ups − refunds − forfeits): reward tokens are not refundable', () =>
  withApp((app) => {
    topup(app, { userId: 'u01', amount: 10, idempotencyKey: 'k1' });
    topup(app, { userId: 'u02', amount: 6, idempotencyKey: 'k2' });
    hold(app, { userId: 'u02', amount: 6, meetingId: 'm1', idempotencyKey: 'k3' });
    forfeit(app, { userId: 'u02', meetingId: 'm1', amount: 6, idempotencyKey: 'k4' });
    reward(app, { meetingId: 'm1', userId: 'u01', amount: 5, idempotencyKey: 'k5' });
    assert.equal(getBalances(app, 'u01').available, 15);
    assert.equal(refundableAmount(app, 'u01'), 10, 'the 5 reward tokens are excluded');
    assert.equal(refundableAmount(app, 'u02'), 0);

    hold(app, { userId: 'u01', amount: 8, idempotencyKey: 'k6' });
    assert.equal(refundableAmount(app, 'u01'), 7, 'limited by the available balance');

    const before = snapshotData(app.db);
    assert.throws(
      () => requestRefund(app, 'u01', { amount: 8, idempotencyKey: 'r1' }),
      (e) => e instanceof HttpError && e.code === 'validation' && /최대 7토큰/.test(e.fields?.amount ?? ''),
    );
    assert.deepEqual(snapshotData(app.db), before);
  }));

test('a refund debits at request (요청됨) and then completes (완료)', () =>
  withApp((app) => {
    const seededTopups = verifyLedger(app).totals.topups; // the seed tops up the waiting pool's virtual users
    topup(app, { userId: 'u01', amount: 10, idempotencyKey: 'k1' });
    const refund = requestRefund(app, 'u01', { amount: 4, idempotencyKey: 'r1' });
    assert.equal(refund.status, 'requested');
    assert.equal(getBalances(app, 'u01').available, 6);
    assert.equal(refundableAmount(app, 'u01'), 6);

    const done = resolveRefund(app, refund.id, { outcome: 'completed' });
    assert.equal(done.status, 'completed');
    assert.ok(done.resolvedAt);
    assert.deepEqual(resolveRefund(app, refund.id, { outcome: 'completed' }), done, 'repeating the same outcome is a no-op');
    assert.throws(() => resolveRefund(app, refund.id, { outcome: 'failed' }), isStatus(409));
    assert.equal(getBalances(app, 'u01').available, 6);
    const report = verifyLedger(app);
    assert.equal(report.ok, true);
    assert.deepEqual([report.totals.topups, report.totals.refunds], [seededTopups + 10, 4]);
  }));

test('a failed refund returns the tokens, shows 실패 and can never become 완료', () =>
  withApp((app) => {
    topup(app, { userId: 'u01', amount: 10, idempotencyKey: 'k1' });
    const refund = requestRefund(app, 'u01', { amount: 10, idempotencyKey: 'r1' });
    assert.equal(getBalances(app, 'u01').available, 0);
    const refundEntry = getWallet(app, 'u01').history[0];
    assert.equal(refundEntry?.type, 'refund');
    assert.throws(
      () => correctEntries(app, { entryIds: [refundEntry?.id ?? 0], idempotencyKey: 'c1' }),
      isStatus(400),
      'only the refund processor may return refunded tokens',
    );
    const failed = resolveRefund(app, refund.id, { outcome: 'failed' });
    assert.equal(failed.status, 'failed');
    assert.equal(getBalances(app, 'u01').available, 10);
    assert.equal(refundableAmount(app, 'u01'), 10, 'a failed refund no longer counts against the limit');
    assert.throws(() => resolveRefund(app, refund.id, { outcome: 'completed' }), isStatus(409));

    const wallet = getWallet(app, 'u01');
    assert.deepEqual(
      wallet.refunds.map((r) => r.status),
      ['failed'],
    );
    assert.deepEqual(
      wallet.history.map((h) => [h.type, h.availableDelta]),
      [
        ['correction', 10],
        ['refund', -10],
        ['topup', 10],
      ],
    );
    const report = verifyLedger(app);
    assert.equal(report.ok, true);
    assert.equal(report.totals.refunds, 0);
  }));

test('resolving an unknown refund is 404 and an unknown outcome is 400', () =>
  withApp((app) => {
    assert.throws(() => resolveRefund(app, 99, { outcome: 'completed' }), isStatus(404));
    topup(app, { userId: 'u01', amount: 5, idempotencyKey: 'k1' });
    const refund = requestRefund(app, 'u01', { amount: 5, idempotencyKey: 'r1' });
    assert.throws(() => resolveRefund(app, refund.id, { outcome: 'done' }), isStatus(400));
  }));

test('refund over HTTP debits and lists the request as requested', async () => {
  const client = server.client();
  await client.login('u04');
  await client.post('/api/users/u04/wallet/topups', { tokens: 10, method: 'card', idempotencyKey: 'u04-t' });
  const res = await client.post<RefundResponse>('/api/users/u04/wallet/refunds', { amount: 3, idempotencyKey: 'u04-r' });
  assert.equal(res.status, 200);
  assert.equal(res.body.refund.status, 'requested');
  assert.equal(res.body.wallet.available, 7);
  assert.deepEqual(
    res.body.wallet.refunds.map((r) => r.status),
    ['requested'],
  );
  const tooMuch = await client.post<ApiErrorBody>('/api/users/u04/wallet/refunds', { amount: 8, idempotencyKey: 'u04-r2' });
  assert.equal(tooMuch.status, 400);
});

// ---------- R7 data, R8 control panel ----------

test('history is newest first with per-balance changes and the related meeting', () =>
  withApp((app) => {
    topup(app, { userId: 'u01', amount: 20, idempotencyKey: 'k1' });
    hold(app, { userId: 'u01', amount: 6, meetingId: 'm7', idempotencyKey: 'k2' });
    const { history } = getWallet(app, 'u01');
    assert.deepEqual(
      history.map((h) => [h.type, h.availableDelta, h.escrowDelta, h.meetingId]),
      [
        ['hold', -6, 6, 'm7'],
        ['topup', 20, 0, null],
      ],
    );
  }));

test('the control panel shows the ledger verification and 미배분, and resolves pending refunds', async () => {
  const client = server.client();
  await client.login('u03');
  await client.post('/api/users/u03/wallet/topups', { tokens: 10, method: 'card', idempotencyKey: 'u03-t' });
  const refund = (await client.post<RefundResponse>('/api/users/u03/wallet/refunds', { amount: 2, idempotencyKey: 'u03-r' })).body.refund;

  const panel = await server.client().get<DemoLedgerResponse>('/api/demo/ledger');
  assert.equal(panel.status, 200);
  assert.equal(panel.body.verification.ok, true);
  assert.equal(panel.body.verification.totals.unallocated, 0);
  assert.ok(panel.body.pendingRefunds.some((r) => r.id === refund.id && r.nickname.length > 0));

  const resolved = await server
    .client()
    .post<DemoLedgerResponse & { refund: RefundView }>(`/api/demo/refunds/${refund.id}/resolve`, { outcome: 'failed' });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.refund.status, 'failed');
  assert.ok(!resolved.body.pendingRefunds.some((r) => r.id === refund.id));
  assert.equal(getBalances(server.app, 'u03').available, 10);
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
