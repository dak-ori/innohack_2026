// Demo control panel (/demo): 운영자 모드와 관리자 재지급, 사용자 전환, 시간 넘기기, 초기화, 토큰 장부 검증,
// and the resolver for mock refunds left pending from before the pivot. Works logged in or out
// (운영자 모드 needs a logged-in session).
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { categoryLabel, districtLabel } from '../../shared/domain.ts';
import type { ClockState, DemoLedgerResponse, PublicProfile, SessionResponse } from '../../shared/api.ts';
import type { BaseballGamesResponse, RainoutResult } from '../../shared/baseball.ts';
import type { CheckinCodeResponse } from '../../shared/qr-attendance.ts';
import type { DataModeResponse, RecheckResponse } from '../../shared/weather-watch.ts';
import type { CategoryId } from '../../shared/domain.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { InterestChips } from '../components/InterestChips.tsx';
import { Button, Card, Chip, Field, Notice, PageHeader, SourceLabel } from '../components/ui.tsx';
import { DEMO_DATA_RESET } from '../demo-events.ts';
import { useSession } from '../session.tsx';
import { DemoAttendance } from './DemoAttendance.tsx';
import { DemoOperator } from './DemoOperator.tsx';
import { IntegrationStatus } from './IntegrationStatus.tsx';

const QUICK_ADVANCE = [
  { label: '+15분', minutes: 15 },
  { label: '+1시간', minutes: 60 },
  { label: '+3시간', minutes: 180 },
  { label: '+1일', minutes: 1440 },
] as const;

