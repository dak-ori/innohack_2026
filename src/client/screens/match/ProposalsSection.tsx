// 매칭 제안: each group proposal the user is part of — when, where, 집결지, members and their answers,
// the 기상 근거 (or the game with its 우천 위험), and the deposit terms from the API — with 동의하고 예치 /
// 거절. A confirmed proposal links to its meeting and chat room. Renders nothing while the user has
// no proposal.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { depositTermLines, scoreLine, type ProposalCardView, type ProposalsResponse } from '../../../shared/consent.ts';
import { baseballZoneLabel, categoryLabel } from '../../../shared/domain.ts';
import { proposalAnswerLabel, proposalStatusLabel } from '../../../shared/matching.ts';
import { formatSeoulDateTime, formatSeoulRange } from '../../../shared/time.ts';
import { api, errorMessage } from '../../api.ts';
import { AssessmentCard } from '../../components/AssessmentCard.tsx';
import { DemoTokenNotice } from '../../components/DemoTokenNotice.tsx';
import { PlaceMapLink } from '../../components/PlaceMapLink.tsx';
import { RainRiskBadge } from '../../components/RainRiskBadge.tsx';
import { TokenShortage } from '../../components/TokenShortage.tsx';
import { Button, Card, Chip, Notice, SourceLabel } from '../../components/ui.tsx';
import { useServerFrames } from '../../realtime.tsx';
import { useSession } from '../../session.tsx';
import '../../styles/consent.css';

/** Other members answer and new proposals arrive outside this screen. */
const REFRESH_MS = 4000;

type Answer = 'accept' | 'decline';

function Outcome({ card }: { card: ProposalCardView }) {
  const { proposal } = card;
  if (proposal.status === 'confirmed' && proposal.meetingId) {
    return (
      <Notice tone="success">
        <p>모든 멤버가 동의해 모임이 확정되고 데모 토큰이 예치되었습니다.</p>
        <div className="button-row">
          <Link className="btn btn-primary" to={`/meetings/${proposal.meetingId}`}>
            모임 보기
          </Link>
          <Link className="btn btn-secondary" to={`/chat/${proposal.meetingId}`}>
            채팅방 열기
          </Link>
        </div>
      </Notice>
    );
  }
  if (proposal.status === 'declined') {
    return <Notice>한 멤버가 거절해 제안이 취소되었습니다. 토큰은 움직이지 않았고 요청은 대기열로 돌아갔습니다.</Notice>;
  }
  if (proposal.status === 'invalidated') {
    if (card.game?.status === 'rainout') return <Notice>경기 우천취소로 제안이 해제되었습니다. 토큰은 차감되지 않았습니다. 기존 요청을 취소하고 다른 경기를 선택해 주세요.</Notice>;
    return (
      <Notice tone="error">
        <p>
          예치 단계에서 확정되지 않았습니다. 누구의 토큰도 차감되지 않았습니다. 데모 토큰이 부족한 멤버의 요청은
          &lsquo;데모 토큰 부족&rsquo;으로 멈췄고, 운영자의 관리자 재지급 뒤 &lsquo;내 매칭 요청&rsquo;에서 직접 다시
          대기열에 넣을 수 있습니다.
        </p>
      </Notice>
    );
  }
  if (proposal.status === 'expired') return <Notice>응답 기한이 지나 제안이 취소되었습니다.</Notice>;
  return null;
}

