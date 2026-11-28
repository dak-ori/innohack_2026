// 지갑 (FR-02): 데모 토큰의 사용 가능·예치 중 잔액과 내역. Tokens are demo tokens: nothing is bought,
// priced or refunded as cash here. Records of mock refunds from before the pivot are listed read-only.
import { useCallback, useEffect, useState } from 'react';
import { refundStatusLabel } from '../../shared/domain.ts';
import type { RefundView, WalletHistoryItem, WalletResponse, WalletView } from '../../shared/api.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { api, errorMessage } from '../api.ts';
import { DemoTokenNotice } from '../components/DemoTokenNotice.tsx';
import { TokenShortage } from '../components/TokenShortage.tsx';
import { Button, Card, Notice, PageHeader } from '../components/ui.tsx';
import { useSession } from '../session.tsx';

const tokens = (n: number) => `${n.toLocaleString('ko-KR')}토큰`;
const signed = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n).toLocaleString('ko-KR')}`;

function HistoryRow({ item }: { item: WalletHistoryItem }) {
  const changes = [
    item.availableDelta !== 0 && `사용 가능 ${signed(item.availableDelta)}`,
    item.escrowDelta !== 0 && `예치 중 ${signed(item.escrowDelta)}`,
  ].filter(Boolean);
  return (
    <li className="history-row">
      <div className="history-main">
        <strong>{item.label}</strong>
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

function LegacyRefundRow({ refund }: { refund: RefundView }) {
  return (
    <li className="refund-row">
      <span className="history-main">
        <strong>{tokens(refund.amount)}</strong>
        <span className="muted small">요청 {formatSeoulDateTime(refund.requestedAt)}</span>
        {refund.resolvedAt && <span className="muted small">처리 {formatSeoulDateTime(refund.resolvedAt)}</span>}
      </span>
      <span className={`status-chip status-${refund.status}`}>{refundStatusLabel(refund.status)}</span>
    </li>
  );
}

export function WalletScreen() {
  const { state } = useSession();
  const userId = state.status === 'ready' ? (state.session?.user.id ?? '') : '';

  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setWallet((await api<WalletResponse>('GET', `/api/users/${userId}/wallet`)).wallet);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [userId]);

  // Balances change outside this screen (a 관리자 재지급, an escrow, a 반환): reload whenever the tab
  // regains focus, so no manual reload is needed.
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

  return (
    <div className="screen">
      <PageHeader title="지갑" description="모임 예치에 쓰는 데모 토큰의 잔액과 내역입니다." />
      <DemoTokenNotice>
        <p>결제·현금 환불·원화 환산이 없는 시연용 토큰입니다. 직접 채우거나 자동으로 채워지지 않습니다.</p>
        <p>예치한 토큰은 돈으로 환불되는 것이 아니라, 모임이 끝난 뒤 지갑으로 &lsquo;반환&rsquo;됩니다.</p>
      </DemoTokenNotice>
      {error && (
        <Notice tone="error">
          <p>{error}</p>
          <Button variant="secondary" onClick={() => void load()}>
            다시 시도
          </Button>
        </Notice>
      )}
      {!wallet && !error && <p className="muted">불러오는 중…</p>}
      {wallet && (
        <>
          <div className="balance-grid">
            <Card>
              <span className="muted">사용 가능</span>
              <strong className="balance-value">{tokens(wallet.available)}</strong>
              <span className="muted small">새 모임 예치에 쓸 수 있습니다</span>
            </Card>
            <Card>
              <span className="muted">예치 중</span>
              <strong className="balance-value">{tokens(wallet.escrow)}</strong>
              <span className="muted small">확정된 모임에 맡겨 둔 토큰</span>
            </Card>
          </div>

          {wallet.available < wallet.escrowTokens && (
            <TokenShortage detail={`새 모임 예치에 1인 ${tokens(wallet.escrowTokens)}이 필요합니다.`} />
          )}

          <Card title="토큰 규칙">
            <dl className="facts">
              <dt>모임 예치</dt>
              <dd>
                모임 1건당 1인 <strong>{tokens(wallet.escrowTokens)}</strong> — 모임이 확정될 때 사용 가능에서 예치 중으로
                옮겨집니다.
              </dd>
              <dt>가입 지급</dt>
              <dd>
                새 계정에 <strong>{tokens(wallet.signupGrant)}</strong> 한 번. 다시 로그인해도 또 지급되지 않습니다.
              </dd>
              <dt>부족할 때</dt>
              <dd>데모 운영자의 관리자 재지급으로만 받을 수 있습니다.</dd>
            </dl>
          </Card>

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

          {wallet.legacyRefunds.length > 0 && (
            <Card title="이전 모의 환불 기록">
              <p className="muted small">
                전환 이전에 남은 모의 환불 기록입니다. 읽기 전용이며, 새 환불 요청은 받지 않습니다.
              </p>
              <ul className="refund-list">
                {wallet.legacyRefunds.map((refund) => (
                  <LegacyRefundRow key={refund.id} refund={refund} />
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
