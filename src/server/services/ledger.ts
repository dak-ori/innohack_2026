// Token ledger (NFR-01). Every balance change is an append-only entry written in the same
// transaction as the balances it moves, under an idempotency key. Later tasks call the
// primitives below for escrow and settlement; nothing else writes the ledger tables.
import type { LedgerEntry, LedgerResult, LedgerVerification } from '../../shared/api.ts';
import type { LedgerEntryType } from '../../shared/domain.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { HttpError, notFound, validationError } from '../http/errors.ts';

export type AccountKind = 'available' | 'escrow' | 'pool' | 'unallocated';

/** A user's 사용 가능 or 예치 중 balance, a meeting pool, or the 미배분 system account. */
export type AccountRef =
  | { kind: 'available' | 'escrow'; userId: string }
  | { kind: 'pool'; meetingId: string }
  | { kind: 'unallocated' };

export const UNALLOCATED_ACCOUNT = 'system:unallocated';

export function accountId(ref: AccountRef): string {
  switch (ref.kind) {
    case 'available':
    case 'escrow':
      return `user:${ref.userId}:${ref.kind}`;
    case 'pool':
      return `pool:${ref.meetingId}`;
    case 'unallocated':
      return UNALLOCATED_ACCOUNT;
  }
}

const ACCOUNT_LABELS: Record<AccountKind, string> = {
  available: '사용 가능',
  escrow: '예치 중',
  pool: '모임 풀',
  unallocated: '미배분',
};

export interface Shortfall {
  account: string;
  kind: AccountKind;
  userId: string | null;
  meetingId: string | null;
  balance: number;
  required: number;
  missing: number;
}

/** An operation would make a balance negative. Nothing was written. */
export class InsufficientBalanceError extends HttpError {
  readonly shortfalls: readonly Shortfall[];

  constructor(shortfalls: Shortfall[]) {
    const detail = shortfalls
      .map((s) => `${s.userId ?? s.meetingId ?? '시스템'} ${ACCOUNT_LABELS[s.kind]} ${s.missing}토큰 부족`)
      .join(', ');
    super(422, 'insufficient_balance', `토큰이 부족합니다: ${detail}`);
    this.name = 'InsufficientBalanceError';
    this.shortfalls = shortfalls;
  }
}

export const idempotencyConflict = () =>
  new HttpError(409, 'idempotency_conflict', '같은 요청 키가 다른 내용의 요청에 이미 사용되었습니다.');

/** One balance movement; `null` is outside the ledger. */
export interface Movement {
  type: LedgerEntryType;
  amount: number;
  from: AccountRef | null;
  to: AccountRef | null;
  userId: string | null;
  meetingId: string | null;
  correctsEntryId?: number;
}

export interface Operation<R> {
  /** Operation name; a key reused for another operation is a conflict. */
  name: string;
  key: string;
  /** Normalized parameters (fixed key order). A replay must carry identical parameters. */
  params: Record<string, unknown>;
  /** Runs inside the transaction; `post` writes movements and their balances. Returns a JSON value. */
  execute(post: (movements: Movement[]) => LedgerEntry[]): R;
}

/**
 * Runs a balance-changing operation exactly once per idempotency key, in one transaction.
 * A repeated key with the same operation and parameters returns the stored original result and
 * writes nothing; with anything different it is refused with 409. A failed operation stores nothing.
 * Only ledger-owning services (this module, wallet.ts) call this.
 */
