import { useCallback, useEffect, useState } from 'react';
import type { MarineDataStatus } from '../../shared/marine.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { api, errorMessage } from '../api.ts';
import { DataSourceLabel } from '../components/DataSourceLabel.tsx';
import { Button, Card, Notice, SourceLabel } from '../components/ui.tsx';
import { deviceStatus } from '../device-status.ts';

interface StatusRow {
  name: string;
  mode: string;
  detail: string;
}

/** Modes that are a real connection or a real device; everything else is demo, synthetic or 미연결. */
const REAL_MODES = new Set(['실제 연결', '실제', '실시간 공공데이터']);

export function IntegrationStatus() {
  const [rows, setRows] = useState<StatusRow[]>([]),
    [marine, setMarine] = useState<MarineDataStatus | null>(null),
    [error, setError] = useState('');
  const [devices, setDevices] = useState(deviceStatus);
  useEffect(() => {
    const update = () => setDevices(deviceStatus());
    window.addEventListener('device-status-changed', update);
    return () => window.removeEventListener('device-status-changed', update);
  }, []);
  const load = useCallback(async () => {
    try {
      const data = await api<{ rows: StatusRow[]; marine: MarineDataStatus }>('GET', '/api/demo/integrations');
      setRows(data.rows);
      setMarine(data.marine);
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);
  const deviceRows: StatusRow[] = [
    {
      name: '기기 위치',
      ...(devices.location ?? {
        mode: '실제',
        detail:
          typeof navigator.geolocation !== 'undefined'
            ? '브라우저 지원 · 아직 요청 안 함'
            : '이 브라우저에서 지원 안 됨',
      }),
    },
    {
      name: '카메라 QR',
      ...(devices.camera ?? {
        mode: '실제',
        detail: window.isSecureContext ? '보안 연결 · 아직 요청 안 함' : 'HTTPS 연결 필요 · 아직 요청 안 함',
      }),
    },
  ];
  return (
    <Card
      title="외부 연동 상태"
      actions={
        <Button variant="secondary" onClick={() => void load()}>
          새로고침
        </Button>
      }
    >
      {error && (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      )}
      {rows.length === 0 && !error && <p>서버 연동 상태 불러오는 중…</p>}
      {marine && (
        <Notice tone="info">
          <p>
            해양·기상·이동시간 자료: <strong>{marine.modeLabel}</strong>
            {marine.collecting ? ' · 수집 중' : ''}
            {marine.lastCollectedAt ? ` · 마지막 수집 ${formatSeoulDateTime(marine.lastCollectedAt)}` : ' · 아직 수집하지 않음'}
          </p>
          {marine.note && <p>{marine.note}</p>}
          {marine.mode.mode === 'fixed' && (
            <p>외부 API를 호출하지 않는 합성 데이터입니다. 실제 관측·예보나 기관 제공 자료가 아닙니다.</p>
          )}
          {marine.datasets.map((dataset) => (
            <DataSourceLabel
              key={dataset.dataset}
              source={{
                origin: dataset.origin,
                provider: dataset.provider,
                dataset: dataset.label,
                fetchedAt: dataset.lastSuccessAt,
              }}
            />
          ))}
        </Notice>
      )}
      <dl className="facts">
        {[...rows, ...deviceRows].map((r) => (
          <div key={r.name}>
            <dt>
              {r.name} <SourceLabel tone={REAL_MODES.has(r.mode) ? 'real' : 'mock'}>{r.mode}</SourceLabel>
            </dt>
            <dd>{r.detail}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
