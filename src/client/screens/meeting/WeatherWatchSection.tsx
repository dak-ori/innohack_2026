// t05 — 기상 확인 상태와 기상 취소 근거. A 조건 탐색형 meeting shows its weather state in one line; after a
// 기상 취소 it shows the stored evidence (값·기준·출처) and that everybody got the whole escrow back
// without any 노쇼·감점·제한. Nothing is rendered for a meeting that is not 조건 탐색형.
import { useEffect, useState } from 'react';
import { ASSESSMENT_CAPTION } from '../../../shared/marine.ts';
import { formatSeoulDateTime } from '../../../shared/time.ts';
import type { MeetingWeatherView } from '../../../shared/weather-watch.ts';
import { api, errorMessage } from '../../api.ts';
import { AssessmentCard } from '../../components/AssessmentCard.tsx';
import { Card, Notice } from '../../components/ui.tsx';
import '../../styles/weather-watch.css';
import type { MeetingSectionProps } from './section.ts';

/** A cancellation is decided elsewhere (the operator's re-check), so the section looks again by itself. */
const REFRESH_MS = 5000;

export function WeatherWatchSection({ meetingId, version }: MeetingSectionProps) {
  const [view, setView] = useState<MeetingWeatherView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const next = await api<MeetingWeatherView>('GET', `/api/meetings/${encodeURIComponent(meetingId)}/weather`);
        if (!current) return;
        setView(next);
        setError(null);
      } catch (e) {
        if (current) setError(errorMessage(e));
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [meetingId, version]);

  if (!view) return error ? <Notice tone="error">기상 판정을 불러오지 못했습니다: {error}</Notice> : null;
  if (!view.watched) return null;

  if (view.cancellation) {
    const { cancelledAt, escrowTokens, evidence } = view.cancellation;
    return (
      <>
        <Card title="기상 취소">
          <div className="weather-cancelled" role="status">
            <strong className="weather-cancelled-title">이 모임은 기상 취소되었습니다</strong>
            <p>{evidence.notice}</p>
            <p>
              예치한 데모 토큰 {escrowTokens}개는 <strong>전원에게 전액 반환</strong>되었습니다. 노쇼·매너 감점·매칭
              제한은 없습니다.
            </p>
            <p className="muted small">
              취소 시각 {formatSeoulDateTime(cancelledAt)} · 재판정 시각 {formatSeoulDateTime(evidence.checkedAt)}
            </p>
          </div>
        </Card>
        <AssessmentCard assessment={evidence.assessment} placeName={view.placeName ?? undefined} />
      </>
    );
  }

  if (view.status !== 'confirmed') return null;
  return (
    <Card title="기상 확인">
      <p className={`weather-state weather-state-${view.state}`}>
        <strong>{view.stateLabel}</strong> — 최신 자료로 재판정해 기준에 못 미치면 기상 취소되고 예치 토큰은 전원
        전액 반환됩니다.
      </p>
      <p className="muted small">{ASSESSMENT_CAPTION}</p>
    </Card>
  );
}
