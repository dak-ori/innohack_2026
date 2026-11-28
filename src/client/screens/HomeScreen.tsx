// 홈: the next thing to do, my profile at a glance, my demo tokens and the way into matching.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { WalletResponse, WalletView } from '../../shared/api.ts';
import { districtLabel, meetingKindLabel, SELECTABLE_CATEGORIES, workTypeLabel } from '../../shared/domain.ts';
import { api, errorMessage } from '../api.ts';
import { InterestChips } from '../components/InterestChips.tsx';
import { NextActionCard } from '../components/NextActionCard.tsx';
import { TokenShortage } from '../components/TokenShortage.tsx';
import { Button, Card, Chip, Notice, PageHeader } from '../components/ui.tsx';
import { useSession } from '../session.tsx';

const tokens = (n: number) => `${n.toLocaleString('ko-KR')}토큰`;

/** 데모 토큰 at a glance: balances, the one-time 가입 지급 amount and the escrow of a new meeting. */
function TokenCard({ userId }: { userId: string }) {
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

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card
      title="데모 토큰"
      actions={
        <Link to="/wallet" className="text-link">
          지갑 보기
        </Link>
      }
    >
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
          <dl className="facts">
            <dt>사용 가능</dt>
            <dd>
              <strong>{tokens(wallet.available)}</strong>
            </dd>
            <dt>예치 중</dt>
            <dd>{tokens(wallet.escrow)}</dd>
          </dl>
          <p className="muted small">
            새 계정은 {tokens(wallet.signupGrant)}을 한 번 받고, 모임이 확정되면 1인 {tokens(wallet.escrowTokens)}을
            예치합니다. 결제·환불이 없는 데모 토큰입니다.
          </p>
          {wallet.available < wallet.escrowTokens && (
            <TokenShortage detail={`새 모임 예치에 1인 ${tokens(wallet.escrowTokens)}이 필요합니다.`} />
          )}
        </>
      )}
    </Card>
  );
}

export function HomeScreen() {
  const { state } = useSession();
  if (state.status !== 'ready' || !state.session) return null;
  const { user } = state.session;
  const scheduleEntered = user.work.dayWork !== null || user.work.shifts.length > 0;

  return (
    <div className="screen">
      <PageHeader
        title={`안녕하세요, ${user.nickname}님`}
        description="날씨와 해황까지 맞는 날에 함께 갈 모임을 찾아보세요."
      />
      <NextActionCard userId={user.id} />
      <div className="grid">
        <Card
          title="내 정보"
          actions={
            <Link to="/profile" className="text-link">
              수정
            </Link>
          }
        >
          <dl className="facts">
            <dt>주 활동 권역</dt>
            <dd>{districtLabel(user.district)}</dd>
            <dt>출발지</dt>
            <dd>{districtLabel(user.departure)}</dd>
            <dt>근무 형태</dt>
            <dd>
              {workTypeLabel(user.work.workType)}
              {!scheduleEntered && <span className="muted small"> · 근무표 미입력</span>}
            </dd>
          </dl>
          {user.interests.length > 0 ? (
            <InterestChips interests={user.interests} />
          ) : (
            <p className="muted small">아직 종목별 숙련도를 입력하지 않았습니다.</p>
          )}
        </Card>
        <TokenCard userId={user.id} />
        <Card title="모임 찾기">
          <p className="muted">종목마다 모임이 잡히는 방식이 다릅니다.</p>
          <div className="chips">
            {SELECTABLE_CATEGORIES.map((c) => (
              <Chip key={c.id}>
                {c.label} · {meetingKindLabel(c.kind)}
              </Chip>
            ))}
          </div>
          <Link to="/match" className="btn btn-primary btn-block">
            매칭 화면으로
          </Link>
        </Card>
      </div>
    </div>
  );
}
