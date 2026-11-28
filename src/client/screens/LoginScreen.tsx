// FR-01 로그인: 데모 계정을 한 번 눌러 접속한다. 비밀번호도 외부 계정 연결도 없다.
import { useCallback, useEffect, useState } from 'react';
import { districtLabel } from '../../shared/domain.ts';
import type { PersonasResponse, PublicProfile, SessionResponse } from '../../shared/api.ts';
import { api, errorMessage } from '../api.ts';
import { DemoTokenNotice } from '../components/DemoTokenNotice.tsx';
import { InterestChips } from '../components/InterestChips.tsx';
import { Button, Card, Notice, PageHeader } from '../components/ui.tsx';
import { useSession } from '../session.tsx';
import '../styles/login.css';

export function LoginScreen() {
  const { refresh } = useSession();

  const [personas, setPersonas] = useState<PublicProfile[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  /** The account being logged in to. */
  const [pending, setPending] = useState<string | null>(null);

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
    setPending(userId);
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

      <Card title="데모 계정으로 시작">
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
        {personas?.length === 0 && <p className="muted">준비된 데모 계정이 없습니다. 데모 패널에서 초기화해 주세요.</p>}
        <ul className="persona-list">
          {personas?.map((user) => (
            <li key={user.id}>
              <button type="button" className="persona" disabled={busy} onClick={() => void login(user.id)}>
                <span className="persona-name">{user.nickname}</span>
                <span className="muted small">{districtLabel(user.district)}</span>
                {user.intro && <span className="persona-intro">{user.intro}</span>}
                <InterestChips interests={user.interests} />
                {pending === user.id && <span className="muted small">접속 중…</span>}
              </button>
            </li>
          ))}
        </ul>
      </Card>

    </div>
  );
}
