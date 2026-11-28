// Wallet (지갑): the user's view of the demo-token ledger, and the two ways demo tokens are granted —
// 가입 지급 (once per new account) and 관리자 재지급 (an operator's explicit grant, DEMO_MODE only).
// Demo tokens are not money: nothing is charged, priced or refunded, and no account is ever topped
// up automatically. Mock refunds recorded before the pivot can still be resolved from the control panel.
import {
  ledgerEntryTypeLabel,
  tokenGrantKindLabel,
  type LedgerEntryType,
  type RefundStatus,
  type TokenGrantKind,
} from '../../shared/domain.ts';
import type {
  DemoLedgerResponse,
  LedgerEntry,
  RefundView,
  TokenGrantInput,
  TokenGrantResponse,
  TokenGrantsResponse,
  TokenGrantView,
  WalletHistoryItem,
  WalletView,
} from '../../shared/api.ts';
import type { AppContext } from '../context.ts';
import { requireDemoMode } from '../http/demo-mode.ts';
import { HttpError, notFound, validationError } from '../http/errors.ts';
import {
  accountId,
  getBalances,
  listUserEntries,
  runOperation,
  topupMovement,
  validateAmount,
  validateKey,
  verifyLedger,
  type Movement,
} from './ledger.ts';

const userExists = (app: AppContext, userId: string): boolean =>
  app.db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId) !== undefined;

// ---------- Grants ----------

interface GrantRow {
  id: number;
  user_id: string;
  nickname: string;
  kind: TokenGrantKind;
  amount: number;
  reason: string;
  operator_id: string | null;
  created_at: string;
}

const GRANT_SELECT = `SELECT g.id, g.user_id, u.nickname, g.kind, g.amount, g.reason, g.operator_id, g.created_at
  FROM token_grants g JOIN users u ON u.id = g.user_id`;

const toGrant = (row: GrantRow): TokenGrantView => ({
  id: row.id,
  userId: row.user_id,
  nickname: row.nickname,
  kind: row.kind,
  amount: row.amount,
  reason: row.reason,
  operatorId: row.operator_id,
  createdAt: row.created_at,
});

type Post = (movements: Movement[]) => LedgerEntry[];

