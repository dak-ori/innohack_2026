// A current meeting (조건 탐색형·일정 고정형): the summary — place, time, 집결지, members, escrow and the
// stored facts — then the sections each task owns, in a fixed order, and the link to the chat room.
// Every number is the meeting's stored one, sent by the API.
import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { depositTermLines, scoreLine, type MeetingOverview } from '../../shared/consent.ts';
import {
  baseballZoneLabel,
  cancelCauseLabel,
  categoryLabel,
  meetingKindLabel,
  meetingStatusLabel,
  weatherStateLabel,
} from '../../shared/domain.ts';
import { formatSeoulRange } from '../../shared/time.ts';
import { AssessmentCard } from '../components/AssessmentCard.tsx';
import { DemoTokenNotice } from '../components/DemoTokenNotice.tsx';
import { PlaceMapLink } from '../components/PlaceMapLink.tsx';
import { Card, Chip, Notice, PageHeader } from '../components/ui.tsx';
import { useServerFrames } from '../realtime.tsx';
import { BaseballSection } from './meeting/BaseballSection.tsx';
import { QrAttendanceSection } from './meeting/QrAttendanceSection.tsx';
import { SettlementSection } from './meeting/SettlementSection.tsx';
import { WeatherWatchSection } from './meeting/WeatherWatchSection.tsx';
import '../styles/consent.css';

const ESCROW_STATE: Record<MeetingOverview['escrow']['state'], string> = {
  held: '보관 중',
  returned: '반환 완료',
  forfeited: '몰수',
};

export function MarineMeetingScreen({ overview, onReload }: { overview: MeetingOverview; onReload: () => Promise<void> }) {
  const [version, setVersion] = useState(0);
  const changed = useCallback(() => {
    setVersion((v) => v + 1);
    void onReload();
  }, [onReload]);

  // A notification about this meeting (취소, 예치 반환, 정산) means its state changed elsewhere.
  useServerFrames((frame) => {
    if (frame.type === 'notification' && frame.notification.link === `/meetings/${overview.id}`) changed();
  });

  const { facts, place, terms } = overview;
  const section = { meetingId: overview.id, version, onChanged: changed };
  return (
    <div className="screen narrow">
      <PageHeader
        title={`${categoryLabel(overview.category)} 모임`}
        description={`${meetingKindLabel(overview.kind)} · ${formatSeoulRange(overview.startsAt, overview.endsAt)}`}
      />
      {overview.cancel && (
        <Notice tone="error">
          <p>
            <strong>{cancelCauseLabel(overview.cancel.cause)}</strong> — 모임이 취소되었습니다. 예치한 데모 토큰은 전액 반환되며
            노쇼·감점·매칭 제한이 없습니다.
          </p>
        </Notice>
      )}
      <Card
        title="모임 요약"
        actions={<span className={`status-chip${overview.status === 'confirmed' ? ' status-matched' : ''}`}>{meetingStatusLabel(overview.status)}</span>}
      >
        <div className="stack proposal">
          {place && <PlaceMapLink place={place} />}
          {overview.zone && <p>응원 구역 {baseballZoneLabel(overview.zone)}</p>}
          <ul className="member-list">
            {overview.members.map((m, i) => (
              <li key={`${i}-${m.nickname}`} className={`member${m.isMe ? ' member-me' : ''}`}>
                <strong>
                  {m.nickname}
                  {m.isMe && <span className="muted small"> (나)</span>}
                </strong>
                <span className="member-facts">
                  <Chip>숙련도 {m.skill}</Chip>
                  <Chip>매너 {m.manner.toFixed(1)}</Chip>
                  {m.travelMinutes !== null && <Chip>편도 이동 {m.travelMinutes}분</Chip>}
                </span>
              </li>
            ))}
          </ul>
          <DemoTokenNotice>
            <p>
              내 예치 {overview.escrow.amount}토큰 · <strong>{ESCROW_STATE[overview.escrow.state]}</strong>
            </p>
          </DemoTokenNotice>
          {overview.weatherState !== 'none' && <p className="small">기상 확인 상태: {weatherStateLabel(overview.weatherState)}</p>}
          {facts?.kind === 'conditional' && <p className="small">매칭 점수: {scoreLine(facts.score)}</p>}
          <Link className="btn btn-primary" to={`/chat/${overview.id}`}>
            채팅방 열기
          </Link>
        </div>
      </Card>
      {facts?.kind === 'conditional' && <AssessmentCard assessment={facts.assessment} placeName={place?.name} />}
      <WeatherWatchSection {...section} />
      <BaseballSection overview={overview} />
      <QrAttendanceSection {...section} />
      <SettlementSection {...section} />
      {terms && (
        <Card title="이 모임의 예치 조건">
          <ul className="term-list">
            {depositTermLines(terms).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Card>
      )}
      <Link className="btn btn-secondary" to={`/chat/${overview.id}`}>
        채팅방으로 이동
      </Link>
    </div>
  );
}
