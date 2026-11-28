// Where a shown value came from: 실시간 공공데이터 / 마지막 캐시 / 합성 데이터 (고정 시나리오), with the
// provider, the 조회 시각 and — when the cache stands in — why. Shown next to every sea, weather
// and travel value, so a synthetic value is never read as an agency's data.
import { DATA_ORIGIN_LABELS, type DataOrigin } from '../../shared/marine.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { SourceLabel } from './ui.tsx';
import '../styles/marine.css';

/** A `SourceNote`, a `TravelEstimate` or a `DatasetStatus` all fit. */
export interface DataSourceInfo {
  origin: DataOrigin;
  provider: string;
  dataset?: string;
  fetchedAt: string | null;
  failure?: string | null;
}

export function DataSourceLabel({ source }: { source: DataSourceInfo }) {
  const name = source.dataset ? `${source.provider} · ${source.dataset}` : source.provider;
  return (
    <span className="data-source">
      <SourceLabel tone={source.origin === 'live' ? 'real' : 'mock'}>{DATA_ORIGIN_LABELS[source.origin]}</SourceLabel>
      <span className="data-source-text">
        {name} · {source.fetchedAt ? `조회 ${formatSeoulDateTime(source.fetchedAt)}` : '조회 기록 없음'}
      </span>
      {source.origin === 'cache' && (
        <span className="data-source-failure">마지막 캐시를 쓰는 사유: {source.failure ?? '사유 기록 없음'}</span>
      )}
    </span>
  );
}
