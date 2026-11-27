// FR-01 mock social login: provider buttons labeled "모의 로그인", then a demo-persona picker.
import { useEffect, useState } from 'react';
import { categoryLabel, districtLabel, LOGIN_PROVIDERS, providerLabel, type LoginProvider } from '../../shared/domain.ts';
import type { UserProfile } from '../../shared/api.ts';
import { api, errorMessage } from '../api.ts';
import { Button, Card, Chip, Notice, PageHeader, SourceLabel } from '../components/ui.tsx';
import { useSession } from '../session.tsx';

export function LoginScreen() {
  const { refresh } = useSession();
  const [provider, setProvider] = useState<LoginProvider | null>(null);
  const [personas, setPersonas] = useState<UserProfile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (!provider || personas) return;
    api<{ personas: UserProfile[] }>('GET', '/api/auth/personas')
      .then((data) => setPersonas(data.personas))
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [provider, personas]);

  async function login(userId: string) {
    if (!provider) return;
    setPending(userId);
    setError(null);
    try {
      await api('POST', '/api/auth/mock-login', { provider, userId });
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
      setPending(null);
    }
  }

  if (!provider) {
    return (
      <div className="screen narrow">
        <PageHeader
          title="부울경 매칭에 오신 것을 환영합니다"
          description="취미·운동을 함께할 사람을 조건과 매너 점수로 찾아 주는 부산·울산·경남 모임 매칭 서비스입니다."
        />
        <Card title="간편 로그인">
          <div className="stack">
            {LOGIN_PROVIDERS.map((p) => (
              <button key={p.id} type="button" className={`provider-btn provider-${p.id}`} onClick={() => setProvider(p.id)}>
                <span>{p.label}로 시작하기</span>
                <SourceLabel>모의 로그인</SourceLabel>
              </button>
            ))}
          </div>
          <p className="muted small">
            시연용 모의 로그인입니다. 실제 카카오·네이버·구글 계정과 연결되지 않으며, 준비된 데모 사용자 중 한 명으로 접속합니다.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="screen narrow">
      <PageHeader title="데모 사용자 선택" description={`${providerLabel(provider)} 모의 로그인 — 접속할 가상 사용자를 고르세요.`} />
      <div className="row">
        <Button variant="ghost" onClick={() => setProvider(null)}>
          ← 로그인 방식 다시 고르기
        </Button>
        <SourceLabel>모의 로그인</SourceLabel>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {!personas && !error && <p className="muted">불러오는 중…</p>}
      <ul className="persona-list">
        {personas?.map((user) => (
          <li key={user.id}>
            <button type="button" className="persona" disabled={pending !== null} onClick={() => void login(user.id)}>
              <span className="persona-name">{user.nickname}</span>
              <span className="muted small">{districtLabel(user.district)}</span>
              <span className="persona-intro">{user.intro}</span>
              <span className="chips">
                {user.interests.map((i) => (
                  <Chip key={i.category}>
                    {categoryLabel(i.category)} · 숙련도 {i.skill}
                  </Chip>
                ))}
              </span>
              {pending === user.id && <span className="muted small">접속 중…</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