function offsetText(offsetMs: number): string {
  if (offsetMs === 0) return '실제 시간과 같음';
  const minutes = Math.round(Math.abs(offsetMs) / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const parts =
    [days && `${days}일`, hours && `${hours}시간`, rest && `${rest}분`].filter(Boolean).join(' ') || '1분 미만';
  return `실제 시간보다 ${parts} ${offsetMs > 0 ? '앞섬' : '늦음'}`;
}

/** "2026-11-28T09:00" in Asia/Seoul, for <input type="datetime-local">. */
function toSeoulInputValue(iso: string): string {
  const seoul = new Date(Date.parse(iso) + 9 * 3_600_000);
  return seoul.toISOString().slice(0, 16);
}

export function DemoPanel() {
  const { state, refresh } = useSession();
  const demoMode = state.status === 'ready' && state.demoMode;
  const currentUserId = state.status === 'ready' ? state.session?.user.id : undefined;
  const operator = state.status === 'ready' && state.session?.operator === true;

  const [clock, setClock] = useState<ClockState | null>(null);
  const [users, setUsers] = useState<PublicProfile[] | null>(null);
  const [ledger, setLedger] = useState<DemoLedgerResponse | null>(null);
  const [query, setQuery] = useState('');
  const [customMinutes, setCustomMinutes] = useState('30');
  const [setAt, setSetAt] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [games, setGames] = useState<BaseballGamesResponse['games']>([]);
  const [meetings, setMeetings] = useState<{ id: string; category: CategoryId; kind: string; startsAt: string }[]>([]);
  const [gameId, setGameId] = useState('');
  const [meetingId, setMeetingId] = useState('');
  const [checkin, setCheckin] = useState<CheckinCodeResponse | null>(null);

  const load = useCallback(async () => {
    const [clockState, list, ledgerState, gameList, meetingList] = await Promise.all([
      api<ClockState>('GET', '/api/demo/clock'),
      api<{ users: PublicProfile[] }>('GET', '/api/demo/users'),
      api<DemoLedgerResponse>('GET', '/api/demo/ledger'),
      api<BaseballGamesResponse>('GET', '/api/baseball/games'),
      api<{ meetings: { id: string; category: CategoryId; kind: string; startsAt: string }[] }>('GET', '/api/demo/meetings'),
    ]);
    setClock(clockState);
    setUsers(list.users);
    setLedger(ledgerState);
    setGames(gameList.games);
    setMeetings(meetingList.meetings.filter((m) => m.kind !== 'legacy'));
  }, []);

  useEffect(() => {
    if (!demoMode) return;
    load().catch((e: unknown) => setMessage({ tone: 'error', text: errorMessage(e) }));
    // Demo time keeps moving with real time; refresh the display periodically.
    const timer = setInterval(() => {
      api<ClockState>('GET', '/api/demo/clock').then(setClock, (e: unknown) =>
        setMessage({ tone: 'error', text: errorMessage(e) }),
      );
    }, 30_000);
    return () => clearInterval(timer);
  }, [demoMode, load]);

  useEffect(() => { setCheckin(null); }, [currentUserId, operator]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!users || !q) return users ?? [];
    return users.filter((u) =>
      [u.nickname, u.id, districtLabel(u.district), ...u.interests.map((i) => categoryLabel(i.category))]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }, [users, query]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    setFieldErrors({});
    try {
      setMessage({ tone: 'success', text: await action() });
    } catch (error) {
      if (error instanceof ApiError) setFieldErrors(error.fields);
      setMessage({ tone: 'error', text: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  const advance = (minutes: number) =>
    run(async () => {
      const next = await api<ClockState>('POST', '/api/demo/clock/advance', { minutes });
      setClock(next);
      return `시간을 ${minutes.toLocaleString('ko-KR')}분 넘겼습니다. 현재 데모 시각: ${formatSeoulDateTime(next.now)}`;
    });

  function submitCustom(event: FormEvent) {
    event.preventDefault();
    void advance(Number(customMinutes));
  }

  function submitSetAt(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      // datetime-local has no zone; the panel works in Asia/Seoul (UTC+9, no daylight saving).
      const next = await api<ClockState>('POST', '/api/demo/clock/set', { at: setAt ? `${setAt}:00+09:00` : '' });
      setClock(next);
      return `데모 시각을 ${formatSeoulDateTime(next.now)}(으)로 지정했습니다.`;
    });
  }

  const switchUser = (user: PublicProfile) =>
    run(async () => {
      await api<SessionResponse>('POST', '/api/demo/switch-user', { userId: user.id });
      await refresh();
      return `${user.nickname}(으)로 전환했습니다.`;
    });

  const verifyLedger = () =>
    run(async () => {
      const next = await api<DemoLedgerResponse>('GET', '/api/demo/ledger');
      setLedger(next);
      return next.verification.ok ? '장부 검증: 정상' : `장부 검증: 이상 — ${next.verification.discrepancy}`;
    });

  // A 관리자 재지급 adds ledger entries: show the verification of the ledger as it is now.
  const reloadLedger = useCallback(() => {
    api<DemoLedgerResponse>('GET', '/api/demo/ledger').then(setLedger, (e: unknown) =>
      setMessage({ tone: 'error', text: errorMessage(e) }),
    );
  }, []);

  const resolveRefund = (refundId: number, outcome: 'completed' | 'failed') =>
    run(async () => {
      const next = await api<DemoLedgerResponse>('POST', `/api/demo/refunds/${refundId}/resolve`, { outcome });
      setLedger(next);
      return outcome === 'completed'
        ? '이전 모의 환불을 완료 처리했습니다.'
        : '이전 모의 환불을 실패 처리했습니다. 토큰이 사용자에게 돌아갔습니다.';
    });

  const reset = () =>
    run(async () => {
      setConfirmReset(false);
      await api<ClockState>('POST', '/api/demo/reset');
      window.dispatchEvent(new Event(DEMO_DATA_RESET));
      await Promise.all([load(), refresh()]);
      return '초기 데이터로 되돌리고 시간을 실제 시간으로 맞췄습니다.';
    });

  if (!demoMode) {
    return (
      <div className="screen narrow">
        <PageHeader title="데모 패널" />
        <Notice tone="error">
          데모 모드가 꺼져 있어 데모 패널을 사용할 수 없습니다. (DEMO_MODE=on으로 서버를 다시 시작하세요)
        </Notice>
      </div>
    );
  }

  return (
    <div className="screen">
      <PageHeader title="데모 패널" description="시연 진행용 도구입니다. 실제 서비스에는 없는 화면입니다." />
      <DemoOperator users={users} onGranted={reloadLedger} />
      <Card title="기상 연동 모임 시연" actions={<SourceLabel>합성 데이터</SourceLabel>}>
        <div className="stack">
          {!operator && <Notice>위에서 운영자 모드를 켜면 시연 버튼을 사용할 수 있습니다.</Notice>}
          <div className="button-row">
            <Button disabled={busy || !operator} onClick={() => void run(async () => {
              const result = await api<{ created: number }>('POST', '/api/operator/matching/run');
              await load();
              return `매칭 완료 · 새 제안 ${result.created}개. 각 사용자로 전환해 매칭 화면에서 동의해 주세요.`;
            })}>매칭 다시 실행</Button>
            <Button disabled={busy || !operator} onClick={() => void run(async () => {
              await api<DataModeResponse>('POST', '/api/operator/data-mode', { scenario: 'storm-week' });
              const result = await api<RecheckResponse>('POST', '/api/operator/weather/recheck');
              await load();
              return `악천후 전환·재판정 완료 · ${result.results.filter((r) => r.outcome === 'cancelled').length}개 취소. ${result.results.map((r) => r.summary).join(' ')}`;
            })}>악천후로 전환·재판정</Button>
          </div>
          <Field label="우천취소할 경기" htmlFor="rainout-game">
            <select id="rainout-game" value={gameId} disabled={busy} onChange={(e) => setGameId(e.target.value)}>
              <option value="">경기를 선택하세요</option>
              {games.map((g) => <option key={g.id} value={g.id}>{g.homeTeam} vs {g.awayTeam} · {formatSeoulDateTime(g.startsAt)}{g.status === 'rainout' ? ' · 취소됨' : ''}</option>)}
            </select>
          </Field>
          <Button disabled={busy || !operator || !gameId} onClick={() => void run(async () => {
            const result = await api<RainoutResult>('POST', `/api/operator/baseball/games/${gameId}/rainout`, { source: '로컬 시연 운영자 입력 (합성 데이터)' });
            await load();
            return `야구 우천취소 · ${result.cancelledMeetings}개 모임 전액 반환, ${result.releasedProposals}개 제안 해제${result.declared ? '' : ' (이미 처리됨)'}.`;
          })}>야구 우천취소</Button>
          <Field label="출석 코드를 볼 모임" htmlFor="checkin-meeting">
            <select id="checkin-meeting" value={meetingId} disabled={busy} onChange={(e) => { setMeetingId(e.target.value); setCheckin(null); }}>
              <option value="">모임을 선택하세요</option>
              {meetings.map((m) => <option key={m.id} value={m.id}>{categoryLabel(m.category)} · {formatSeoulDateTime(m.startsAt)} · {m.id}</option>)}
            </select>
          </Field>
          {meetings.length === 0 && <p className="muted">전원 동의로 모임을 확정한 뒤 목록을 새로고침해 주세요.</p>}
          <Button disabled={busy || !operator || !meetingId} onClick={() => void run(async () => {
            setCheckin(await api<CheckinCodeResponse>('GET', `/api/operator/meetings/${meetingId}/checkin-code`));
            return '출석 코드를 표시했습니다. 각 참여자는 출석 시간에 자기 모임 화면에서 입력해 주세요.';
          })}>출석 코드 보기</Button>
          {operator && checkin && <p role="status">현장 코드: <code>{checkin.code}</code></p>}
          <Button variant="secondary" disabled={busy} onClick={() => void run(async () => { await load(); return '목록을 갱신했습니다.'; })}>목록 새로고침</Button>
        </div>
      </Card>
      <DemoAttendance />
      <IntegrationStatus />
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      <div className="grid">
        <Card title="시간 넘기기">
          <p className="clock-now">{clock ? formatSeoulDateTime(clock.now) : '불러오는 중…'}</p>
          <p className="muted small">{clock ? `데모 시각 (Asia/Seoul) · ${offsetText(clock.offsetMs)}` : ''}</p>
          <div className="button-row">
            {QUICK_ADVANCE.map((q) => (
              <Button key={q.minutes} variant="secondary" disabled={busy} onClick={() => void advance(q.minutes)}>
                {q.label}
              </Button>
            ))}
          </div>
          <form className="inline-form" onSubmit={submitCustom}>
            <Field label="직접 입력 (분)" htmlFor="demo-minutes" error={fieldErrors.minutes}>
              <input
                id="demo-minutes"
                inputMode="numeric"
                value={customMinutes}
                onChange={(e) => setCustomMinutes(e.target.value)}
              />
            </Field>
            <Button type="submit" disabled={busy}>
              넘기기
            </Button>
          </form>
          <form className="inline-form" onSubmit={submitSetAt}>
            <Field label="시각 지정" htmlFor="demo-set-at" error={fieldErrors.at}>
              <input
                id="demo-set-at"
                type="datetime-local"
                value={setAt}
                onFocus={() => clock && !setAt && setSetAt(toSeoulInputValue(clock.now))}
                onChange={(e) => setSetAt(e.target.value)}
              />
            </Field>
            <Button type="submit" variant="secondary" disabled={busy}>
              지정
            </Button>
          </form>
        </Card>

        <Card title="초기화">
          <p className="muted">
            모든 데이터를 처음 시드 상태로 되돌리고 데모 시각을 실제 시간으로 맞춥니다. 로그인 상태는 유지됩니다.
          </p>
          {confirmReset ? (
            <div className="confirm">
              <p>
                <strong>정말 초기화할까요?</strong> 지금까지의 변경 내용이 모두 사라집니다.
              </p>
              <div className="button-row">
                <Button variant="danger" disabled={busy} onClick={() => void reset()}>
                  초기화 실행
                </Button>
                <Button variant="secondary" disabled={busy} onClick={() => setConfirmReset(false)}>
                  취소
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="danger" block disabled={busy} onClick={() => setConfirmReset(true)}>
              초기화
            </Button>
          )}
        </Card>
      </div>

      <div className="grid">
        <Card title="토큰 장부">
          {ledger ? (
            <>
              <p className={`ledger-status ${ledger.verification.ok ? 'ledger-ok' : 'ledger-bad'}`} role="status">
                {ledger.verification.ok ? '장부 검증: 정상' : `장부 검증: ${ledger.verification.discrepancy}`}
              </p>
              <dl className="facts">
                <dt>미배분</dt>
                <dd>
                  {ledger.verification.totals.unallocated.toLocaleString('ko-KR')}토큰{' '}
                  <span className="muted small">보상 후 남은 토큰</span>
                </dd>
                <dt>지급 − 이전 환불</dt>
                <dd>
                  {(ledger.verification.totals.topups - ledger.verification.totals.refunds).toLocaleString('ko-KR')}토큰
                </dd>
                <dt>장부 항목</dt>
                <dd>{ledger.verification.entries.toLocaleString('ko-KR')}건</dd>
              </dl>
            </>
          ) : (
            <p className="muted">불러오는 중…</p>
          )}
          <Button variant="secondary" disabled={busy} onClick={() => void verifyLedger()}>
            다시 검증
          </Button>
        </Card>

        {ledger && ledger.pendingRefunds.length > 0 && (
          <Card title="이전 모의 환불 처리" actions={<SourceLabel>이전 기록</SourceLabel>}>
            <p className="muted small">
              전환 이전에 요청되어 아직 처리되지 않은 모의 환불입니다. 새 환불 요청은 받지 않으며, 남은 요청의 결과만
              여기서 정합니다.
            </p>
            <ul className="refund-list">
              {ledger.pendingRefunds.map((r) => (
                <li key={r.id} className="refund-row">
                  <span>
                    <strong>{r.nickname}</strong> · {r.amount.toLocaleString('ko-KR')}토큰
                    <span className="muted small"> · {formatSeoulDateTime(r.requestedAt)}</span>
                  </span>
                  <span className="button-row">
                    <Button variant="secondary" disabled={busy} onClick={() => void resolveRefund(r.id, 'completed')}>
                      완료 처리
                    </Button>
                    <Button variant="danger" disabled={busy} onClick={() => void resolveRefund(r.id, 'failed')}>
                      실패 처리
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>

      <Card title="사용자 전환" actions={<SourceLabel>데모 계정</SourceLabel>}>
        <Field label="검색 (닉네임, 지역, 종목)" htmlFor="demo-user-search">
          <input
            id="demo-user-search"
            type="search"
            value={query}
            placeholder="예: 해운대, 서핑"
            onChange={(e) => setQuery(e.target.value)}
          />
        </Field>
        <p className="muted small">
          {users
            ? `${filtered.length}명 / 전체 ${users.length}명 · 누르면 바로 그 사용자로 접속합니다. 운영자 모드는 꺼진 상태로 시작합니다.`
            : '불러오는 중…'}
        </p>
        <ul className="user-list">
          {filtered.map((user) => (
            <li key={user.id}>
              <button
                type="button"
                className={`user-row${user.id === currentUserId ? ' current' : ''}`}
                disabled={busy}
                aria-current={user.id === currentUserId ? 'true' : undefined}
                onClick={() => void switchUser(user)}
              >
                <span className="user-row-main">
                  <strong>{user.nickname}</strong>
                  {user.featured && <Chip>대표 페르소나</Chip>}
                  {user.id === currentUserId && <Chip>현재 사용자</Chip>}
                </span>
                <span className="muted small">
                  {districtLabel(user.district)} · {user.id}
                </span>
                <InterestChips interests={user.interests} />
              </button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
