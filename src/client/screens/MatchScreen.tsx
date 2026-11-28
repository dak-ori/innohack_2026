// 매칭: my existing requests with their groups. A request can be withdrawn, and one short of demo
// tokens can be put back in the queue after a 관리자 재지급. Entering new conditions is not part of
// this screen yet: it arrives with the intake step (자연어 → 확인 → 대기열 등록), and the screen says so
// instead of showing a form that cannot register anything.
import { useCallback, useEffect, useState } from 'react';
import type { MatchRequestResponse, MatchRequestsResponse, MatchRequestView } from '../../shared/api.ts';
import { MEETING_KINDS, SELECTABLE_CATEGORIES } from '../../shared/domain.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { TokenShortage } from '../components/TokenShortage.tsx';
import { Button, Card, Notice, PageHeader } from '../components/ui.tsx';
import { useSession } from '../session.tsx';
import { RequestCard, type RequestActions } from './MatchRequests.tsx';
import '../styles/match.css';

/** How often the list refreshes while a run is pending or a request waits. */
const REFRESH_MS = 2500;

type Message = { kind: 'success' | 'error'; text: string } | { kind: 'shortage'; text: string };

const KIND_NOTES: Record<'conditional' | 'fixed', string> = {
  conditional: '날짜와 장소를 해양·기상 자료에 맞춰 함께 고릅니다.',
  fixed: '경기가 날짜와 장소를 정하고, 응원 구역과 인원만 맞춥니다.',
};

/** The categories the upcoming intake will accept, by 모임 유형. */
const UPCOMING = MEETING_KINDS.flatMap((kind) =>
  kind.id === 'legacy'
    ? []
    : [
        {
          id: kind.id,
          label: kind.label,
          note: KIND_NOTES[kind.id],
          categories: SELECTABLE_CATEGORIES.filter((c) => c.kind === kind.id).map((c) => c.label),
        },
      ],
);

export function MatchScreen() {
  const { state } = useSession();
  const userId = state.status === 'ready' ? (state.session?.user.id ?? '') : '';

  const [list, setList] = useState<MatchRequestsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async () => {
    try {
      setList(await api<MatchRequestsResponse>('GET', `/api/users/${userId}/match-requests`));
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, [userId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  // The list changes outside this screen (a matching run, a 관리자 재지급 followed by a resume in
  // another tab): refresh on focus and, while something is pending, on a timer.
  const active = list !== null && (list.matchingPending || list.requests.some((r) => r.status === 'waiting'));
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void loadList();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = active ? window.setInterval(refresh, REFRESH_MS) : undefined;
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(timer);
    };
  }, [active, loadList]);

  async function act(run: () => Promise<MatchRequestView>, success: string) {
    setBusy(true);
    setMessage(null);
    try {
      await run();
      // Show the result together with the list it changed.
      await loadList();
      setMessage({ kind: 'success', text: success });
    } catch (error) {
      const shortage = error instanceof ApiError && error.code === 'insufficient_balance';
      setMessage({ kind: shortage ? 'shortage' : 'error', text: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  const base = `/api/users/${userId}/match-requests`;
  const actions: RequestActions = {
    busy,
    withdraw: (r) =>
      void act(
        async () => (await api<MatchRequestResponse>('POST', `${base}/${r.id}/withdraw`)).request,
        '대기를 취소했습니다. 토큰은 움직이지 않았습니다.',
      ),
    resume: (r) =>
      void act(
        async () => (await api<MatchRequestResponse>('POST', `${base}/${r.id}/resume`)).request,
        '다시 대기열에 넣었습니다. 처음 등록한 순서를 유지합니다.',
      ),
  };

  return (
    <div className="screen">
      <PageHeader title="매칭" description="등록한 매칭 요청과 성사된 모임을 확인합니다." />
      {message &&
        (message.kind === 'shortage' ? (
          <TokenShortage detail={message.text} />
        ) : (
          <Notice tone={message.kind}>{message.text}</Notice>
        ))}
      {loadError && (
        <Notice tone="error">
          <p>{loadError}</p>
          <Button variant="secondary" onClick={() => void loadList()}>
            다시 시도
          </Button>
        </Notice>
      )}
      <div className="grid match-grid">
        <section className="stack" aria-labelledby="my-requests">
          <h2 id="my-requests" className="card-title">
            내 매칭 요청 {list?.matchingPending && <span className="muted small">· 매칭 계산 중…</span>}
          </h2>
          {!list ? (
            !loadError && <p className="muted">불러오는 중…</p>
          ) : list.requests.length === 0 ? (
            <Card>
              <p className="muted">등록한 요청이 없습니다.</p>
            </Card>
          ) : (
            list.requests.map((r) => <RequestCard key={r.id} request={r} actions={actions} />)
          )}
        </section>
        <Card title="새 모임 조건 입력">
          <Notice>
            <p>
              <strong>준비 중</strong> — 원하는 모임을 문장으로 적고, 정리된 조건을 확인한 뒤 대기열에 등록하는 입력은
              다음 단계에서 제공됩니다. 지금은 이 화면에서 새 요청을 등록할 수 없습니다.
            </p>
            <p>이미 등록한 요청은 &lsquo;내 매칭 요청&rsquo; 목록에서 확인하고, 대기를 취소하거나 다시 대기열에 넣을 수 있습니다.</p>
          </Notice>
          <p className="muted small">입력이 열리면 신청할 수 있는 종목</p>
          <dl className="upcoming-kinds">
            {UPCOMING.map((kind) => (
              <div key={kind.id}>
                <dt>
                  {kind.label} · {kind.categories.join(' · ')}
                </dt>
                <dd className="muted small">{kind.note}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>
    </div>
  );
}
