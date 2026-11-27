import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { PRESETS, type ActivePreset } from '../../shared/presets.ts';
import { api, errorMessage } from '../api.ts';
import { Button, Card, Field, Notice } from '../components/ui.tsx';
import { useSession } from '../session.tsx';
export function DemoPresets() {
  const { refresh } = useSession();
  const [id, setId] = useState<string>(PRESETS[0].id),
    [active, setActive] = useState<ActivePreset | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    api<{ active: ActivePreset | null }>('GET', '/api/demo/presets')
      .then((r) => setActive(r.active))
      .catch((e) => setError(errorMessage(e)));
  }, []);
  async function load() {
    setBusy(true);
    setError('');
    try {
      const result = await api<{ preset: ActivePreset }>('POST', '/api/demo/presets', { id });
      setActive(result.preset);
      await refresh();
      window.dispatchEvent(new Event('demo-preset-loaded'));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="시연 프리셋">
      <Field label="시작할 시나리오" htmlFor="preset">
        <select id="preset" value={id} disabled={busy} onChange={(e) => setId(e.target.value)}>
          {PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </Field>
      <p className="small">
        불러오면 시연 데이터를 초기화하고 첫 페르소나로 로그인합니다. 언제든 다시 시작할 수 있습니다.
      </p>
      <Button disabled={busy} onClick={() => void load()}>
        {busy ? '시작 상태 준비 중…' : '데이터 초기화 · 시작 상태 불러오기'}
      </Button>
      {error && (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      )}
      {active && (
        <>
          <h3>{active.title}</h3>
          <ol>
            {active.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p>참가자: {active.userIds.join(', ')}</p>
          <div className="button-row">
            <Link className="btn btn-secondary" to={active.meetingId ? `/meetings/${active.meetingId}` : '/match'}>
              시연 화면 열기
            </Link>
            <Link className="btn btn-secondary" to="/">
              다음 할 일 보기
            </Link>
          </div>
        </>
      )}
    </Card>
  );
}
