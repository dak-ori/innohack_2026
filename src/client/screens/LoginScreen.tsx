// FR-01 로그인: 데모 계정을 한 번 눌러 접속하거나 새 데모 계정을 만든다. 비밀번호도 외부 계정 연결도 없다.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { districtLabel } from '../../shared/domain.ts';
import type { PersonasResponse, PublicProfile, SessionResponse } from '../../shared/api.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { DemoTokenNotice } from '../components/DemoTokenNotice.tsx';
import { InterestChips } from '../components/InterestChips.tsx';
import { basicsBody, EMPTY_BASICS, ProfileBasics, type BasicFields } from '../components/ProfileBasics.tsx';
import { Button, Card, Notice, PageHeader } from '../components/ui.tsx';
import { useSession } from '../session.tsx';
import '../styles/login.css';

/** What is being sent: a persona's id while logging in, or the new-account form. */
type Pending = { kind: 'login'; userId: string } | { kind: 'signup' } | null;

export function LoginScreen() {
  const { state, refresh } = useSession();
  const demoMode = state.status === 'ready' && state.demoMode;

  const [personas, setPersonas] = useState<PublicProfile[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [signup, setSignup] = useState<BasicFields>(EMPTY_BASICS);
  const [signupErrors, setSignupErrors] = useState<Record<string, string>>({});
  const [signupError, setSignupError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);

  const loadPersonas = useCallback(async () => {
    setLoadError(null);
    try {
      setPersonas((await api<PersonasResponse>('GET', '/api/auth/personas')).personas);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    void loadPersonas();
  }, [loadPersonas]);

  async function login(userId: string) {
    setPending({ kind: 'login', userId });
    setLoginError(null);
    try {
      await api<SessionResponse>('POST', '/api/auth/demo-login', { userId });
      // The session is now set: the route guard leaves this screen.
      await refresh();
    } catch (error) {
      setLoginError(errorMessage(error));
      setPending(null);
    }
  }

  async function submitSignup(event: FormEvent) {
    event.preventDefault();
    setPending({ kind: 'signup' });
    setSignupError(null);
    setSignupErrors({});
    try {
      await api<SessionResponse>('POST', '/api/auth/demo-signup', basicsBody(signup));
      await refresh();
    } catch (error) {
      if (error instanceof ApiError) setSignupErrors(error.fields);
      setSignupError(errorMessage(error));
      setPending(null);
    }
  }

  const busy = pending !== null;

  return (
    <div className="screen narrow">
      <PageHeader
        title="부울경 기상 연동 모임"
        description="낚시·서핑·SUP·스쿠버·야구 직관 — 날씨와 해황까지 맞는 날에 함께 갈 사람을 찾습니다."
      />
      <DemoTokenNotice>
        <p>이 서비스는 데모 토큰만 사용합니다. 결제·환불이 없습니다.</p>
      </DemoTokenNotice>

      <Card
        title="데모 계정으로 시작"
        actions={
          demoMode && (
            <Button variant="ghost" onClick={() => document.getElementById('signup-nickname')?.focus()}>
              새 데모 계정 만들기
            </Button>
          )
        }
      >
        <p className="muted small">계정을 누르면 바로 접속합니다. 비밀번호는 없습니다.</p>
        {loadError && (
          <Notice tone="error">
            <p>{loadError}</p>
            <Button variant="secondary" onClick={() => void loadPersonas()}>
              다시 시도
            </Button>
          </Notice>
        )}
        {loginError && <Notice tone="error">{loginError}</Notice>}
        {!personas && !loadError && <p className="muted">불러오는 중…</p>}
        {personas?.length === 0 && <p className="muted">준비된 데모 계정이 없습니다. 새 데모 계정을 만들어 주세요.</p>}
        <ul className="persona-list">
          {personas?.map((user) => (
            <li key={user.id}>
              <button type="button" className="persona" disabled={busy} onClick={() => void login(user.id)}>
                <span className="persona-name">{user.nickname}</span>
                <span className="muted small">{districtLabel(user.district)}</span>
                {user.intro && <span className="persona-intro">{user.intro}</span>}
                <InterestChips interests={user.interests} />
                {pending?.kind === 'login' && pending.userId === user.id && <span className="muted small">접속 중…</span>}
              </button>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="새 데모 계정 만들기">
        {demoMode ? (
          <form className="stack" onSubmit={(e) => void submitSignup(e)} noValidate>
            <p className="muted small">
              새 계정은 데모 토큰을 한 번 받습니다. 받은 수량은 가입 후 홈과 지갑에 표시됩니다. 출발지·종목별
              숙련도·근무표는 가입한 뒤 프로필에서 입력합니다.
            </p>
            <ProfileBasics idPrefix="signup" value={signup} errors={signupErrors} onChange={setSignup} />
            {signupError && <Notice tone="error">{signupError}</Notice>}
            <Button type="submit" block disabled={busy}>
              {pending?.kind === 'signup' ? '만드는 중…' : '계정 만들고 시작하기'}
            </Button>
          </form>
        ) : (
          <Notice>데모 모드가 꺼져 있어 새 데모 계정을 만들 수 없습니다.</Notice>
        )}
      </Card>
    </div>
  );
}