/** Credits the tokens and records why, inside the caller's ledger operation. */
function recordGrant(
  app: AppContext,
  post: Post,
  grant: { userId: string; kind: TokenGrantKind; amount: number; reason: string; operatorId: string | null },
): TokenGrantView {
  const [entry] = post([topupMovement(grant.userId, grant.amount)]);
  if (!entry) throw new Error('ledger post returned no grant entry');
  const { id } = app.db
    .prepare(
      `INSERT INTO token_grants (user_id, kind, amount, reason, operator_id, entry_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(grant.userId, grant.kind, grant.amount, grant.reason, grant.operatorId, entry.id, entry.createdAt) as { id: number };
  return toGrant(app.db.prepare(`${GRANT_SELECT} WHERE g.id = ?`).get(id) as unknown as GrantRow);
}

/** Reason recorded with a 가입 지급. */
const SIGNUP_REASON = '신규 가입';

/**
 * 가입 지급: the policy's sign-up tokens, once per account for good. The key is the account itself,
 * so a repeated call — another login, a restart on the same database, a later change of the policy
 * amount — returns the original grant and moves nothing. Only `registerUser` calls this: accounts
 * that existed before are never granted tokens automatically.
 */
export function grantSignupTokens(app: AppContext, userId: string): TokenGrantView {
  return runOperation(app, {
    name: 'grant-signup',
    key: `grant:signup:${userId}`,
    params: { userId },
    execute: (post) =>
      recordGrant(app, post, {
        userId,
        kind: 'signup',
        amount: app.policy.tokens.signupGrant,
        reason: SIGNUP_REASON,
        operatorId: null,
      }),
  });
}

/** Longest 사유 of a 관리자 재지급, in characters. */
export const GRANT_REASON_MAX = 200;

function validateGrantInput(app: AppContext, input: unknown): TokenGrantInput {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  /** Runs one of the ledger's validators, keeping its field error so every problem is reported together. */
  const collect = <T>(validate: () => T): T | undefined => {
    try {
      return validate();
    } catch (error) {
      if (!(error instanceof HttpError) || !error.fields) throw error;
      Object.assign(fields, error.fields);
      return undefined;
    }
  };
  const userId = typeof raw.userId === 'string' ? raw.userId : '';
  if (userId === '') fields.userId = '지급 대상을 선택해 주세요.';
  else if (!userExists(app, userId)) fields.userId = '지급 대상 사용자를 찾을 수 없습니다.';
  const amount = collect(() => validateAmount(raw.amount));
  const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
  const reasonLength = [...reason].length;
  if (reasonLength < 1 || reasonLength > GRANT_REASON_MAX) fields.reason = `지급 사유를 1~${GRANT_REASON_MAX}자로 입력해 주세요.`;
  const idempotencyKey = collect(() => validateKey(raw.idempotencyKey));
  if (amount === undefined || idempotencyKey === undefined || Object.keys(fields).length > 0) throw validationError(fields);
  return { userId, amount, reason, idempotencyKey };
}

/**
 * 관리자 재지급: an operator's explicit grant of demo tokens to one user, recorded with the
 * 처리자, the 사유 and the demo-clock time. One ledger operation per request key: the same request
 * sent again returns the original result and grants nothing more, a new key is a new grant, and
 * the same key with other values is 409. It moves tokens only — a 노쇼 penalty or a 매칭 제한 of
 * the recipient stays exactly as it was, and no waiting request is resumed on the user's behalf.
 */
export function grantTokensByOperator(app: AppContext, operatorId: string, input: unknown): TokenGrantResponse {
  requireDemoMode(app);
  if (!userExists(app, operatorId)) throw notFound('처리자 계정을 찾을 수 없습니다.');
  const { userId, amount, reason, idempotencyKey } = validateGrantInput(app, input);
  return runOperation(app, {
    name: 'grant-admin',
    key: `grant:admin:${idempotencyKey}`,
    params: { userId, amount, reason, operatorId },
    execute: (post) => {
      const grant = recordGrant(app, post, { userId, kind: 'admin', amount, reason, operatorId });
      return { grant, balances: getBalances(app, userId) };
    },
  });
}

/** Operator view: the form's default amount (never granted by itself) and every recorded grant, newest first. */
export function listTokenGrants(app: AppContext): TokenGrantsResponse {
  const rows = app.db.prepare(`${GRANT_SELECT} ORDER BY g.id DESC`).all() as unknown as GrantRow[];
  return { defaultAmount: app.policy.tokens.adminGrantDefault, grants: rows.map(toGrant) };
}

// ---------- Wallet view ----------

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

/** A credit from outside the ledger with no grant behind it: a mock charge made before the pivot. */
const LEGACY_TOPUP_LABEL = '이전 모의 충전';

const historyLabel = (type: LedgerEntryType, grantKind: TokenGrantKind | undefined): string =>
  type === 'topup' ? (grantKind ? tokenGrantKindLabel(grantKind) : LEGACY_TOPUP_LABEL) : ledgerEntryTypeLabel(type);

/** Balances, the policy's escrow and sign-up amounts, and the user's history exactly as recorded, newest first. */
export function getWallet(app: AppContext, userId: string): WalletView {
  if (!userExists(app, userId)) throw notFound('사용자를 찾을 수 없습니다.');
  const availableId = accountId({ kind: 'available', userId });
  const escrowId = accountId({ kind: 'escrow', userId });
  const delta = (id: string, from: string | null, to: string | null, amount: number) =>
    (to === id ? amount : 0) - (from === id ? amount : 0);
  const grantKinds = new Map(
    (
      app.db.prepare('SELECT entry_id, kind FROM token_grants WHERE user_id = ?').all(userId) as unknown as {
        entry_id: number;
        kind: TokenGrantKind;
      }[]
    ).map((g) => [g.entry_id, g.kind]),
  );
  const history = listUserEntries(app, userId).map(
    (e): WalletHistoryItem => ({
      id: e.id,
      type: e.type,
      label: historyLabel(e.type, grantKinds.get(e.id)),
      amount: e.amount,
      availableDelta: delta(availableId, e.from, e.to, e.amount),
      escrowDelta: delta(escrowId, e.from, e.to, e.amount),
      meetingId: e.meetingId,
      createdAt: e.createdAt,
    }),
  );
  const legacyRefunds = (
    app.db.prepare(`SELECT ${REFUND_COLUMNS} FROM refunds WHERE user_id = ? ORDER BY id DESC`).all(userId) as unknown as RefundRow[]
  ).map(toRefund);
  return {
    ...getBalances(app, userId),
    escrowTokens: app.policy.tokens.escrow,
    signupGrant: app.policy.tokens.signupGrant,
    history,
    legacyRefunds,
  };
}

// ---------- Mock refunds from before the pivot ----------

/**
 * The outcome of a mock refund that was requested before the pivot and is still pending (no new
 * refund can be requested). `completed` closes it; `failed` returns the tokens with a correction
 * of the refund entry. A refund resolves once: the natural idempotency key makes a repeat of the
 * same outcome a no-op and a different outcome a 409.
 */
export function resolveRefund(app: AppContext, refundId: number, input: unknown): RefundView {
  const outcome = (input as { outcome?: unknown } | null | undefined)?.outcome;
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

/** Control panel: ledger verification and the mock refunds from before the pivot that still wait for an outcome. */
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