export function runOperation<R>(app: AppContext, op: Operation<R>): R {
  const params = JSON.stringify(op.params);
  return transaction(app.db, () => {
    const existing = app.db
      .prepare('SELECT operation, params, result FROM idempotency_keys WHERE key = ?')
      .get(op.key) as { operation: string; params: string; result: string } | undefined;
    if (existing) {
      if (existing.operation !== op.name || existing.params !== params) throw idempotencyConflict();
      return JSON.parse(existing.result) as R;
    }
    const result = op.execute((movements) => post(app, op.key, movements));
    app.db
      .prepare('INSERT INTO idempotency_keys (key, operation, params, result, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(op.key, op.name, params, JSON.stringify(result), app.clock.now().toISOString());
    return result;
  });
}

interface EntryRow {
  id: number;
  type: LedgerEntryType;
  amount: number;
  from_account: string | null;
  to_account: string | null;
  user_id: string | null;
  meeting_id: string | null;
  corrects_entry_id: number | null;
  created_at: string;
}

const ENTRY_COLUMNS = 'id, type, amount, from_account, to_account, user_id, meeting_id, corrects_entry_id, created_at';

const toEntry = (row: EntryRow): LedgerEntry => ({
  id: row.id,
  type: row.type,
  amount: row.amount,
  from: row.from_account,
  to: row.to_account,
  userId: row.user_id,
  meetingId: row.meeting_id,
  correctsEntryId: row.corrects_entry_id,
  createdAt: row.created_at,
});

function readBalance(app: AppContext, id: string): number {
  const row = app.db.prepare('SELECT balance FROM ledger_accounts WHERE id = ?').get(id) as { balance: number } | undefined;
  return row?.balance ?? 0;
}

function refUserId(ref: AccountRef): string | null {
  return ref.kind === 'available' || ref.kind === 'escrow' ? ref.userId : null;
}

/** Checks every affected balance can cover its net change, then writes entries and balances. */
function post(app: AppContext, key: string, movements: Movement[]): LedgerEntry[] {
  const deltas = new Map<string, { ref: AccountRef; delta: number }>();
  const add = (ref: AccountRef | null, delta: number) => {
    if (!ref) return;
    const id = accountId(ref);
    const current = deltas.get(id) ?? { ref, delta: 0 };
    current.delta += delta;
    deltas.set(id, current);
  };
  for (const m of movements) {
    add(m.from, -m.amount);
    add(m.to, m.amount);
  }

  const userExists = app.db.prepare('SELECT 1 FROM users WHERE id = ?');
  for (const { ref } of deltas.values()) {
    const userId = refUserId(ref);
    if (userId !== null && !userExists.get(userId)) throw notFound(`사용자를 찾을 수 없습니다: ${userId}`);
  }

  const shortfalls: Shortfall[] = [];
  for (const [id, { ref, delta }] of deltas) {
    if (delta >= 0) continue;
    const balance = readBalance(app, id);
    if (balance + delta < 0) {
      shortfalls.push({
        account: id,
        kind: ref.kind,
        userId: refUserId(ref),
        meetingId: ref.kind === 'pool' ? ref.meetingId : null,
        balance,
        required: -delta,
        missing: -(balance + delta),
      });
    }
  }
  if (shortfalls.length > 0) throw new InsufficientBalanceError(shortfalls);

  const ensureAccount = app.db.prepare(
    'INSERT INTO ledger_accounts (id, kind, user_id, meeting_id) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING',
  );
  const updateBalance = app.db.prepare('UPDATE ledger_accounts SET balance = balance + ? WHERE id = ?');
  for (const [id, { ref, delta }] of deltas) {
    ensureAccount.run(id, ref.kind, refUserId(ref), ref.kind === 'pool' ? ref.meetingId : null);
    if (delta !== 0) updateBalance.run(delta, id);
  }

  const insert = app.db.prepare(
    `INSERT INTO ledger_entries (type, amount, from_account, to_account, user_id, meeting_id, corrects_entry_id, operation_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${ENTRY_COLUMNS}`,
  );
  const now = app.clock.now().toISOString();
  return movements.map((m) =>
    toEntry(
      insert.get(
        m.type,
        m.amount,
        m.from ? accountId(m.from) : null,
        m.to ? accountId(m.to) : null,
        m.userId,
        m.meetingId,
        m.correctsEntryId ?? null,
        key,
        now,
      ) as unknown as EntryRow,
    ),
  );
}

// ---------- Input validation (callers may pass untrusted values) ----------

/** Largest amount a single primitive moves; guards against overflow and typos. */
export const MAX_AMOUNT = 1_000_000;
const KEY_PATTERN = /^[A-Za-z0-9:_.-]{1,200}$/;
const MEETING_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function validateKey(value: unknown): string {
  if (typeof value !== 'string' || !KEY_PATTERN.test(value)) {
    throw validationError({ idempotencyKey: '요청 키가 올바르지 않습니다. (영문·숫자·:_.- 1~200자)' });
  }
  return value;
}

export function validateAmount(value: unknown, field = 'amount'): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_AMOUNT) {
    throw validationError({ [field]: `토큰 수량은 1~${MAX_AMOUNT.toLocaleString('ko-KR')} 사이의 정수로 입력해 주세요.` });
  }
  return value;
}

