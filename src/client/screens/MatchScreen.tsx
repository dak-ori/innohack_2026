// 매칭: the condition form with consent (FR-04) and my requests with their groups (FR-05).
// Matching runs as a background job; the list refreshes itself while a run is pending or a request
// is waiting, so a formed group appears without a manual reload.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type {
  MatchConditionsInput,
  MatchOptions,
  MatchRequestResponse,
  MatchRequestsResponse,
  MatchRequestView,
  MatchSuggestion,
} from '../../shared/api.ts';
import { categoryLabel } from '../../shared/domain.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { Card, Notice, PageHeader } from '../components/ui.tsx';
import { useSession } from '../session.tsx';
import { MatchForm } from './MatchForm.tsx';
import { RequestCard, type RequestActions } from './MatchRequests.tsx';

/** How often the list refreshes while something is pending. */
const REFRESH_MS = 2500;

interface Message {
  tone: 'success' | 'error' | 'info';
  text: string;
  topUp?: boolean;
}

export function MatchScreen() {
  const { state } = useSession();
  const userId = state.status === 'ready' ? (state.session?.user.id ?? '') : '';

  const [options, setOptions] = useState<MatchOptions | null>(null);
  const [list, setList] = useState<MatchRequestsResponse | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const loadOptions = useCallback(async () => {
    setOptions(await api<MatchOptions>('GET', '/api/match/options'));
  }, []);
  const loadList = useCallback(async () => {
    setList(await api<MatchRequestsResponse>('GET', `/api/users/${userId}/match-requests`));
  }, [userId]);

  useEffect(() => {
    Promise.all([loadOptions(), loadList()]).catch((error: unknown) => setMessage({ tone: 'error', text: errorMessage(error) }));
  }, [loadOptions, loadList]);

  const active = list !== null && (list.matchingPending || list.requests.some((r) => r.status === 'waiting'));
  useEffect(() => {
    const refresh = () => {
      // A finished run changes both the list and the available balance (escrow).
      if (document.visibilityState === 'visible') Promise.all([loadList(), loadOptions()]).catch(() => undefined);
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = active ? window.setInterval(refresh, REFRESH_MS) : undefined;
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(timer);
    };
  }, [active, loadList, loadOptions]);

  async function act(run: () => Promise<MatchRequestView>, success: (r: MatchRequestView) => string) {
    setBusy(true);
    setMessage(null);
    try {
      const request = await run();
      setMessage({ tone: 'success', text: success(request) });
      await Promise.all([loadList(), loadOptions()]);
    } catch (error) {
      setMessage({ tone: 'error', text: errorMessage(error), topUp: error instanceof ApiError && error.code === 'insufficient_balance' });
    } finally {
      setBusy(false);
    }
  }

  async function register(input: MatchConditionsInput, consent: boolean) {
    setErrors({});
    setBusy(true);
    setMessage(null);
    try {
      const { request } = await api<MatchRequestResponse>('POST', `/api/users/${userId}/match-requests`, { ...input, consent });
      setMessage({ tone: 'success', text: `${categoryLabel(request.category)} 대기열에 등록했습니다. 매칭 결과는 아래에 자동으로 표시됩니다.` });
      setFormKey((k) => k + 1);
      await Promise.all([loadList(), loadOptions()]);
    } catch (error) {
      if (error instanceof ApiError) setErrors(error.fields);
      setMessage({ tone: 'error', text: errorMessage(error), topUp: error instanceof ApiError && error.code === 'insufficient_balance' });
    } finally {
      setBusy(false);
    }
  }

  const base = `/api/users/${userId}/match-requests`;
  const actions: RequestActions = {
    busy,
    withdraw: (r) => void act(async () => (await api<MatchRequestResponse>('POST', `${base}/${r.id}/withdraw`)).request, () => '대기를 취소했습니다. 토큰은 움직이지 않았습니다.'),
    resume: (r) => void act(async () => (await api<MatchRequestResponse>('POST', `${base}/${r.id}/resume`)).request, () => '다시 대기열에 넣었습니다. 원래 순서를 유지합니다.'),
    apply: (r, s: MatchSuggestion) =>
      void act(
        async () => (await api<MatchRequestResponse>('POST', `${base}/${r.id}/apply-suggestion`, { suggestionId: s.id, consent: true })).request,
        () => '조건을 바꿨습니다. 매칭을 다시 계산합니다.',
      ),
  };

  return (
    <div className="screen">
      <PageHeader title="매칭" description="조건을 입력하면 AI 매칭 엔진이 조건과 점수로 가장 잘 맞는 그룹을 찾습니다." />
      {message && (
        <Notice tone={message.tone}>
          <p>{message.text}</p>
          {message.topUp && (
            <Link to="/wallet" className="btn btn-secondary">
              지갑에서 충전하기
            </Link>
          )}
        </Notice>
      )}
      <div className="grid match-grid">
        <section className="stack" aria-labelledby="my-requests">
          <h2 id="my-requests" className="card-title">
            내 매칭 요청 {list?.matchingPending && <span className="muted small">· 매칭 계산 중…</span>}
          </h2>
          {!list || !options ? (
            <p className="muted">불러오는 중…</p>
          ) : list.requests.length === 0 ? (
            <Card>
              <p className="muted">아직 등록한 요청이 없습니다.</p>
            </Card>
          ) : (
            list.requests.map((r) => <RequestCard key={r.id} request={r} options={options} actions={actions} />)
          )}
        </section>
        <Card title="조건 입력">
          {options ? (
            <MatchForm key={formKey} options={options} today={options.today} busy={busy} errors={errors} onSubmit={(input, consent) => void register(input, consent)} />
          ) : (
            <p className="muted">불러오는 중…</p>
          )}
        </Card>
      </div>
    </div>
  );
}
