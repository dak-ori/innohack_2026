import { useCallback, useEffect, useState } from 'react';
import type { RatingOptions } from '../../shared/ratings.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { api, errorMessage } from '../api.ts';
import { Button, Card, Field, Notice } from '../components/ui.tsx';

function RatingForm({
  id,
  member,
  onSaved,
}: {
  id: string;
  member: RatingOptions['members'][number];
  onSaved: () => Promise<void>;
}) {
  const [manner, setManner] = useState(3),
    [punctuality, setPunctuality] = useState(3),
    [skillFit, setSkillFit] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit() {
    setBusy(true);
    try {
      await api('POST', `/api/meetings/${id}/ratings/${member.userId}`, { manner, punctuality, skillFit });
      await onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>{member.nickname} 평가</h3>
      {error && (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      )}
      <Field label="매너" htmlFor={`manner-${member.userId}`}>
        <select id={`manner-${member.userId}`} value={manner} onChange={(e) => setManner(Number(e.target.value))}>
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n}점
            </option>
          ))}
        </select>
      </Field>
      <Field label="시간 엄수" htmlFor={`punctuality-${member.userId}`}>
        <select
          id={`punctuality-${member.userId}`}
          value={punctuality}
          onChange={(e) => setPunctuality(Number(e.target.value))}
        >
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n}점
            </option>
          ))}
        </select>
      </Field>
      <Field label="신청 수준과 비교한 실력" htmlFor={`skill-fit-${member.userId}`}>
        <select
          id={`skill-fit-${member.userId}`}
          value={skillFit}
          onChange={(e) => setSkillFit(Number(e.target.value))}
        >
          <option value={-1}>낮음</option>
          <option value={0}>적절</option>
          <option value={1}>높음</option>
        </select>
      </Field>
      <Button type="submit" disabled={busy}>
        평가 남기기
      </Button>
    </form>
  );
}
export function MeetingRatings({ id }: { id: string }) {
  const [data, setData] = useState<RatingOptions | null>(null),
    [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await api<RatingOptions>('GET', `/api/meetings/${id}/ratings`));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <Card title="평가 남기기">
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
          <p className="small">평가 기한: {formatSeoulDateTime(data.endsAt)} · 모임 종료 후 7일</p>
          {!data.available ? (
            <p>정산 완료 후 출석이 확인된 참가자가 기한 안에 평가할 수 있습니다.</p>
          ) : (
            data.members.map((m) =>
              m.rated ? (
                <p key={m.userId} role="status">
                  {m.nickname} 평가 완료
                </p>
              ) : (
                <RatingForm key={m.userId} id={id} member={m} onSaved={load} />
              ),
            )
          )}
        </>
      )}
    </Card>
  );
}
