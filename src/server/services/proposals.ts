// Group proposals: the step between the queue and a confirmed meeting. A proposal holds a plan —
// date, place and members with the computed facts behind it — and its members' requests are
// `proposed` while every member reviews it. Once all have agreed the consent flow confirms it
// through `confirmMeeting`; a decline, a lapsed answer time or a plan that stopped being valid
// releases it, and the members' requests return to `waiting` with their ids, and so their place in
// the queue, unchanged. This service is the only writer of `match_proposals` and
// `match_proposal_members`.
import type { BaseballZone, DistrictId, SelectableCategoryId, SkillLevel } from '../../shared/domain.ts';
import type { MatchFacts, ProposalAnswer, ProposalStatus, ProposalView } from '../../shared/matching.ts';
import type { Interval } from '../../shared/schedule.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { forbidden, HttpError, notFound } from '../http/errors.ts';
import type { GroupPlan } from './conditional-engine.ts';
import { matchingRestriction } from './eligibility.ts';
import type { MeetingPlan } from './meetings.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface ProposalMemberPlan {
  userId: string;
  /** The member's waiting match request; it becomes `proposed`. */
  requestId: number;
  /** Declared 숙련도 for the category. */
  skill: SkillLevel;
  /** One-way travel time to the place, or null when it does not apply. */
  travelMinutes: number | null;
}

export interface ProposalPlan {
  kind: 'conditional' | 'fixed';
  category: SelectableCategoryId;
  /** The 활동 포인트 or 구장 (`venues.id`). */
  placeId: string;
  /** ISO 8601 UTC. */
  startsAt: string;
  endsAt: string;
  members: readonly ProposalMemberPlan[];
  /** The computed facts behind the plan; they become the meeting's `reasons`. */
  facts: MatchFacts;
  /** 일정 고정형 (야구) only. */
  gameId?: string;
  zone?: BaseballZone;
}

/**
 * Why a proposal was not created: a member's request is no longer `waiting`, a member is under a
 * 매칭 제한, or a member is already committed (a confirmed meeting or an open proposal) at a time
 * the round trip would overlap.
 */
export type ProposalRefusal = 'request_not_waiting' | 'restricted' | 'overlap';

export type ProposalOutcome =
  | { ok: true; proposalId: number }
  | { ok: false; reason: ProposalRefusal; userId: string; requestId: number };

/** The states a released proposal ends in. */
export type ReleaseStatus = Exclude<ProposalStatus, 'pending' | 'confirmed'>;

export interface StoredProposalMember {
  userId: string;
  requestId: number;
  skill: SkillLevel;
  travelMinutes: number | null;
  answer: ProposalAnswer;
  answeredAt: string | null;
}

export interface StoredProposal {
  id: number;
  kind: 'conditional' | 'fixed';
  category: SelectableCategoryId;
  placeId: string;
  startsAt: string;
  endsAt: string;
  gameId: string | null;
  zone: BaseballZone | null;
  facts: MatchFacts;
  status: ProposalStatus;
  meetingId: string | null;
  createdAt: string;
  expiresAt: string;
  closedAt: string | null;
  /** In registration order. */
  members: StoredProposalMember[];
}

interface ProposalRow {
  id: number;
  kind: 'conditional' | 'fixed';
  category: SelectableCategoryId;
  place_id: string;
  starts_at: string;
  ends_at: string;
  game_id: string | null;
  zone: BaseballZone | null;
  facts: string;
  status: ProposalStatus;
  meeting_id: string | null;
  created_at: string;
  expires_at: string;
  closed_at: string | null;
}

interface MemberRow {
  user_id: string;
  request_id: number;
  skill: SkillLevel;
  travel_minutes: number | null;
  response: ProposalAnswer;
  responded_at: string | null;
}

const PROPOSAL_COLUMNS =
  'id, kind, category, place_id, starts_at, ends_at, game_id, zone, facts, status, meeting_id, created_at, expires_at, closed_at';

/** The plan of a group the 조건 탐색형 engine formed. */
export const conditionalProposal = (group: GroupPlan): ProposalPlan => ({
  kind: 'conditional',
  category: group.category,
  placeId: group.placeId,
  startsAt: group.startsAt,
  endsAt: group.endsAt,
  members: group.members.map((m) => ({
    userId: m.userId,
    requestId: m.requestId,
    skill: m.skill,
    travelMinutes: m.travelMinutes,
  })),
  facts: group.facts,
});

/** The activity widened by the member's travel there and back. */
const roundTrip = (startsAt: string, endsAt: string, travelMinutes: number | null): Interval => ({
  start: Date.parse(startsAt) - (travelMinutes ?? 0) * MINUTE,
  end: Date.parse(endsAt) + (travelMinutes ?? 0) * MINUTE,
});

