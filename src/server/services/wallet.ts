// Wallet (지갑): the user's view of the ledger, mock top-up (모의 충전, FR-02) and mock refund
// (모의 환불). No payment or refund service is contacted; the token ledger itself is real.
import { isPaymentMethod, type RefundStatus } from '../../shared/domain.ts';
import type { DemoLedgerResponse, LedgerResult, RefundView, WalletHistoryItem, WalletView } from '../../shared/api.ts';
import type { AppContext } from '../context.ts';
import { HttpError, notFound, validationError } from '../http/errors.ts';
import { POLICY } from '../policy.ts';
import { getUser } from './users.ts';
import {
  accountId,
  getBalances,
  listUserEntries,
  netByType,
  runOperation,
  topupMovement,
  validateAmount,
  validateKey,
  verifyLedger,
} from './ledger.ts';

/** Tokens a user may refund: min(available, top-ups − refunds − forfeits). Rewards are never refundable. */
export function refundableAmount(app: AppContext, userId: string): number {
  const { available } = getBalances(app, userId);
  const net = netByType(app, userId);
  return Math.max(0, Math.min(available, net.topup - net.refund - net.forfeit));
}

interface RefundRow {
  id: number;
  user_id: string;
  amount: number;
  status: RefundStatus;
  requested_at: string;
  resolved_at: string | null;
}

const REFUND_COLUMNS = 'id, user_id, amount, status, requested_at, resolved_at';

const toRefund = (row: RefundRow): RefundView => ({
  id: row.id,
  userId: row.user_id,
  amount: row.amount,
  status: row.status,
  requestedAt: row.requested_at,
  resolvedAt: row.resolved_at,
});

function findRefund(app: AppContext, refundId: number): RefundView | null {
  const row = app.db.prepare(`SELECT ${REFUND_COLUMNS} FROM refunds WHERE id = ?`).get(refundId) as RefundRow | undefined;
  return row ? toRefund(row) : null;
}

export function getWallet(app: AppContext, userId: string): WalletView {
  getUser(app, userId);
  const availableId = accountId({ kind: 'available', userId });
  const escrowId = accountId({ kind: 'escrow', userId });
  const delta = (id: string, from: string | null, to: string | null, amount: number) =>
    (to === id ? amount : 0) - (from === id ? amount : 0);
  const history = listUserEntries(app, userId).map(
    (e): WalletHistoryItem => ({
      id: e.id,
      type: e.type,
      amount: e.amount,
      availableDelta: delta(availableId, e.from, e.to, e.amount),
      escrowDelta: delta(escrowId, e.from, e.to, e.amount),
      meetingId: e.meetingId,
      createdAt: e.createdAt,
    }),
  );
  const refunds = (
    app.db.prepare(`SELECT ${REFUND_COLUMNS} FROM refunds WHERE user_id = ? ORDER BY id DESC`).all(userId) as unknown as RefundRow[]
  ).map(toRefund);
  return {
    ...getBalances(app, userId),
    refundable: refundableAmount(app, userId),
    tokenPriceKrw: POLICY.tokenPriceKrw,
    packages: POLICY.topupPackages.map((tokens) => ({ tokens, priceKrw: tokens * POLICY.tokenPriceKrw })),
    history,
    refunds,
  };
}

