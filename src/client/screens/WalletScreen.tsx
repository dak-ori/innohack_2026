// 지갑: balances, mock top-up (모의 충전) with a payment sheet, mock refund (모의 환불) and history.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ledgerEntryTypeLabel,
  PAYMENT_METHODS,
  paymentMethodLabel,
  refundStatusLabel,
  type PaymentMethod,
  type RefundStatus,
} from '../../shared/domain.ts';
import type { RefundResponse, TopUpResponse, WalletHistoryItem, WalletResponse, WalletView } from '../../shared/api.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { Button, Card, Field, Notice, PageHeader, SourceLabel } from '../components/ui.tsx';
import { useSession } from '../session.tsx';

/** Idempotency key for one user intent. getRandomValues works on plain-HTTP LAN pages (randomUUID does not). */
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const tokens = (n: number) => `${n.toLocaleString('ko-KR')}토큰`;
const won = (n: number, price: number) => `${(n * price).toLocaleString('ko-KR')}원`;
const signed = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n).toLocaleString('ko-KR')}`;

interface Sheet {
  tokens: number;
  method: PaymentMethod;
  key: string;
}

function HistoryRow({ item }: { item: WalletHistoryItem }) {
  const changes = [
    item.availableDelta !== 0 && `사용 가능 ${signed(item.availableDelta)}`,
    item.escrowDelta !== 0 && `예치 중 ${signed(item.escrowDelta)}`,
  ].filter(Boolean);
  return (
    <li className="history-row">
      <div className="history-main">
        <strong>{ledgerEntryTypeLabel(item.type)}</strong>
        <span className="muted small">{formatSeoulDateTime(item.createdAt)}</span>
        {item.meetingId && <span className="muted small">관련 모임: {item.meetingId}</span>}
      </div>
      <div className="history-amount">
        <strong>{tokens(item.amount)}</strong>
        {changes.length > 0 && <span className="muted small">{changes.join(' · ')}</span>}
      </div>
    </li>
  );
}

function RefundStatusChip({ status }: { status: RefundStatus }) {
  return <span className={`status-chip status-${status}`}>{refundStatusLabel(status)}</span>;
}

export function WalletScreen() {
  const { state } = useSession();
  const userId = state.status === 'ready' ? (state.session?.user.id ?? '') : '';
  const demoMode = state.status === 'ready' && state.demoMode;

  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundKey, setRefundKey] = useState(newKey);
  const [refundError, setRefundError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const load = useCallback(async () => {
    try {
      setWallet((await api<WalletResponse>('GET', `/api/users/${userId}/wallet`)).wallet);
    } catch (error) {
      setMessage({ tone: 'error', text: errorMessage(error) });
    }
  }, [userId]);

  // Balances refresh after every own action and whenever the tab regains focus (e.g. after the
  // control panel resolves a refund in another tab) — no manual reload needed.
  useEffect(() => {
    void load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (sheet && !dialog.open) dialog.showModal();
    if (!sheet && dialog.open) dialog.close();
  }, [sheet]);

  function openSheet(packageTokens: number) {
    setMessage(null);
    setSheetError(null);
    setSheet({ tokens: packageTokens, method: 'easy-pay', key: newKey() });
  }

  function cancelSheet() {
    setSheet(null);
    setMessage({ tone: 'info', text: '충전을 취소했습니다. 잔액은 바뀌지 않았습니다.' });
  }

  async function confirmSheet() {
    if (!sheet) return;
    setBusy(true);
    setSheetError(null);
    try {
      const res = await api<TopUpResponse>('POST', `/api/users/${userId}/wallet/topups`, {
        tokens: sheet.tokens,
        method: sheet.method,
        idempotencyKey: sheet.key,
      });
      setWallet(res.wallet);
      setSheet(null);
      setMessage({ tone: 'success', text: `${tokens(sheet.tokens)}을 충전했습니다. (모의 충전 · ${paymentMethodLabel(sheet.method)})` });
    } catch (error) {
      setSheetError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function submitRefund(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    setRefundError(undefined);
    try {
      const res = await api<RefundResponse>('POST', `/api/users/${userId}/wallet/refunds`, {
        amount: Number(refundAmount),
        idempotencyKey: refundKey,
      });
      setWallet(res.wallet);
      setRefundAmount('');
      setRefundKey(newKey());
      setMessage({ tone: 'success', text: `${tokens(res.refund.amount)} 환불을 요청했습니다. (모의 환불 · 요청됨)` });
    } catch (error) {
      if (error instanceof ApiError && error.fields.amount) setRefundError(error.fields.amount);
      else setMessage({ tone: 'error', text: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  const price = wallet?.tokenPriceKrw ?? 0;

  return (
    <div className="screen">
      <PageHeader title="지갑" description={`토큰으로 모임 예치금을 냅니다. 1토큰은 ${price ? won(1, price) : '…'}으로 표시됩니다.`} />
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {!wallet ? (
        <p className="muted">불러오는 중…</p>
      ) : (
        <>
          <div className="balance-grid">
            <Card>
              <span className="muted">사용 가능</span>
              <strong className="balance-value">{tokens(wallet.available)}</strong>
              <span className="muted small">{won(wallet.available, price)}</span>
            </Card>
            <Card>
              <span className="muted">예치 중</span>
              <strong className="balance-value">{tokens(wallet.escrow)}</strong>
              <span className="muted small">{won(wallet.escrow, price)}</span>
            </Card>
          </div>

          <div className="grid">
            <Card title="충전" actions={<SourceLabel>모의 충전</SourceLabel>}>
              <p className="muted small">상품을 고르면 결제 화면이 열립니다. 실제 결제는 일어나지 않습니다.</p>
              <div className="package-grid">
                {wallet.packages.map((p) => (
                  <button key={p.tokens} type="button" className="package" disabled={busy} onClick={() => openSheet(p.tokens)}>
                    <strong>{tokens(p.tokens)}</strong>
                    <span className="muted small">{p.priceKrw.toLocaleString('ko-KR')}원</span>
                  </button>
                ))}
              </div>
            </Card>

            <Card title="환불" actions={<SourceLabel>모의 환불</SourceLabel>}>
              <p>
                환불 가능: <strong>{tokens(wallet.refundable)}</strong>
              </p>
              <p className="muted small">보상으로 받은 토큰은 환불되지 않습니다. 예치 중인 토큰도 환불할 수 없습니다.</p>
              <form className="inline-form" onSubmit={submitRefund}>
                <Field label="환불할 토큰 수" htmlFor="refund-amount" error={refundError}>
                  <input
                    id="refund-amount"
                    inputMode="numeric"
                    value={refundAmount}
                    aria-invalid={refundError ? true : undefined}
                    aria-describedby={refundError ? 'refund-amount-error' : undefined}
                    onChange={(e) => {
                      setRefundAmount(e.target.value);
                      setRefundKey(newKey());
                    }}
                  />
                </Field>
                <Button type="submit" variant="secondary" disabled={busy || wallet.refundable === 0}>
                  환불 요청
                </Button>
              </form>
              {demoMode && <p className="muted small">모의 환불의 처리 결과(완료·실패)는 데모 패널에서 정합니다.</p>}
              {wallet.refunds.length > 0 && (
                <ul className="refund-list">
                  {wallet.refunds.map((r) => (
                    <li key={r.id} className="refund-row">
                      <span>
                        <strong>{tokens(r.amount)}</strong>
                        <span className="muted small"> · {formatSeoulDateTime(r.requestedAt)}</span>
                      </span>
                      <RefundStatusChip status={r.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card title="사용 내역">
            {wallet.history.length === 0 ? (
              <p className="muted">아직 내역이 없습니다.</p>
            ) : (
              <ul className="history-list">
                {wallet.history.map((item) => (
                  <HistoryRow key={item.id} item={item} />
                ))}
              </ul>
            )}
          </Card>
        </>
      )}

      <dialog
        ref={dialogRef}
        className="sheet"
        aria-labelledby="sheet-title"
        onCancel={(e) => {
          e.preventDefault();
          if (!busy) cancelSheet();
        }}
      >
        {sheet && (
          <div className="sheet-body">
            <div className="card-head">
              <h2 id="sheet-title" className="card-title">
                모의 결제
              </h2>
              <SourceLabel>모의 충전</SourceLabel>
            </div>
            <p>
              <strong>{tokens(sheet.tokens)}</strong> · 표시 가격 {won(sheet.tokens, price)}
            </p>
            <fieldset className="field">
              <legend>결제 수단</legend>
              <div className="segmented">
                {PAYMENT_METHODS.map((m) => (
                  <label key={m.id} className={sheet.method === m.id ? 'selected' : ''}>
                    <input
                      type="radio"
                      name="payment-method"
                      value={m.id}
                      checked={sheet.method === m.id}
                      onChange={() => setSheet({ ...sheet, method: m.id })}
                    />
                    {m.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="mock-notice">모의 충전 — 실제 결제가 일어나지 않습니다</p>
            {sheetError && <Notice tone="error">{sheetError}</Notice>}
            <div className="button-row sheet-actions">
              <Button variant="secondary" disabled={busy} onClick={cancelSheet}>
                취소
              </Button>
              <Button disabled={busy} onClick={() => void confirmSheet()}>
                충전 확인
              </Button>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
