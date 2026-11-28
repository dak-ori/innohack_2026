// 내 매칭 요청: status, and for a matched request the group view — members, teams, time, 샘플 시설,
// 샘플 이동시간, 매칭 이유, escrow. A request in a category from before the pivot keeps its label with
// an "이전 기록" chip. A request short of tokens ("데모 토큰 부족") is resumed by its owner after a
// 관리자 재지급; waiting and short requests can be withdrawn.
// A current request (조건 탐색형·일정 고정형) shows its confirmed conditions, how they were entered,
// why it still waits, and links to its meeting once matched.
import { useState } from 'react';
import { Link } from 'react-router';
import type { LegacyRequestView, MatchRequestView, MeetingView } from '../../shared/api.ts';
import type { CurrentRequestView } from '../../shared/matching.ts';
import { categoryLabel, categoryOf, districtLabel, requestStatusLabel, waitingReasonLabel } from '../../shared/domain.ts';
import { reasonLines } from '../../shared/match-text.ts';
import { formatSeoulDateTime, formatSeoulRange } from '../../shared/time.ts';
import { MatchSummary } from '../components/MatchSummary.tsx';
import { TokenShortage } from '../components/TokenShortage.tsx';
import { Button, Chip, Notice, SourceLabel } from '../components/ui.tsx';

export interface RequestActions {
  busy: boolean;
  withdraw(request: MatchRequestView): void;
  resume(request: MatchRequestView): void;
}

const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;

