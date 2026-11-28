import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { MeetingAttendance } from '../../shared/attendance.ts';
import { attendanceLabel } from '../../shared/attendance.ts';
import type { CategoryId } from '../../shared/domain.ts';
import { categoryLabel } from '../../shared/domain.ts';
import { api, errorMessage } from '../api.ts';
import { Button, Card, Field, Notice, SourceLabel } from '../components/ui.tsx';
import { DEMO_DATA_RESET } from '../demo-events.ts';
import { DemoSettlement } from './DemoSettlement.tsx';

type DemoData = {
  code: string;
  qr: string;
  venue: MeetingAttendance['venue'];
  members: (MeetingAttendance & { userId: string })[];
};
export function DemoAttendance() {
  const [meetings, setMeetings] = useState<{ id: string; category: CategoryId; status: string; kind: string }[]>([]),
    [id, setId] = useState(''),
    [data, setData] = useState<DemoData | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [locationUser, setLocationUser] = useState(''),
    [lat, setLat] = useState(''),
    [lng, setLng] = useState(''),
    [message, setMessage] = useState('');
  const load = useCallback(async () => {
    try {
      const list = await api<{ meetings: typeof meetings }>('GET', '/api/demo/meetings');
      setMeetings(list.meetings.filter((m) => m.kind === 'legacy'));
      if (id) setData(await api<DemoData>('GET', `/api/demo/meetings/${id}/attendance`));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const reset = () => {
      setId('');
      setData(null);
      setLocationUser('');
      api<{ meetings: typeof meetings }>('GET', '/api/demo/meetings')
        .then((r) => setMeetings(r.meetings.filter((m) => m.kind === 'legacy')))
        .catch((e) => setError(errorMessage(e)));
    };
    window.addEventListener(DEMO_DATA_RESET, reset);
    return () => window.removeEventListener(DEMO_DATA_RESET, reset);
  }, []);
  async function action(path: string, body: unknown) {
    setBusy(true);
    setMessage('');
    try {
      await api('POST', `/api/demo/meetings/${id}/${path}`, body);
      await load();
      if (path === 'location')
        setMessage('데모 위치를 지정했습니다. 본인 모임 화면에서 지정된 데모 위치를 사용하세요.');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card
      title="모임 출석 도구"
      actions={
        <Button variant="secondary" onClick={() => void load()}>
          새로고침
        </Button>
      }
    >
      <SourceLabel>모의 출석 기록</SourceLabel>
      {error && (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      )}
      <Field label="모임 선택" htmlFor="demo-meeting">
        <select
          id="demo-meeting"
          value={id}
          onChange={(e) => {
            setId(e.target.value);
            setData(null);
          }}
        >
          <option value="">모임을 선택하세요</option>
          {meetings.map((m) => (
            <option key={m.id} value={m.id}>
              {categoryLabel(m.category)} · {m.id} · {m.status}
            </option>
          ))}
        </select>
      </Field>
      {meetings.length === 0 && <p>먼저 매칭을 확정해 주세요.</p>}
      {data && (
        <>
          <Link to={`/meetings/${id}`}>내 모임 화면</Link>
          {data.venue && (
            <>
              <img className="venue-qr" src={data.qr} alt="현장 출석 확인 QR 코드" />
              <p>
                현장 코드: <code>{data.code}</code>
              </p>
            </>
          )}
          {data.venue && (
            <section className="stack">
              <h3>데모 위치 지정</h3>
              <Field label="위치를 지정할 멤버" htmlFor="location-user">
                <select id="location-user" value={locationUser} onChange={(e) => setLocationUser(e.target.value)}>
                  <option value="">선택하세요</option>
                  {data.members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.members.find((u) => u.userId === m.userId)?.nickname}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="위도" htmlFor="demo-lat">
                <input id="demo-lat" type="number" step="any" value={lat} onChange={(e) => setLat(e.target.value)} />
              </Field>
              <Field label="경도" htmlFor="demo-lng">
                <input id="demo-lng" type="number" step="any" value={lng} onChange={(e) => setLng(e.target.value)} />
              </Field>
              <div className="button-row">
                <Button
                  disabled={busy || !locationUser}
                  onClick={() =>
                    void action('location', { userId: locationUser, lat: data.venue?.lat, lng: data.venue?.lng })
                  }
                >
                  장소로 지정
                </Button>
                <Button
                  disabled={busy || !locationUser}
                  onClick={() =>
                    void action('location', {
                      userId: locationUser,
                      lat: (data.venue?.lat ?? 0) + 0.009,
                      lng: data.venue?.lng,
                    })
                  }
                >
                  약 1km 밖
                </Button>
                <Button
                  disabled={busy || !locationUser || !lat || !lng}
                  onClick={() => void action('location', { userId: locationUser, lat: Number(lat), lng: Number(lng) })}
                >
                  좌표로 지정
                </Button>
              </div>
              {message && <p role="status">{message}</p>}
            </section>
          )}
          <div className="button-row">
            {(
              [
                ['open', '체크인 시작'],
                ['start', '모임 시작'],
                ['close', '체크인 종료 후'],
                ['end', '모임 종료 후'],
              ] as const
            ).map(([target, label]) => (
              <Button key={target} disabled={busy} variant="secondary" onClick={() => void action('clock', { target })}>
                {label}
              </Button>
            ))}
          </div>
          <ul>
            {data.members.map((m) => (
              <li key={m.userId}>
                <p>
                  {m.members.find((u) => u.userId === m.userId)?.nickname} · {attendanceLabel(m.own.status)}
                </p>
                {data.venue && (
                  <Button
                    disabled={busy || m.own.status !== 'pending'}
                    variant="secondary"
                    onClick={() => void action('verify', { userId: m.userId })}
                  >
                    가상 멤버 출석 확인
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <p className="small muted">
            가상 멤버 확인도 체크인 시간에만 가능합니다. 온라인 모임은 사용자 전환 후 세션에 입장하고 시간을 넘겨
            주세요.
          </p>
          <DemoSettlement id={id} members={data.members[0]?.members ?? []} onChange={load} />
        </>
      )}
    </Card>
  );
}
