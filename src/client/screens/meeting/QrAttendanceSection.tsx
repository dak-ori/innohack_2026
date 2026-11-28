// t07 — 현장 코드 출석: the member enters the code shown on the presenter's screen. No location is asked for.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { attendanceLabel } from '../../../shared/attendance.ts';
import { checkinPhaseLabel, type CheckinResult, type QrAttendanceView } from '../../../shared/qr-attendance.ts';
import { formatSeoulDateTime, formatSeoulRange } from '../../../shared/time.ts';
import { api, ApiError, errorMessage } from '../../api.ts';
import { Button, Card, Field, Notice } from '../../components/ui.tsx';
import type { MeetingSectionProps } from './section.ts';

const CODE_INPUT = 'checkin-code';

export function QrAttendanceSection({ meetingId, version, onChanged }: MeetingSectionProps) {
  const [view, setView] = useState<QrAttendanceView | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [codeError, setCodeError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    try {
      setView(await api<QrAttendanceView>('GET', `/api/meetings/${meetingId}/qr-attendance`));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [meetingId]);

  // The window opens and closes with the demo clock, so the state is refreshed while the screen is open.
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load, version]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setCodeError('');
    setMessage('');
    try {
      const result = await api<CheckinResult>('POST', `/api/meetings/${meetingId}/checkin`, { code });
      setView(result.attendance);
      setMessage(result.message);
      setCode('');
      onChanged();
    } catch (e) {
      const field = e instanceof ApiError ? e.fields.code : undefined;
      if (field) setCodeError(field);
      else setError(errorMessage(e));
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!view) {
    return error ? (
      <Card title="현장 코드 출석">
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      </Card>
    ) : null;
  }

  const range = formatSeoulRange(view.opensAt, view.closesAt);
  return (
    <Card title="현장 코드 출석">
      <p>
        <strong>
          {checkinPhaseLabel(view.phase)}
          {view.phase === 'attended' && view.own.escrowReturned ? ` · 예치 ${view.escrowTokens}토큰 반환됨` : ''}
        </strong>
      </p>
      {view.phase === 'not_open' && <p>{formatSeoulDateTime(view.opensAt)}부터 출석할 수 있습니다.</p>}
      {view.phase === 'closed' && <p>내 출석 상태: {attendanceLabel(view.own.status)}</p>}
      {view.phase === 'cancelled' && <p>취소된 모임은 출석을 받지 않습니다.</p>}
      {view.phase !== 'cancelled' && <p className="small muted">출석 시간: {range}</p>}
      {message && (
        <Notice tone="success">
          <p>{message}</p>
        </Notice>
      )}
      {error && (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      )}
      {view.phase === 'open' && (
        <form className="stack" onSubmit={(event) => void submit(event)}>
          <Field label="현장 코드" htmlFor={CODE_INPUT} error={codeError}>
            <input
              id={CODE_INPUT}
              type="text"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={codeError ? true : undefined}
              aria-describedby={codeError ? `${CODE_INPUT}-error` : undefined}
            />
          </Field>
          <Button type="submit" disabled={busy || code.trim() === ''}>
            출석하기
          </Button>
        </form>
      )}
      {view.phase !== 'cancelled' && (
        <ul>
          {view.members.map((member, index) => (
            <li key={index}>
              {member.nickname} · {attendanceLabel(member.status)}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
