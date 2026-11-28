// 모임: the overview decides the screen. A meeting from before the pivot keeps its own screen
// unchanged (also when the overview does not know the meeting: the legacy screen shows its own
// state); a current one (조건 탐색형·일정 고정형) gets the current meeting screen.
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router';
import type { MeetingOverview } from '../../shared/consent.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { Button, Notice } from '../components/ui.tsx';
import { LegacyMeetingScreen } from './LegacyMeetingScreen.tsx';
import { MarineMeetingScreen } from './MarineMeetingScreen.tsx';

export function MeetingScreen() {
  const id = useParams().meetingId ?? '';
  const [overview, setOverview] = useState<MeetingOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);

  const load = useCallback(async () => {
    try {
      setOverview(await api<MeetingOverview>('GET', `/api/meetings/${encodeURIComponent(id)}/overview`));
      setError(null);
      setUnknown(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setUnknown(true);
      else setError(errorMessage(e));
    }
  }, [id]);

  useEffect(() => {
    setOverview(null);
    setUnknown(false);
    void load();
  }, [load]);

  if (unknown) return <LegacyMeetingScreen />;
  if (overview?.id === id) {
    return overview.kind === 'legacy' ? <LegacyMeetingScreen /> : <MarineMeetingScreen overview={overview} onReload={load} />;
  }
  return (
    <div className="screen narrow">
      {error ? (
        <Notice tone="error">
          <p>{error}</p>
          <Button variant="secondary" onClick={() => void load()}>
            다시 시도
          </Button>
        </Notice>
      ) : (
        <p className="muted">불러오는 중…</p>
      )}
    </div>
  );
}