function Members({ meeting }: { meeting: MeetingView }) {
  const teamed = meeting.members.some((m) => m.team !== null);
  const groups = teamed
    ? ([1, 2] as const).map((team) => ({
        title: team === 1 ? 'A팀' : 'B팀',
        members: meeting.members.filter((m) => m.team === team),
      }))
    : [{ title: null, members: meeting.members }];
  return (
    <div className="team-grid">
      {groups.map((g) => (
        <div key={g.title ?? 'all'} className="team">
          {g.title && (
            <h4>
              {g.title} <span className="muted small">숙련도 합 {g.members.reduce((s, m) => s + m.skill, 0)}</span>
            </h4>
          )}
          <ul className="member-list">
            {g.members.map((m, i) => (
              <li key={`${i}-${m.nickname}`} className={`member${m.isMe ? ' member-me' : ''}`}>
                <strong>
                  {m.nickname}
                  {m.isMe && <span className="muted small"> (나)</span>}
                </strong>
                <span className="member-facts">
                  <Chip>숙련도 {m.skill}</Chip>
                  <Chip>매너 {m.manner.toFixed(1)}</Chip>
                  <Chip>시간 엄수 {(m.punctuality ?? 3).toFixed(1)}</Chip>
                  <Chip>
                    참석 {m.attended ?? 0} · 노쇼 {m.noShow ?? 0}
                  </Chip>
                  <Chip>{m.ageBand}</Chip>
                </span>
                {m.travelMinutes !== null && (
                  <span className="row small">
                    이동 {m.travelMinutes}분 <SourceLabel>샘플 이동시간</SourceLabel>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function MeetingPanel({ meeting }: { meeting: MeetingView }) {
  return (
    <div className="meeting">
      <dl className="facts">
        <dt>모임 시간</dt>
        <dd>{formatSeoulRange(meeting.startsAt, meeting.endsAt)}</dd>
        <dt>장소</dt>
        <dd>
          {meeting.venue ? (
            <span className="row">
              {meeting.venue.name} · {districtLabel(meeting.venue.district)}
              {/* The facility fee of a sample venue recorded before the pivot; it is not a token price. */}
              {meeting.venue.costKrw > 0 && ` · 시설 이용료 1인 ${krw(meeting.venue.costKrw)}`}
              <SourceLabel>샘플 시설</SourceLabel>
            </span>
          ) : (
            '온라인 모임 (장소 없음)'
          )}
        </dd>
        <dt>예치</dt>
        <dd>
          {meeting.escrow.held ? (
            <span className="status-chip status-matched">{meeting.escrow.amount}토큰 예치됨</span>
          ) : (
            <span className="status-chip status-needs_charge">예치 안 됨</span>
          )}
        </dd>
      </dl>
      <h4>멤버 {meeting.members.length}명</h4>
      <Members meeting={meeting} />
      <h4>매칭 이유 · 최초 확정 기준</h4>
      <MatchSummary meetingId={meeting.id} />
      <ul className="reason-list">
        {reasonLines(meeting.reasons).map((line) => (
          <li key={line.label}>
            <strong>{line.label}</strong> {line.text}
          </li>
        ))}
      </ul>
      <p className="muted small">조건과 점수로 계산한 결과입니다. (매칭 점수 {meeting.reasons.score.toFixed(2)})</p>
      <div className="button-row">
        <Link className="btn btn-secondary" to={`/meetings/${meeting.id}`}>
          모임 · 출석
        </Link>
        <Link className="btn btn-secondary" to={`/chat/${meeting.id}`}>
          채팅방
        </Link>
      </div>
    </div>
  );
}

function WithdrawButton({ request, actions }: { request: MatchRequestView; actions: RequestActions }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button variant="ghost" disabled={actions.busy} onClick={() => setAsking(true)}>
        대기 취소
      </Button>
    );
  }
  return (
    <div className="confirm-box">
      <p>대기를 취소할까요? 아직 예치된 토큰이 없어서 토큰은 움직이지 않습니다.</p>
      <div className="button-row">
        <Button variant="secondary" onClick={() => setAsking(false)}>
          계속 대기
        </Button>
        <Button variant="danger" disabled={actions.busy} onClick={() => actions.withdraw(request)}>
          대기 취소
        </Button>
      </div>
    </div>
  );
}

function ResumePanel({ request, actions, detail }: { request: MatchRequestView; actions: RequestActions; detail: string }) {
  return (
    <TokenShortage detail={detail}>
      <p className="small">재지급을 받은 뒤 다시 대기열에 넣으면 처음 등록한 순서 그대로 이어집니다.</p>
      <div className="button-row">
        <Button disabled={actions.busy} onClick={() => actions.resume(request)}>
          다시 대기열에 넣기
        </Button>
        <Link to="/wallet" className="btn btn-secondary">
          지갑에서 잔액 확인
        </Link>
      </div>
    </TokenShortage>
  );
}

function CurrentRequestCard({ request, actions }: { request: CurrentRequestView; actions: RequestActions }) {
  const waiting = request.waiting;
  return (
    <article className="request card">
      <div className="card-head">
        <h3 className="card-title row">
          {categoryLabel(request.category)}
          <Chip>{request.source === 'ai' ? 'AI 정리 → 직접 확인' : '직접 입력'}</Chip>
        </h3>
        <span className={`status-chip status-${request.status}`}>{requestStatusLabel(request.status)}</span>
      </div>
      <ul className="muted small request-summary">
        {request.summary.map((line) => (
          <li key={line}>{line}</li>
        ))}
        <li>등록 {formatSeoulDateTime(request.createdAt)}</li>
      </ul>
      {request.status === 'waiting' &&
        (waiting?.reason ? (
          <p>
            <strong>{waitingReasonLabel(waiting.reason)}</strong>
            <span className="muted small">
              {' '}
              (함께할 수 있는 대기 {waiting.compatible}명 / 최소 {waiting.needed}명)
            </span>
          </p>
        ) : (
          <p className="muted">대기열에 등록되어 있습니다. 다음 매칭 계산에서 모임을 찾습니다.</p>
        ))}
      {request.status === 'proposed' && <p>모임 제안이 도착했습니다. 아래 제안에서 내용을 확인하고 답해 주세요.</p>}
      {request.status === 'on_hold' && <p className="muted">매칭 제한이 끝날 때까지 이 요청은 보류됩니다.</p>}
      {request.status === 'needs_charge' && (
        <ResumePanel request={request} actions={actions} detail="예치할 토큰이 모자라 이 요청은 대기열에서 빠져 있습니다." />
      )}
      {request.status === 'matched' && request.meetingId && (
        <div className="button-row">
          <Link className="btn btn-secondary" to={`/meetings/${request.meetingId}`}>
            모임 · 출석
          </Link>
          <Link className="btn btn-secondary" to={`/chat/${request.meetingId}`}>
            채팅방
          </Link>
        </div>
      )}
      {(request.status === 'waiting' || request.status === 'needs_charge') && (
        <WithdrawButton request={request} actions={actions} />
      )}
    </article>
  );
}

export function RequestCard({ request, actions }: { request: MatchRequestView; actions: RequestActions }) {
  return request.kind === 'legacy' ? (
    <LegacyRequestCard request={request} actions={actions} />
  ) : (
    <CurrentRequestCard request={request} actions={actions} />
  );
}

function LegacyRequestCard({ request, actions }: { request: LegacyRequestView; actions: RequestActions }) {
  const c = request.conditions;
  const failure = request.escrowFailure;
  const legacy = !categoryOf(request.category).selectable;
  return (
    <article className="request card">
      <div className="card-head">
        <h3 className="card-title row">
          {categoryLabel(request.category)}
          {legacy && <Chip>이전 기록</Chip>}
        </h3>
        <span className={`status-chip status-${request.status}`}>{requestStatusLabel(request.status)}</span>
      </div>
      <p className="muted small">
        {c.windows.map((w) => formatSeoulRange(w.start, w.end)).join(', ')} ·{' '}
        {c.sizeMin === c.sizeMax ? `${c.sizeMin}명` : `${c.sizeMin}~${c.sizeMax}명`}
        {c.departure && ` · ${districtLabel(c.departure)} 출발 최대 ${c.maxTravelMinutes}분`} · 등록{' '}
        {formatSeoulDateTime(request.createdAt)}
      </p>

      {request.status === 'needs_charge' && (
        <ResumePanel
          request={request}
          actions={actions}
          detail={
            failure?.mine && failure.missing !== null
              ? `예치할 토큰이 ${failure.missing}토큰 모자라 그룹이 확정되지 않았습니다. 다른 멤버의 토큰도 예치되지 않았습니다.`
              : '예치할 토큰이 모자라 이 요청은 대기열에서 빠져 있습니다.'
          }
        />
      )}
      {request.status === 'waiting' && failure && !failure.mine && (
        <Notice tone="info">
          다른 멤버의 예치 토큰이 모자라 지난 그룹이 확정되지 않았습니다. 내 토큰은 예치되지 않았고 대기 순서는
          그대로입니다.
        </Notice>
      )}

      {/* Nothing diagnoses a legacy request (`waiting` is always null). */}
      {request.status === 'waiting' && <p className="muted">대기열에 등록되어 있습니다.</p>}
      {legacy && (request.status === 'waiting' || request.status === 'needs_charge') && (
        <p className="muted small">전환 이전 종목의 요청입니다. 이 종목은 새로 신청할 수 없으며, 대기를 취소할 수 있습니다.</p>
      )}
      {request.meeting && <MeetingPanel meeting={request.meeting} />}
      {(request.status === 'waiting' || request.status === 'needs_charge') && (
        <WithdrawButton request={request} actions={actions} />
      )}
    </article>
  );
}
