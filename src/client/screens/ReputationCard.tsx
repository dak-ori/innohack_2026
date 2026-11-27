import { useCallback, useEffect, useState } from 'react';
import type { ReputationView } from '../../shared/settlement.ts';
import { api, errorMessage } from '../api.ts';
import { Button, Card, Notice } from '../components/ui.tsx';
export function ReputationCard({ userId }: { userId: string }) {
  const [data, setData] = useState<ReputationView | null>(null),
    [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await api<ReputationView>('GET', `/api/users/${userId}/reputation`));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [userId]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <Card title="매너 · 출석 이력">
      {error && (
        <Notice tone="error">
          <p>{error}</p>
          <Button onClick={() => void load()}>다시 시도</Button>
        </Notice>
      )}
      {!data ? (
        <p>불러오는 중…</p>
      ) : (
        <>
          <p>
            매너 평점 {data.manner.toFixed(1)} · 참석 {data.attended}회 · 노쇼 {data.noShow}회
          </p>
          <p>
            평가 평균 {data.baseManner.toFixed(1)} · 시간 엄수 {data.punctuality.toFixed(1)} · 받은 평가{' '}
            {data.ratingCount}개 · 실력 보정 {data.skillFit.toFixed(2)}
          </p>
          {data.penalties.length === 0 ? (
            <p>감점 이력이 없습니다.</p>
          ) : (
            <ul>
              {data.penalties.map((p) => (
                <li key={p.meetingId}>
                  {p.meetingId} · 노쇼 {p.points}점 · {p.status === 'active' ? '적용' : '복구'}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
