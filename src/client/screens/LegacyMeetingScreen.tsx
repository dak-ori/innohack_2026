import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { attendanceLabel, type MeetingAttendance } from '../../shared/attendance.ts';
import { categoryLabel, districtLabel } from '../../shared/domain.ts';
import { formatSeoulDateTime, formatSeoulRange } from '../../shared/time.ts';
import { api, errorMessage } from '../api.ts';
import { Button, Card, Field, Notice, PageHeader, SourceLabel } from '../components/ui.tsx';
import { CameraQrScanner, FAILURE_MESSAGES } from '../components/CameraQrScanner.tsx';
import { useSession } from '../session.tsx';
import { MeetingSettlement } from './MeetingSettlement.tsx';
import { MeetingRatings } from './MeetingRatings.tsx';
import { recordDeviceStatus, cameraIdle } from '../device-status.ts';

export function LegacyMeetingScreen() {
  const id = useParams().meetingId ?? '';
  const { state } = useSession();
  const userId = state.status === 'ready' ? state.session?.user.id : undefined;
  const demo = state.status === 'ready' && state.demoMode;
  const [data, setData] = useState<MeetingAttendance | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  const [code, setCode] = useState(''),
    [codeSource, setCodeSource] = useState<'camera' | 'typed'>('typed');
  const [latitude, setLatitude] = useState(''),
    [longitude, setLongitude] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await api<MeetingAttendance>('GET', `/api/meetings/${id}/attendance`));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);
  async function submit(kind: 'checkin' | 'presence', body: unknown) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api<MeetingAttendance>('POST', `/api/meetings/${id}/users/${userId}/${kind}`, body);
      setData(result);
      if (
        kind === 'checkin' &&
        (body as { factor?: string; source?: string }).factor === 'location' &&
        (body as { source?: string }).source === 'demo'
      )
        recordDeviceStatus('location', '데모 좌표로 위치 확인 요청 처리', '모의');
      setNotice(
        result.own.status === 'verified'
          ? '출석이 확인되어 예치금이 반환되었습니다.'
          : '확인 결과를 기록했습니다. 각 확인 결과를 확인해 주세요.',
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function location() {
    if (!navigator.geolocation) {
      recordDeviceStatus('location', '위치 API 지원 안 됨');
      setError('이 브라우저는 위치 확인을 지원하지 않습니다. 데모 모드에서는 모의 위치를 사용할 수 있습니다.');
      return;
    }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        recordDeviceStatus('location', '기기 위치 수신 성공');
        void submit('checkin', {
          factor: 'location',
          source: 'device',
          lat: p.coords.latitude,
          lng: p.coords.longitude,
        });
      },
      (e) => {
        recordDeviceStatus(
          'location',
          e.code === 1 ? '위치 권한 거절' : e.code === 3 ? '위치 요청 시간 초과' : '위치 수신 실패',
        );
        setBusy(false);
        setError('위치를 확인할 수 없습니다. 위치 권한과 HTTPS 연결을 확인하거나 데모 위치를 선택해 주세요.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }
  const remaining = data ? Math.ceil((Date.parse(data.startsAt) - Date.parse(data.now)) / 60000) : 0;
  const windowCountdown = data
    ? Date.parse(data.now) < Date.parse(data.opensAt)
      ? `체크인 시작까지 ${Math.ceil((Date.parse(data.opensAt) - Date.parse(data.now)) / 60000)}분`
      : Date.parse(data.now) <= Date.parse(data.closesAt)
        ? `체크인 마감까지 ${Math.max(0, Math.ceil((Date.parse(data.closesAt) - Date.parse(data.now)) / 60000))}분`
        : '체크인 시간이 종료되었습니다.'
    : '';
  return (
    <div className="screen narrow">
      <PageHeader
        title="모임 · 출석"
        description="출석 확인 후 예치금을 반환합니다. 미확인은 즉시 노쇼로 확정되지 않습니다."
      />
      {error && (
        <Notice tone="error">
          <p>{error}</p>
          <Button onClick={() => void load()}>다시 시도</Button>
        </Notice>
      )}
      {notice && (
        <Notice tone="success">
          <p role="status">{notice}</p>
        </Notice>
      )}
      {!data ? (
        <p>불러오는 중…</p>
      ) : (
        <>
          <Card title={categoryLabel(data.category)}>
            <p>{formatSeoulRange(data.startsAt, data.endsAt)}</p>
            <p>{remaining > 0 ? `시작까지 ${remaining}분` : '모임 시작 시간이 지났습니다.'}</p>
            <p>{data.venue ? `${data.venue.name} · ${districtLabel(data.venue.district)}` : '온라인 모의 세션'}</p>
            {data.venue && (
              <p>
                {data.venue.address} <SourceLabel>샘플 시설</SourceLabel>
              </p>
            )}
            <Link className="btn btn-secondary" to={`/chat/${id}`}>
              채팅방 열기
            </Link>
          </Card>
          <Card title="내 출석">
            <p>
              <strong>{attendanceLabel(data.own.status)}</strong> · 예치금 {data.own.returned ? '반환 완료' : '보관 중'}
            </p>
            {data.own.mock && <SourceLabel>모의 출석 기록</SourceLabel>}
            {data.venue ? (
              <>
                <p className="small">체크인: {formatSeoulRange(data.opensAt, data.closesAt)}</p>
                <p role="timer">{windowCountdown}</p>
                <p>
                  장소 반경 200m 위치: {data.own.locationOk ? '확인' : '미확인'} · 현장 코드:{' '}
                  {data.own.codeOk ? '확인' : '미확인'}
                </p>
                <Button disabled={busy || data.own.status !== 'pending'} onClick={location}>
                  기기 위치 확인
                </Button>
                {demo && data.own.demoLocation && (
                  <Button
                    disabled={busy}
                    variant="secondary"
                    onClick={() => void submit('checkin', { factor: 'location', source: 'demo' })}
                  >
                    운영자가 지정한 데모 위치 사용
                  </Button>
                )}
                {demo && (
                  <div className="button-row">
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void submit('checkin', {
                          factor: 'location',
                          source: 'demo',
                          lat: data.venue?.lat,
                          lng: data.venue?.lng,
                        })
                      }
                    >
                      데모 위치: 장소
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void submit('checkin', {
                          factor: 'location',
                          source: 'demo',
                          lat: (data.venue?.lat ?? 0) + 0.009,
                          lng: data.venue?.lng,
                        })
                      }
                    >
                      데모 위치: 약 1km 밖
                    </Button>
                  </div>
                )}
                {demo && (
                  <details>
                    <summary>데모 좌표 직접 입력</summary>
                    <Field label="위도" htmlFor="latitude">
                      <input
                        id="latitude"
                        type="number"
                        step="any"
                        value={latitude}
                        onChange={(e) => setLatitude(e.target.value)}
                      />
                    </Field>
                    <Field label="경도" htmlFor="longitude">
                      <input
                        id="longitude"
                        type="number"
                        step="any"
                        value={longitude}
                        onChange={(e) => setLongitude(e.target.value)}
                      />
                    </Field>
                    <Button
                      disabled={busy || !latitude || !longitude}
                      onClick={() =>
                        void submit('checkin', {
                          factor: 'location',
                          source: 'demo',
                          lat: Number(latitude),
                          lng: Number(longitude),
                        })
                      }
                    >
                      입력한 데모 위치 확인
                    </Button>
                  </details>
                )}
                <CameraQrScanner
                  value={code}
                  onChange={(value, source) => {
                    setCode(value);
                    setCodeSource(source ?? 'typed');
                    if (source === 'typed') recordDeviceStatus('camera', '직접 코드 입력 · 모의 출석 기록', '모의');
                  }}
                  onStatusChange={(status) => {
                    if (status.status === 'idle') {
                      cameraIdle();
                      return;
                    }
                    recordDeviceStatus(
                      'camera',
                      status.status === 'detected'
                        ? '카메라 QR 인식 성공'
                        : status.status === 'failed'
                          ? FAILURE_MESSAGES[status.reason]
                          : status.status === 'scanning'
                            ? '카메라 QR 스캔 중'
                            : status.status === 'starting'
                              ? '카메라 시작 중'
                              : '대기',
                      '실제',
                      status.status === 'starting' || status.status === 'scanning',
                    );
                  }}
                />
                <Button
                  disabled={busy || !code || data.own.status !== 'pending'}
                  onClick={() => void submit('checkin', { factor: 'code', source: codeSource, code })}
                >
                  현장 코드 확인
                </Button>
                <p className="small muted">직접 코드 입력 또는 데모 위치를 사용하면 모의 출석 기록으로 표시합니다.</p>
              </>
            ) : (
              <>
                <SourceLabel>모의 세션</SourceLabel>
                <p>
                  참여 {data.own.minutes.toFixed(1)}분 / 확인 기준 {data.own.requiredMinutes}분 (모임 시간의 50%)
                </p>
                <p>{data.own.joined ? '입장 중' : '퇴장 상태'}</p>
                <Button
                  disabled={
                    busy ||
                    (!data.own.joined &&
                      (data.status !== 'confirmed' || Date.parse(data.now) >= Date.parse(data.endsAt)))
                  }
                  onClick={() => void submit('presence', { action: data.own.joined ? 'leave' : 'join' })}
                >
                  {data.own.joined ? '세션 퇴장' : '세션 입장'}
                </Button>
              </>
            )}
            <details>
              <summary>내 확인 기록</summary>
              {data.own.attempts.length === 0 ? (
                <p>아직 확인 기록이 없습니다.</p>
              ) : (
                <ul>
                  {data.own.attempts.map((a, i) => (
                    <li key={i}>
                      {formatSeoulDateTime(a.createdAt)} ·{' '}
                      {a.factor === 'location' ? '위치 인증' : a.factor === 'code' ? 'QR 인증' : '세션'} ·{' '}
                      {(
                        {
                          passed: '확인 성공',
                          outside_radius: '장소 범위 밖',
                          wrong_code: '코드 불일치',
                          join: '입장',
                          leave: '퇴장',
                        } as Record<string, string>
                      )[a.result] ?? a.result}{' '}
                      ·{' '}
                      <SourceLabel tone={a.source === 'device' || a.source === 'camera' ? 'real' : 'mock'}>
                        {(
                          {
                            device: '기기 위치',
                            camera: '카메라 QR',
                            demo: '모의 출석 기록',
                            typed: '모의 출석 기록',
                            mock_session: '모의 세션',
                          } as Record<string, string>
                        )[a.source] ?? a.source}
                      </SourceLabel>
                      {a.distance !== null && ` · ${Math.round(a.distance)}m`}
                    </li>
                  ))}
                </ul>
              )}
            </details>
          </Card>
          <Card title="멤버 출석">
            <ul>
              {data.members.map((m) => (
                <li key={m.userId}>
                  {m.nickname} · {attendanceLabel(m.status)}
                </li>
              ))}
            </ul>
          </Card>
          {data.weather && (
            <Card title="기상 · 해황">
              <SourceLabel tone={data.weather.source === 'live' ? 'real' : 'mock'}>{data.weather.label}</SourceLabel>
              <p>
                기온 {data.weather.values.temperatureC}°C · 강수확률 {data.weather.values.precipitationChancePercent}% ·
                바람 {data.weather.values.windSpeedMs}m/s
                {data.weather.values.waveHeightM !== undefined && ` · 파고 ${data.weather.values.waveHeightM}m`}
              </p>
              {data.weather.fallbackMessage && (
                <Notice>
                  <p>{data.weather.fallbackMessage}</p>
                </Notice>
              )}
              {data.weather.fetchedAt && (
                <p className="small">
                  조회 시각 {formatSeoulDateTime(data.weather.fetchedAt)} ·{' '}
                  {data.weather.cache === 'hit' ? '캐시 사용' : '새로 조회'}
                </p>
              )}
              {data.weather.attributionUrl && (
                <a href={data.weather.attributionUrl} target="_blank" rel="noreferrer">
                  Open-Meteo · CC BY 4.0
                </a>
              )}
            </Card>
          )}
          {userId && <MeetingSettlement meeting={data} userId={userId} onChange={load} />}
          {data.status === 'settled' && <MeetingRatings id={id} />}
        </>
      )}
    </div>
  );
}