function validateUserId(value: unknown, field = 'userId'): string {
  if (typeof value !== 'string' || value.length === 0) throw validationError({ [field]: '사용자를 지정해 주세요.' });
  return value;
}

function validateMeetingId(value: unknown): string {
  if (typeof value !== 'string' || !MEETING_ID_PATTERN.test(value)) {
    throw validationError({ meetingId: '모임 id가 올바르지 않습니다.' });
  }
  return value;
}

const optionalMeetingId = (value: unknown): string | null => (value === undefined || value === null ? null : validateMeetingId(value));

// ---------- Primitives ----------

interface Keyed {
  idempotencyKey: string;
}

/** Credits a user's available balance from outside the ledger (the wallet's 모의 충전 uses a payment-method variant). */
export function topup(app: AppContext, input: Keyed & { userId: string; amount: number }): LedgerResult {
  const key = validateKey(input.idempotencyKey);
  const userId = validateUserId(input.userId);
  const amount = validateAmount(input.amount);
  return runOperation(app, {
    name: 'topup',
    key,
    params: { userId, amount },
    execute: (p) => ({ entries: p([topupMovement(userId, amount)]) }),
  });
}

export const topupMovement = (userId: string, amount: number): Movement => ({
  type: 'topup',
  amount,
  from: null,
  to: { kind: 'available', userId },
  userId,
  meetingId: null,
});

type UserMove = Keyed & { userId: string; amount: number; meetingId?: string | null };

function userTransfer(app: AppContext, name: 'hold' | 'release', input: UserMove): LedgerResult {
  const key = validateKey(input.idempotencyKey);
  const userId = validateUserId(input.userId);
  const amount = validateAmount(input.amount);
  const meetingId = optionalMeetingId(input.meetingId);
  const available: AccountRef = { kind: 'available', userId };
  const escrow: AccountRef = { kind: 'escrow', userId };
  const [from, to] = name === 'hold' ? [available, escrow] : [escrow, available];
  return runOperation(app, {
    name,
    key,
    params: { userId, amount, meetingId },
    execute: (p) => ({ entries: p([{ type: name, amount, from, to, userId, meetingId }]) }),
  });
}

/** Moves tokens from a user's available balance to their escrow. */
export const hold = (app: AppContext, input: UserMove): LedgerResult => userTransfer(app, 'hold', input);

/** Returns tokens from a user's escrow to their available balance. */
export const release = (app: AppContext, input: UserMove): LedgerResult => userTransfer(app, 'release', input);

/**
 * Holds for several users in one transaction, all or nothing: when any member lacks balance,
 * no member is debited and the InsufficientBalanceError lists every member who is short.
 */
export function holdGroup(
  app: AppContext,
  input: Keyed & { meetingId?: string | null; members: readonly { userId: string; amount: number }[] },
): LedgerResult {
  const key = validateKey(input.idempotencyKey);
  const meetingId = optionalMeetingId(input.meetingId);
  if (!Array.isArray(input.members) || input.members.length === 0) {
    throw validationError({ members: '예치할 멤버를 한 명 이상 지정해 주세요.' });
  }
  const members = input.members.map((m) => ({ userId: validateUserId(m.userId), amount: validateAmount(m.amount) }));
  if (new Set(members.map((m) => m.userId)).size !== members.length) {
    throw validationError({ members: '같은 멤버가 두 번 포함되어 있습니다.' });
  }
  return runOperation(app, {
    name: 'hold-group',
    key,
    params: { meetingId, members },
    execute: (p) => ({
      entries: p(
        members.map(({ userId, amount }) => ({
          type: 'hold',
          amount,
          from: { kind: 'available', userId },
          to: { kind: 'escrow', userId },
          userId,
          meetingId,
        })),
      ),
    }),
  });
}

/** Moves a user's escrow into a meeting pool. */
export function forfeit(app: AppContext, input: Keyed & { userId: string; meetingId: string; amount: number }): LedgerResult {
  const key = validateKey(input.idempotencyKey);
  const userId = validateUserId(input.userId);
  const meetingId = validateMeetingId(input.meetingId);
  const amount = validateAmount(input.amount);
  return runOperation(app, {
    name: 'forfeit',
    key,
    params: { userId, meetingId, amount },
    execute: (p) => ({
      entries: p([{ type: 'forfeit', amount, from: { kind: 'escrow', userId }, to: { kind: 'pool', meetingId }, userId, meetingId }]),
    }),
  });
}