/**
 * Everything the user is already committed to, as round trips sorted by start: their confirmed
 * meetings that are not settled or cancelled (a participation they cancelled does not count) and
 * their open proposals, each widened by the stored one-way travel minutes on both sides.
 */
export function busyIntervals(app: AppContext, userId: string): Interval[] {
  const rows = app.db
    .prepare(
      `SELECT m.starts_at AS startsAt, m.ends_at AS endsAt, mm.travel_minutes AS travelMinutes
       FROM meeting_members mm
       JOIN meetings m ON m.id = mm.meeting_id
       LEFT JOIN attendance a ON a.meeting_id = mm.meeting_id AND a.user_id = mm.user_id
       WHERE mm.user_id = ? AND m.status = 'confirmed' AND COALESCE(a.status, 'pending') <> 'cancelled'
       UNION ALL
       SELECT p.starts_at, p.ends_at, pm.travel_minutes
       FROM match_proposal_members pm
       JOIN match_proposals p ON p.id = pm.proposal_id
       WHERE pm.user_id = ? AND p.status = 'pending' AND pm.response <> 'declined'`,
    )
    .all(userId, userId) as { startsAt: string; endsAt: string; travelMinutes: number | null }[];
  return rows
    .map((row) => roundTrip(row.startsAt, row.endsAt, row.travelMinutes))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Stores `plan` as a pending proposal and moves its members' requests `waiting` → `proposed`, in
 * one transaction. Refused, with nothing written, when a member's request is not `waiting`, a
 * member is under a 매칭 제한, or a member's round trip overlaps something they are already
 * committed to — so two matching runs that race, or two plans for the same person, can never put
 * anyone in two conflicting groups. The answer time is the policy's `proposalHours`, cut to the
 * start of the activity.
 */
export function createProposal(app: AppContext, plan: ProposalPlan): ProposalOutcome {
  if (plan.members.length === 0) throw new Error('a proposal needs members');
  if (new Set(plan.members.map((m) => m.userId)).size !== plan.members.length) {
    throw new Error('a proposal lists a user twice');
  }
  const start = Date.parse(plan.startsAt);
  const end = Date.parse(plan.endsAt);
  if (!(end > start)) throw new Error('a proposal needs a start before its end');

  return transaction(app.db, (): ProposalOutcome => {
    const now = app.clock.now();
    if (start <= now.getTime()) throw new Error('a proposal must start in the future');
    if (!app.db.prepare('SELECT 1 FROM venues WHERE id = ?').get(plan.placeId)) {
      throw new Error(`place ${plan.placeId} does not exist`);
    }
    const findRequest = app.db.prepare('SELECT user_id AS userId, status FROM match_requests WHERE id = ?');
    for (const member of plan.members) {
      const refuse = (reason: ProposalRefusal): ProposalOutcome => ({
        ok: false,
        reason,
        userId: member.userId,
        requestId: member.requestId,
      });
      const request = findRequest.get(member.requestId) as { userId: string; status: string } | undefined;
      if (!request || request.userId !== member.userId) {
        throw new Error(`match request ${member.requestId} does not belong to user ${member.userId}`);
      }
      if (request.status !== 'waiting') return refuse('request_not_waiting');
      if (matchingRestriction(app, member.userId)) return refuse('restricted');
      const trip = roundTrip(plan.startsAt, plan.endsAt, member.travelMinutes);
      if (busyIntervals(app, member.userId).some((busy) => busy.start < trip.end && busy.end > trip.start)) {
        return refuse('overlap');
      }
    }

    const expiresAt = Math.min(now.getTime() + app.policy.matching.proposalHours * HOUR, start);
    const { id } = app.db
      .prepare(
        `INSERT INTO match_proposals (kind, category, place_id, starts_at, ends_at, game_id, zone, facts, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?) RETURNING id`,
      )
      .get(
        plan.kind,
        plan.category,
        plan.placeId,
        new Date(start).toISOString(),
        new Date(end).toISOString(),
        plan.gameId ?? null,
        plan.zone ?? null,
        JSON.stringify(plan.facts),
        now.toISOString(),
        new Date(expiresAt).toISOString(),
      ) as { id: number };
    const insertMember = app.db.prepare(
      'INSERT INTO match_proposal_members (proposal_id, request_id, user_id, skill, travel_minutes) VALUES (?, ?, ?, ?, ?)',
    );
    const markProposed = app.db.prepare(
      "UPDATE match_requests SET status = 'proposed', updated_at = ? WHERE id = ? AND status = 'waiting'",
    );
    for (const member of plan.members) {
      insertMember.run(id, member.requestId, member.userId, member.skill, member.travelMinutes);
      if (markProposed.run(now.toISOString(), member.requestId).changes !== 1) {
        throw new Error(`match request ${member.requestId} left the queue during the proposal`);
      }
    }
    return { ok: true, proposalId: id };
  });
}

function toStored(app: AppContext, row: ProposalRow): StoredProposal {
  const members = app.db
    .prepare(
      `SELECT user_id, request_id, skill, travel_minutes, response, responded_at
       FROM match_proposal_members WHERE proposal_id = ? ORDER BY request_id`,
    )
    .all(row.id) as unknown as MemberRow[];
  return {
    id: row.id,
    kind: row.kind,
    category: row.category,
    placeId: row.place_id,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    gameId: row.game_id,
    zone: row.zone,
    facts: JSON.parse(row.facts) as MatchFacts,
    status: row.status,
    meetingId: row.meeting_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    closedAt: row.closed_at,
    members: members.map((m) => ({
      userId: m.user_id,
      requestId: m.request_id,
      skill: m.skill,
      travelMinutes: m.travel_minutes,
      answer: m.response,
      answeredAt: m.responded_at,
    })),
  };
}

export function getProposal(app: AppContext, proposalId: number): StoredProposal {
  const row = app.db.prepare(`SELECT ${PROPOSAL_COLUMNS} FROM match_proposals WHERE id = ?`).get(proposalId) as
    | ProposalRow
    | undefined;
  if (!row) throw notFound('제안을 찾을 수 없습니다.');
  return toStored(app, row);
}

/** Every proposal still waiting for answers, oldest first. */
export function listPendingProposals(app: AppContext): StoredProposal[] {
  const rows = app.db
    .prepare(`SELECT ${PROPOSAL_COLUMNS} FROM match_proposals WHERE status = 'pending' ORDER BY id`)
    .all() as unknown as ProposalRow[];
  return rows.map((row) => toStored(app, row));
}

/**
 * Closes a pending proposal as `status` and returns its members' requests to `waiting`; their ids,
 * and so their order in the queue, never change. Returns false, changing nothing, when the
 * proposal is no longer pending (a decline and the expiry may race; the first one wins). The
 * caller schedules the next matching run.
 */
export function releaseProposal(app: AppContext, proposalId: number, status: ReleaseStatus): boolean {
  return transaction(app.db, () => {
    const now = app.clock.now().toISOString();
    const closed = app.db
      .prepare("UPDATE match_proposals SET status = ?, closed_at = ? WHERE id = ? AND status = 'pending'")
      .run(status, now, proposalId);
    if (closed.changes !== 1) {
      getProposal(app, proposalId); // 404 for a proposal that does not exist
      return false;
    }
    app.db
      .prepare(
        `UPDATE match_requests SET status = 'waiting', updated_at = ?
         WHERE status = 'proposed' AND id IN (SELECT request_id FROM match_proposal_members WHERE proposal_id = ?)`,
      )
      .run(now, proposalId);
    return true;
  });
}

/** Releases every pending proposal whose answer time has come (`expires_at` at or before now). Returns their ids. */
export function expireProposals(app: AppContext): number[] {
  return transaction(app.db, () => {
    const due = app.db
      .prepare("SELECT id FROM match_proposals WHERE status = 'pending' AND expires_at <= ? ORDER BY id")
      .all(app.clock.now().toISOString()) as { id: number }[];
    return due.filter((row) => releaseProposal(app, row.id, 'expired')).map((row) => row.id);
  });
}

/**
 * Records a member's answer to a pending proposal and returns the proposal. Only a member may
 * answer, only before the answer time ends, and an answer is given once (repeating the same answer
 * changes nothing). It only records: the consent flow decides what follows — releasing the
 * proposal after a decline, confirming it once everyone has accepted.
 */
export function recordAnswer(
  app: AppContext,
  proposalId: number,
  userId: string,
  answer: Exclude<ProposalAnswer, 'pending'>,
): StoredProposal {
  return transaction(app.db, () => {
    const proposal = getProposal(app, proposalId);
    const member = proposal.members.find((m) => m.userId === userId);
    if (!member) throw forbidden('본인이 포함된 제안에만 응답할 수 있습니다.');
    if (proposal.status !== 'pending') throw new HttpError(409, 'proposal_closed', '이미 종료된 제안입니다.');
    const now = app.clock.now();
    if (Date.parse(proposal.expiresAt) <= now.getTime()) {
      throw new HttpError(409, 'proposal_expired', '응답 기한이 지난 제안입니다.');
    }
    if (member.answer === answer) return proposal;
    if (member.answer !== 'pending') throw new HttpError(409, 'already_answered', '이미 응답한 제안입니다.');
    app.db
      .prepare('UPDATE match_proposal_members SET response = ?, responded_at = ? WHERE proposal_id = ? AND user_id = ?')
      .run(answer, now.toISOString(), proposalId, userId);
    return getProposal(app, proposalId);
  });
}

/** The plan `confirmMeeting` takes for a proposal every member has accepted. */
export const meetingPlanOf = (proposal: StoredProposal): MeetingPlan => ({
  kind: proposal.kind,
  category: proposal.category,
  startsAt: new Date(proposal.startsAt),
  endsAt: new Date(proposal.endsAt),
  placeId: proposal.placeId,
  members: proposal.members.map((m) => ({
    userId: m.userId,
    requestId: m.requestId,
    skill: m.skill,
    travelMinutes: m.travelMinutes,
  })),
  reasons: proposal.facts,
  ...(proposal.gameId !== null ? { gameId: proposal.gameId } : {}),
  ...(proposal.zone !== null ? { zone: proposal.zone } : {}),
});

/**
 * Closes a pending proposal as confirmed with the meeting it became. Call it in the transaction
 * that confirms the meeting (`confirmMeeting` marks the requests `matched`). Every member must
 * have accepted.
 */
export function markConfirmed(app: AppContext, proposalId: number, meetingId: string): void {
  transaction(app.db, () => {
    const proposal = getProposal(app, proposalId);
    if (proposal.status !== 'pending') throw new HttpError(409, 'proposal_closed', '이미 종료된 제안입니다.');
    if (proposal.members.some((m) => m.answer !== 'accepted')) {
      throw new Error(`proposal ${proposalId} is confirmed before every member accepted`);
    }
    app.db
      .prepare("UPDATE match_proposals SET status = 'confirmed', meeting_id = ?, closed_at = ? WHERE id = ?")
      .run(meetingId, app.clock.now().toISOString(), proposalId);
  });
}

/**
 * The candidates (place and start) a request's owner turned down: proposals they declined and
 * proposals that lapsed without their answer. The engine does not propose these to them again.
 */
export function declinedCandidates(app: AppContext, requestId: number): { placeId: string; startsAt: number }[] {
  const rows = app.db
    .prepare(
      `SELECT DISTINCT p.place_id AS placeId, p.starts_at AS startsAt
       FROM match_proposal_members pm
       JOIN match_proposals p ON p.id = pm.proposal_id
       WHERE pm.request_id = ?
         AND ((p.status = 'declined' AND pm.response = 'declined') OR (p.status = 'expired' AND pm.response = 'pending'))
       ORDER BY p.starts_at, p.place_id`,
    )
    .all(requestId) as { placeId: string; startsAt: string }[];
  return rows.map((row) => ({ placeId: row.placeId, startsAt: Date.parse(row.startsAt) }));
}

function toView(app: AppContext, proposal: StoredProposal, userId: string): ProposalView {
  const me = proposal.members.find((m) => m.userId === userId);
  if (!me) throw forbidden('본인이 포함된 제안만 볼 수 있습니다.');
  const place = app.db
    .prepare('SELECT id, name, district, meeting_point AS meetingPoint FROM venues WHERE id = ?')
    .get(proposal.placeId) as { id: string; name: string; district: DistrictId; meetingPoint: string | null } | undefined;
  if (!place) throw new Error(`place ${proposal.placeId} does not exist`);
  const nickname = app.db.prepare('SELECT nickname FROM users WHERE id = ?');
  return {
    id: proposal.id,
    kind: proposal.kind,
    category: proposal.category,
    status: proposal.status,
    place: { ...place },
    startsAt: proposal.startsAt,
    endsAt: proposal.endsAt,
    gameId: proposal.gameId,
    zone: proposal.zone,
    members: proposal.members.map((m) => {
      const user = nickname.get(m.userId) as { nickname: string } | undefined;
      if (!user) throw new Error(`user ${m.userId} does not exist`);
      return {
        nickname: user.nickname,
        skill: m.skill,
        travelMinutes: m.travelMinutes,
        answer: m.answer,
        isMe: m.userId === userId,
      };
    }),
    facts: proposal.facts,
    requestId: me.requestId,
    myAnswer: me.answer,
    createdAt: proposal.createdAt,
    expiresAt: proposal.expiresAt,
    meetingId: proposal.meetingId,
  };
}

/** One proposal as its member `userId` sees it; 403 for anyone else. */
export const proposalView = (app: AppContext, userId: string, proposalId: number): ProposalView =>
  toView(app, getProposal(app, proposalId), userId);

/** The user's own proposals, newest first. */
export function listUserProposals(app: AppContext, userId: string): ProposalView[] {
  const rows = app.db
    .prepare(
      `SELECT ${PROPOSAL_COLUMNS} FROM match_proposals
       WHERE id IN (SELECT proposal_id FROM match_proposal_members WHERE user_id = ?) ORDER BY id DESC`,
    )
    .all(userId) as unknown as ProposalRow[];
  return rows.map((row) => toView(app, toStored(app, row), userId));
}