function ProposalCard({
  card,
  data,
  busy,
  onAnswer,
}: {
  card: ProposalCardView;
  data: ProposalsResponse;
  busy: boolean;
  onAnswer: (answer: Answer) => void;
}) {
  const { proposal, place, game } = card;
  const { facts } = proposal;
  const open = proposal.status === 'pending';
  const covered = data.available >= data.terms.escrowTokens;
  const travelSource = facts.kind === 'conditional' ? facts.travel[0]?.provider : undefined;
  return (
    <article className="proposal">
      <Card
        title={`${categoryLabel(proposal.category)} · ${formatSeoulRange(proposal.startsAt, proposal.endsAt)}`}
        actions={<span className={`status-chip${proposal.status === 'confirmed' ? ' status-matched' : ''}`}>{proposalStatusLabel(proposal.status)}</span>}
      >
        <div className="stack">
          <PlaceMapLink place={place} />
          {game && (
            <div className="stack">
              <p>
                {game.homeTeam} vs {game.awayTeam}
                {proposal.zone && ` · 응원 구역 ${baseballZoneLabel(proposal.zone)}`}{' '}
                {game.syntheticLabel && <SourceLabel>{game.syntheticLabel}</SourceLabel>}
              </p>
              {game.rain && (
                <RainRiskBadge
                  risk={game.rain.risk}
                  precipProbPct={game.rain.precipProbPct}
                  source={<SourceLabel tone={game.rain.synthetic ? 'mock' : 'real'}>{game.rain.sourceLabel}</SourceLabel>}
                />
              )}
            </div>
          )}
          <ul className="member-list">
            {proposal.members.map((m, i) => (
              <li key={`${i}-${m.nickname}`} className={`member${m.isMe ? ' member-me' : ''}`}>
                <strong>
                  {m.nickname}
                  {m.isMe && <span className="muted small"> (나)</span>}
                </strong>
                <span className="member-facts">
                  <Chip>숙련도 {m.skill}</Chip>
                  {m.travelMinutes !== null && <Chip>편도 이동 {m.travelMinutes}분</Chip>}
                  <Chip>{proposalAnswerLabel(m.answer)}</Chip>
                </span>
              </li>
            ))}
          </ul>
          {travelSource && (
            <p className="small muted">
              이동시간 출처 <SourceLabel>{travelSource}</SourceLabel>
            </p>
          )}
          {facts.kind === 'conditional' && <p className="small">매칭 점수: {scoreLine(facts.score)}</p>}
        </div>
      </Card>
      {facts.kind === 'conditional' && <AssessmentCard assessment={facts.assessment} placeName={place.name} />}
      <Card title="예치 조건">
        <div className="stack">
          <DemoTokenNotice>
            <ul className="term-list">
              {depositTermLines(data.terms).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </DemoTokenNotice>
          {open && !covered && (
            <TokenShortage
              detail={`사용 가능한 데모 토큰이 ${data.available}개라 예치에 필요한 ${data.terms.escrowTokens}개에 못 미칩니다. 이대로 모두 동의하면 모임이 확정되지 않습니다.`}
            />
          )}
          {open && proposal.myAnswer === 'pending' && (
            <>
              <p className="small muted">응답 기한 {formatSeoulDateTime(proposal.expiresAt)} · 모든 멤버가 동의해야 확정됩니다.</p>
              <div className="button-row proposal-actions">
                <Button disabled={busy} onClick={() => onAnswer('accept')}>
                  동의하고 예치
                </Button>
                <Button variant="secondary" disabled={busy} onClick={() => onAnswer('decline')}>
                  거절
                </Button>
              </div>
              <p className="small muted">거절해도 위약금이 없고, 요청은 대기열에 그대로 남습니다.</p>
            </>
          )}
          {open && proposal.myAnswer === 'accepted' && <Notice>동의했습니다. 다른 멤버의 응답을 기다리는 중입니다.</Notice>}
          <Outcome card={card} />
        </div>
      </Card>
    </article>
  );
}

export function ProposalsSection({ onChanged }: { onChanged?: () => void }) {
  const { state } = useSession();
  const userId = state.status === 'ready' ? (state.session?.user.id ?? '') : '';
  const [data, setData] = useState<ProposalsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!userId) return;
    try {
      setData(await api<ProposalsResponse>('GET', `/api/users/${userId}/proposals`));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [userId]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useServerFrames((frame) => {
    if (frame.type === 'notification' && ['proposal_declined', 'proposal_short', 'match_formed'].includes(frame.notification.type)) void load();
  });

  async function answer(proposalId: number, value: Answer) {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/api/users/${userId}/proposals/${proposalId}/answer`, { answer: value });
      await load();
      onChanged?.();
    } catch (e) {
      setError(errorMessage(e));
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!error && (!data || data.proposals.length === 0)) return null;
  return (
    <section className="stack" aria-labelledby="my-proposals">
      <h2 id="my-proposals" className="card-title">
        매칭 제안
      </h2>
      {error && <Notice tone="error">{error}</Notice>}
      {data?.proposals.map((card) => (
        <ProposalCard
          key={card.proposal.id}
          card={card}
          data={data}
          busy={busy}
          onAnswer={(value) => void answer(card.proposal.id, value)}
        />
      ))}
    </section>
  );
}