/** Pays tokens from a meeting pool to a user's available balance. */
export function reward(app: AppContext, input: Keyed & { meetingId: string; userId: string; amount: number }): LedgerResult {
  const key = validateKey(input.idempotencyKey);
  const meetingId = validateMeetingId(input.meetingId);
  const userId = validateUserId(input.userId);
  const amount = validateAmount(input.amount);
  return runOperation(app, {
    name: 'reward',
    key,
    params: { meetingId, userId, amount },
    execute: (p) => ({
      entries: p([{ type: 'reward', amount, from: { kind: 'pool', meetingId }, to: { kind: 'available', userId }, userId, meetingId }]),
    }),
  });
}

/**
 * Moves a pool remainder to the 미배분 system account. Its final destination is undecided by the
 * owner ("배분 정책 미정"): no rule spends, redistributes or absorbs that balance.
 */
export function transferToUnallocated(app: AppContext, input: Keyed & { meetingId: string; amount: number }): LedgerResult {
  const key = validateKey(input.idempotencyKey);
  const meetingId = validateMeetingId(input.meetingId);
  const amount = validateAmount(input.amount);
  return runOperation(app, {
    name: 'unallocated',
    key,
    params: { meetingId, amount },
    execute: (p) => ({
      entries: p([{ type: 'unallocated', amount, from: { kind: 'pool', meetingId }, to: { kind: 'unallocated' }, userId: null, meetingId }]),
    }),
  });
}

interface AccountRow {
  kind: AccountKind;
  user_id: string | null;
  meeting_id: string | null;
}

function accountRef(app: AppContext, id: string | null): AccountRef | null {
  if (id === null) return null;
  const row = app.db.prepare('SELECT kind, user_id, meeting_id FROM ledger_accounts WHERE id = ?').get(id) as unknown as AccountRow;
  if (row.kind === 'pool') return { kind: 'pool', meetingId: row.meeting_id as string };
  if (row.kind === 'unallocated') return { kind: 'unallocated' };
  return { kind: row.kind, userId: row.user_id as string };
}

/**
 * Undoes the named entries with compensating `correction` entries, all in one transaction.
 * Each entry can be corrected once; a correction or a refund entry cannot be corrected here. When any
 * affected balance cannot cover its net part, nothing changes and the error names the account
 * and the missing amount.
 */
export function correctEntries(app: AppContext, input: Keyed & { entryIds: readonly number[] }): LedgerResult {
  const key = validateKey(input.idempotencyKey);
  const ids = input.entryIds;
  const valid = Array.isArray(ids) && ids.length > 0 && ids.every((id) => Number.isSafeInteger(id) && id > 0);
  if (!valid || new Set(ids).size !== ids.length) {
    throw validationError({ entryIds: '정정할 내역 id를 중복 없이 하나 이상 지정해 주세요.' });
  }
  const entryIds = [...ids];
  return runOperation(app, {
    name: 'correction',
    key,
    params: { entryIds },
    execute: (p) => {
      const movements = entryIds.map((id): Movement => {
        const row = app.db.prepare(`SELECT ${ENTRY_COLUMNS} FROM ledger_entries WHERE id = ?`).get(id) as EntryRow | undefined;
        if (!row) throw notFound(`정정할 내역을 찾을 수 없습니다: ${id}`);
        if (row.type === 'correction') throw validationError({ entryIds: `정정 내역은 다시 정정할 수 없습니다: ${id}` });
        // A refund entry belongs to a refund request; only its failure (wallet.resolveRefund) returns the tokens,
        // so the request's state and the ledger never disagree.
        if (row.type === 'refund') throw validationError({ entryIds: `환불 내역은 환불 실패 처리로만 되돌릴 수 있습니다: ${id}` });
        const corrected = app.db.prepare('SELECT 1 FROM ledger_entries WHERE corrects_entry_id = ?').get(id);
        if (corrected) throw new HttpError(409, 'already_corrected', `이미 정정된 내역입니다: ${id}`);
        return {
          type: 'correction',
          amount: row.amount,
          from: accountRef(app, row.to_account),
          to: accountRef(app, row.from_account),
          userId: row.user_id,
          meetingId: row.meeting_id,
          correctsEntryId: row.id,
        };
      });
      return { entries: p(movements) };
    },
  });
}

