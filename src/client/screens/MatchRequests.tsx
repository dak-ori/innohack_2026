// 내 매칭 요청: status, waiting reason with counts and suggestions (applied only after confirmation),
// and for a matched request the group view — members, teams, time, 샘플 시설, 샘플 이동시간, 매칭 이유, escrow.
import { useState } from 'react';
import { Link } from 'react-router';
import type { MatchOptions, MatchRequestView, MatchSuggestion, MeetingView } from '../../shared/api.ts';
import { categoryLabel, districtLabel, requestStatusLabel, waitingReasonLabel } from '../../shared/domain.ts';
import { consentTerms, reasonLines } from '../../shared/match-text.ts';
import { formatSeoulDateTime, formatSeoulRange } from '../../shared/time.ts';
import { Button, Chip, Notice, SourceLabel } from '../components/ui.tsx';
import { MatchSummary } from '../components/MatchSummary.tsx';

export interface RequestActions {
  busy: boolean;
  withdraw(request: MatchRequestView): void;
  resume(request: MatchRequestView): void;
  apply(request: MatchRequestView, suggestion: MatchSuggestion): void;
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
              {meeting.venue.name} · {districtLabel(meeting.venue.district)} · 1인 {krw(meeting.venue.costKrw)}
              <SourceLabel>샘플 시설</SourceLabel>
            </span>
          ) : (
            '온라인 모임 (장소 없음)'
          )}
        </dd>
        <dt>예치금</dt>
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

function SuggestionItem({
  request,
  suggestion,
  options,
  actions,
}: {
  request: MatchRequestView;
  suggestion: MatchSuggestion;
  options: MatchOptions;
  actions: RequestActions;
}) {
  const [confirming, setConfirming] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const terms = consentTerms(suggestion.conditions, {
    escrowTokens: options.escrowTokens,
    tokenPriceKrw: options.tokenPriceKrw,
    freeCancellationHours: options.freeCancellationHours,
    noShowPenaltyPoints: options.noShowPenaltyPoints,
    meetingMinutes: options.meetingMinutes[request.category],
  });
  return (
    <li className="suggestion">
      <span>
        {suggestion.label} <span className="muted small">→ 지금 {suggestion.groupSize}명 그룹이 가능합니다</span>
      </span>
      {!confirming ? (
        <Button variant="secondary" disabled={actions.busy} onClick={() => setConfirming(true)}>
          이 조건으로 바꾸기
        </Button>
      ) : (
        <div className="confirm-box">
          <p>
            <strong>바뀐 조건으로 다시 동의해 주세요.</strong> 확인하기 전에는 요청이 바뀌지 않습니다.
          </p>
          <ul>
            {terms.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <label className="check">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            바뀐 내용을 확인했고 동의합니다
          </label>
          <div className="button-row">
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              그대로 두기
            </Button>
            <Button disabled={!agreed || actions.busy} onClick={() => actions.apply(request, suggestion)}>
              변경 확인
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function WaitingPanel({
  request,
  options,
  actions,
}: {
  request: MatchRequestView;
  options: MatchOptions;
  actions: RequestActions;
}) {
  const waiting = request.waiting;
  if (!waiting) return null;
  if (waiting.reason === null) return <p className="muted">매칭을 계산하고 있습니다…</p>;
  return (
    <div className="stack">
      <p>
        <strong>{waitingReasonLabel(waiting.reason)}</strong>
        <br />
        <span className="muted small">
          조건이 맞는 사람 {waiting.compatible}명 / 필요 {waiting.needed}명 (나 포함)
        </span>
      </p>
      {waiting.suggestions.length > 0 ? (
        <>
          <p className="small">조건을 하나만 바꾸면 지금 바로 모일 수 있어요.</p>
          <ul className="suggestion-list">
            {waiting.suggestions.map((s) => (
              <SuggestionItem key={s.id} request={request} suggestion={s} options={options} actions={actions} />
            ))}
          </ul>
        </>
      ) : (
        <p className="muted small">
          지금 대기열로는 조건 하나만 바꿔서 모일 수 있는 방법이 없습니다. 새 참가자를 기다립니다.
        </p>
      )}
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

export function RequestCard({
  request,
  options,
  actions,
}: {
  request: MatchRequestView;
  options: MatchOptions;
  actions: RequestActions;
}) {
  const c = request.conditions;
  const failure = request.escrowFailure;
  return (
    <article className="request card">
      <div className="card-head">
        <h3 className="card-title">{categoryLabel(request.category)}</h3>
        <span className={`status-chip status-${request.status}`}>{requestStatusLabel(request.status)}</span>
      </div>
      <p className="muted small">
        {c.windows.map((w) => formatSeoulRange(w.start, w.end)).join(', ')} ·{' '}
        {c.sizeMin === c.sizeMax ? `${c.sizeMin}명` : `${c.sizeMin}~${c.sizeMax}명`}
        {c.departure && ` · ${districtLabel(c.departure)} 출발 최대 ${c.maxTravelMinutes}분`} · 등록{' '}
        {formatSeoulDateTime(request.createdAt)}
      </p>

      {failure &&
        (failure.mine ? (
          <Notice tone="error">
            <p>
              예치금이 {failure.missing ?? options.escrowTokens}토큰 부족해 그룹이 확정되지 않았습니다. 다른 멤버의
              토큰도 차감되지 않았습니다.
            </p>
            <div className="button-row">
              <Link to="/wallet" className="btn btn-secondary">
                지갑에서 충전하기
              </Link>
              {request.status === 'needs_charge' && (
                <Button disabled={actions.busy} onClick={() => actions.resume(request)}>
                  충전했어요, 다시 대기
                </Button>
              )}
            </div>
          </Notice>
        ) : (
          <Notice tone="info">
            다른 멤버의 예치금이 부족해 지난 그룹이 확정되지 않았습니다. 토큰은 차감되지 않았고 대기 순서는
            그대로입니다.
          </Notice>
        ))}

      {request.status === 'waiting' && <WaitingPanel request={request} options={options} actions={actions} />}
      {request.meeting && <MeetingPanel meeting={request.meeting} />}
      {(request.status === 'waiting' || request.status === 'needs_charge') && (
        <WithdrawButton request={request} actions={actions} />
      )}
    </article>
  );
}
