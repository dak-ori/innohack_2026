// t08 — 노쇼 확정과 정산 결과, 본인의 매칭 제한. Owned by that task; the meeting screen only places it.
import { useCallback, useEffect, useState } from 'react';
import type { NoShowSettlementView, SettlementMemberView } from '../../../shared/noshow-settlement.ts';
import { formatSeoulDateTime } from '../../../shared/time.ts';
import { api, errorMessage } from '../../api.ts';
import { Card, Notice } from '../../components/ui.tsx';
import type { MeetingSectionProps } from './section.ts';
import '../../styles/settlement.css';

/** The meeting settles by itself when the demo clock passes the attendance deadline; poll until it has. */
const POLL_MS = 5000;

const OUTCOME_LABELS: Record<SettlementMemberView['outcome'], string> = {
  pending: '출석 대기',
  attended: '출석',
  no_show: '노쇼',
  cancelled: '참여 취소',
};

function tokenLine(member: SettlementMemberView): string {
  const parts: string[] = [];
  if (member.returned > 0) parts.push(`반환 ${member.returned}`);
  if (member.forfeited > 0) parts.push(`몰수 ${member.forfeited}`);
  if (member.reward > 0) parts.push(`보상 +${member.reward}`);
  return parts.length > 0 ? parts.join(' · ') : '-';
}

export function SettlementSection({ meetingId, version }: MeetingSectionProps) {
  const [data, setData] = useState<NoShowSettlementView | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await api<NoShowSettlementView>('GET', `/api/meetings/${meetingId}/settlement`));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [meetingId]);

  useEffect(() => {
    void load();
  }, [load, version]);

  const waiting = data?.status === 'confirmed';
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  if (error) {
    return (
      <Card title="정산">
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      </Card>
    );
  }
  if (!data || data.status === 'cancelled') return null;

  return (
    <Card title="정산">
      {data.status === 'settled' ? (
        <>
          <table className="settlement-table">
            <thead>
              <tr>
                <th scope="col">멤버</th>
                <th scope="col">결과</th>
                <th scope="col">데모 토큰</th>
              </tr>
            </thead>
            <tbody>
              {data.members.map((member) => (
                <tr key={member.userId}>
                  <th scope="row">{member.nickname}</th>
                  <td>{OUTCOME_LABELS[member.outcome]}</td>
                  <td>{tokenLine(member)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">
            미배분 {data.unallocated}토큰
            {data.settledAt && ` · 정산 ${formatSeoulDateTime(data.settledAt)}`}
          </p>
        </>
      ) : (
        <p>출석 마감({formatSeoulDateTime(data.attendanceClosesAt)})이 지나면 미출석자는 노쇼로 확정되고 정산됩니다.</p>
      )}
      {data.restrictedUntil && (
        <Notice tone="error">
          <p>노쇼로 7일간 매칭이 제한됩니다 ({formatSeoulDateTime(data.restrictedUntil)}까지)</p>
        </Notice>
      )}
    </Card>
  );
}