// ---------- Reads ----------

export function balanceOf(app: AppContext, ref: AccountRef): number {
  return readBalance(app, accountId(ref));
}

export function getBalances(app: AppContext, userId: string): { available: number; escrow: number } {
  return {
    available: balanceOf(app, { kind: 'available', userId }),
    escrow: balanceOf(app, { kind: 'escrow', userId }),
  };
}

/** Entries concerning a user, newest first. */
export function listUserEntries(app: AppContext, userId: string): LedgerEntry[] {
  const rows = app.db
    .prepare(`SELECT ${ENTRY_COLUMNS} FROM ledger_entries WHERE user_id = ? ORDER BY id DESC`)
    .all(userId) as unknown as EntryRow[];
  return rows.map(toEntry);
}

/**
 * Net amount per entry type, after subtracting corrections of entries of that type.
 * With `userId`, only entries concerning that user.
 */
export function netByType(app: AppContext, userId?: string): Record<LedgerEntryType, number> {
  const rows = app.db
    .prepare(
      `SELECT COALESCE(o.type, e.type) AS type,
              SUM(CASE WHEN e.type = 'correction' THEN -e.amount ELSE e.amount END) AS net
       FROM ledger_entries e LEFT JOIN ledger_entries o ON o.id = e.corrects_entry_id
       WHERE ? IS NULL OR e.user_id = ?
       GROUP BY 1`,
    )
    .all(userId ?? null, userId ?? null) as { type: LedgerEntryType; net: number }[];
  const net: Record<LedgerEntryType, number> = {
    topup: 0,
    refund: 0,
    hold: 0,
    release: 0,
    forfeit: 0,
    reward: 0,
    unallocated: 0,
    correction: 0,
  };
  for (const row of rows) net[row.type] = row.net;
  return net;
}

/**
 * Recomputes every account balance from the entries, compares it with the stored balance and
 * checks conservation: user available + user escrow + meeting pools + 미배분 = top-ups − refunds.
 * Reports the first discrepancy found.
 */
export function verifyLedger(app: AppContext): LedgerVerification {
  const stored = app.db.prepare('SELECT id, kind, balance FROM ledger_accounts ORDER BY id').all() as {
    id: string;
    kind: AccountKind;
    balance: number;
  }[];
  const recomputed = new Map(
    (
      app.db
        .prepare(
          `SELECT account, SUM(delta) AS total FROM (
             SELECT to_account AS account, amount AS delta FROM ledger_entries WHERE to_account IS NOT NULL
             UNION ALL
             SELECT from_account, -amount FROM ledger_entries WHERE from_account IS NOT NULL
           ) GROUP BY account`,
        )
        .all() as { account: string; total: number }[]
    ).map((r) => [r.account, r.total]),
  );

  let discrepancy: string | null = null;
  const totals = { available: 0, escrow: 0, pools: 0, unallocated: 0, topups: 0, refunds: 0 };
  for (const account of stored) {
    const expected = recomputed.get(account.id) ?? 0;
    recomputed.delete(account.id);
    if (discrepancy === null && account.balance !== expected) {
      discrepancy = `계정 ${account.id}: 저장된 잔액 ${account.balance}토큰, 내역 합계 ${expected}토큰`;
    }
    if (discrepancy === null && account.balance < 0) discrepancy = `계정 ${account.id}: 잔액이 음수입니다 (${account.balance}토큰)`;
    totals[account.kind === 'pool' ? 'pools' : account.kind] += account.balance;
  }
  for (const [account, total] of recomputed) {
    if (discrepancy === null) discrepancy = `계정 ${account}: 저장된 잔액이 없지만 내역 합계는 ${total}토큰`;
  }

  const net = netByType(app);
  totals.topups = net.topup;
  totals.refunds = net.refund;
  const held = totals.available + totals.escrow + totals.pools + totals.unallocated;
  if (discrepancy === null && held !== totals.topups - totals.refunds) {
    discrepancy = `보존 법칙 불일치: 잔액 합계 ${held}토큰 ≠ 충전 ${totals.topups} − 환불 ${totals.refunds}`;
  }
  const { n } = app.db.prepare('SELECT COUNT(*) AS n FROM ledger_entries').get() as { n: number };
  return { ok: discrepancy === null, discrepancy, totals, entries: n };
}