const record = (input: unknown): Record<string, unknown> =>
  (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;

/** Client keys are scoped per user, so one user's key never collides with another's. */
const walletKey = (userId: string, operation: string, clientKey: unknown) => `wallet:${userId}:${operation}:${validateKey(clientKey)}`;

/** 모의 충전: credits a package after the user confirms the mock payment sheet. Nothing is charged. */
export function mockTopUp(app: AppContext, userId: string, input: unknown): LedgerResult {
  const raw = record(input);
  const tokens = raw.tokens;
  if (typeof tokens !== 'number' || !(POLICY.topupPackages as readonly number[]).includes(tokens)) {
    throw validationError({ tokens: `충전 상품(${POLICY.topupPackages.join('·')}토큰) 중 하나를 선택해 주세요.` });
  }
  if (!isPaymentMethod(raw.method)) throw validationError({ method: '결제 수단을 선택해 주세요.' });
  const method = raw.method;
  const key = walletKey(userId, 'topup', raw.idempotencyKey);
  getUser(app, userId);
  return runOperation(app, {
    name: 'mock-topup',
    key,
    params: { userId, tokens, method },
    execute: (post) => ({ entries: post([topupMovement(userId, tokens)]) }),
  });
}

/** 모의 환불 request: debits the tokens now (state 요청됨); the mock processor resolves it later. */
export function requestRefund(app: AppContext, userId: string, input: unknown): RefundView {
  const raw = record(input);
  const amount = validateAmount(raw.amount);
  const key = walletKey(userId, 'refund', raw.idempotencyKey);
  getUser(app, userId);
  return runOperation(app, {
    name: 'refund-request',
    key,
    params: { userId, amount },
    execute: (post) => {
      const refundable = refundableAmount(app, userId);
      if (amount > refundable) {
        throw validationError({ amount: `환불 가능한 토큰은 최대 ${refundable}토큰입니다. (보상으로 받은 토큰은 환불되지 않습니다)` });
      }
      const [entry] = post([{ type: 'refund', amount, from: { kind: 'available', userId }, to: null, userId, meetingId: null }]);
      if (!entry) throw new Error('ledger post returned no refund entry');
      const row = app.db
        .prepare(
          `INSERT INTO refunds (user_id, amount, status, entry_id, requested_at) VALUES (?, ?, 'requested', ?, ?) RETURNING ${REFUND_COLUMNS}`,
        )
        .get(userId, amount, entry.id, app.clock.now().toISOString()) as unknown as RefundRow;
      return toRefund(row);
    },
  });
}

/**
 * The mock refund processor's outcome. `completed` closes the request; `failed` returns the
 * tokens with a correction of the refund entry. A refund resolves once: the natural idempotency
 * key makes a repeat of the same outcome a no-op and a different outcome a 409.
 */
export function resolveRefund(app: AppContext, refundId: number, input: unknown): RefundView {
  const outcome = record(input).outcome;
  if (outcome !== 'completed' && outcome !== 'failed') {
    throw validationError({ outcome: '처리 결과(완료 또는 실패)를 선택해 주세요.' });
  }
  if (!findRefund(app, refundId)) throw notFound('환불 요청을 찾을 수 없습니다.');
  return runOperation(app, {
    name: 'refund-resolve',
    key: `refund:${refundId}:resolve`,
    params: { refundId, outcome },
    execute: (post) => {
      const row = app.db.prepare('SELECT user_id, amount, status, entry_id FROM refunds WHERE id = ?').get(refundId) as {
        user_id: string;
        amount: number;
        status: RefundStatus;
        entry_id: number;
      };
      if (row.status !== 'requested') throw new HttpError(409, 'refund_resolved', '이미 처리된 환불 요청입니다.');
      const now = app.clock.now().toISOString();
      if (outcome === 'failed') {
        const [correction] = post([
          {
            type: 'correction',
            amount: row.amount,
            from: null,
            to: { kind: 'available', userId: row.user_id },
            userId: row.user_id,
            meetingId: null,
            correctsEntryId: row.entry_id,
          },
        ]);
        if (!correction) throw new Error('ledger post returned no correction entry');
        app.db
          .prepare("UPDATE refunds SET status = 'failed', correction_entry_id = ?, resolved_at = ? WHERE id = ?")
          .run(correction.id, now, refundId);
      } else {
        app.db.prepare("UPDATE refunds SET status = 'completed', resolved_at = ? WHERE id = ?").run(now, refundId);
      }
      return findRefund(app, refundId) as RefundView;
    },
  });
}

/** Control panel: ledger verification and refunds waiting for the mock processor. */
export function demoLedger(app: AppContext): DemoLedgerResponse {
  const rows = app.db
    .prepare(
      `SELECT r.id, r.user_id, r.amount, r.status, r.requested_at, r.resolved_at, u.nickname
       FROM refunds r JOIN users u ON u.id = r.user_id WHERE r.status = 'requested' ORDER BY r.id`,
    )
    .all() as unknown as (RefundRow & { nickname: string })[];
  return {
    verification: verifyLedger(app),
    pendingRefunds: rows.map((r) => ({ ...toRefund(r), nickname: r.nickname })),
  };
}
