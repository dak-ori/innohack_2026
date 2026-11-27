// The matching run (FR-03, FR-05, NFR-04): loads the waiting pool, lets the engine plan groups and
// commits each group with an all-or-nothing escrow. It runs as a job on the in-process queue.
import type { MatchConditions, MatchReasons } from '../../shared/api.ts';
import { categoryLabel, type CategoryId, type Gender, type MeetingStatus } from '../../shared/domain.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { notFound } from '../http/errors.ts';
import { POLICY } from '../policy.ts';
import { createRoom } from './chat.ts';
import { scheduleBot } from './chat-bot.ts';
import { holdGroup, InsufficientBalanceError } from './ledger.ts';
import {
  hardViolations,
  isTeamSport,
  mergeIntervals,
  runEngine,
  splitTeams,
  type Candidate,
  type CommitResult,
  type EngineContext,
  type GroupPlan,
} from './match-engine.ts';
import { notify } from './notifications.ts';
import { listVenues, travelLookup } from './places.ts';
import { ageOf } from './users.ts';
import { effectiveManner, effectiveSkill, ratingAverages } from './reputation.ts';

export function engineContext(app: AppContext): EngineContext {
  const m = POLICY.matching;
  return {
    now: app.clock.now().getTime(),
    venues: listVenues(app),
    travel: travelLookup(app),
    meetingMinutes: m.meetingMinutes,
    weights: m.weights,
    candidateLimit: m.candidateLimit,
    travelScoreMinutes: m.travelScoreMinutes,
    ageScoreYears: m.ageScoreYears,
    limits: { sizeMin: m.limits.sizeMin, sizeMax: m.limits.sizeMax, travelMax: m.limits.travelMax },
  };
}

export interface RequestRow {
  id: number;
  user_id: string;
  category: CategoryId;
  conditions: string;
  nickname: string;
  birth_year: number;
  gender: Gender;
}

const REQUEST_WITH_USER = `SELECT r.id, r.user_id, r.category, r.conditions, u.nickname, u.birth_year, u.gender
  FROM match_requests r JOIN users u ON u.id = r.user_id`;

export const parseConditions = (json: string): MatchConditions => JSON.parse(json) as MatchConditions;

export function toCandidate(app: AppContext, row: RequestRow): Candidate {
  const c = parseConditions(row.conditions);
  return {
    requestId: row.id,
    userId: row.user_id,
    nickname: row.nickname,
    category: row.category,
    offline: c.format === 'offline',
    windows: mergeIntervals(c.windows.map((w) => ({ start: Date.parse(w.start), end: Date.parse(w.end) }))),
    age: ageOf(app, row.birth_year),
    gender: row.gender,
    declaredSkill: c.skill,
    skill: effectiveSkill(app, row.user_id, c.skill),
    punctuality: ratingAverages(app, row.user_id).punctuality,
    manner: effectiveManner(app, row.user_id),
    ageMin: c.ageMin,
    ageMax: c.ageMax,
    ageRequired: c.ageRequired,
    genderMix: c.genderMix,
    genderRequired: c.genderRequired,
    skillRequired: c.skillRequired,
    sizeMin: c.sizeMin,
    sizeMax: c.sizeMax,
    departure: c.departure,
    maxTravelMinutes: c.maxTravelMinutes,
    maxExtraCostKrw: c.maxExtraCostKrw,
  };
}

/** Every waiting request, in registration order. */
export function loadWaitingPool(app: AppContext): Candidate[] {
  const rows = app.db
    .prepare(`${REQUEST_WITH_USER} WHERE r.status = 'waiting' ORDER BY r.id`)
    .all() as unknown as RequestRow[];
  return rows.map((row) => toCandidate(app, row));
}

function nextMeetingId(app: AppContext): string {
  const { n } = app.db
    .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(id, 2) AS INTEGER)), 0) AS n FROM meetings WHERE id GLOB 'm[0-9]*'")
    .get() as { n: number };
  return `m${n + 1}`;
}

const round = (value: number, digits: number) => Number(value.toFixed(digits));

/** The reasons a group was chosen, built only from the plan's computed values. */
export function buildReasons(plan: GroupPlan, teams: { sums: [number, number]; diff: number } | null): MatchReasons {
  const { window, slot } = plan;
  if (!window || !slot) throw new Error('a formed group needs a common window and a meeting slot');
  const skills = plan.members.map((m) => m.skill);
  const min = Math.min(...skills);
  const max = Math.max(...skills);
  const travel = plan.travel;
  return {
    commonTime: {
      windowStart: new Date(window.start).toISOString(),
      windowEnd: new Date(window.end).toISOString(),
      start: new Date(slot.start).toISOString(),
      end: new Date(slot.end).toISOString(),
      minutes: (slot.end - slot.start) / 60_000,
    },
    travel: travel ? plan.members.map((m, i) => ({ nickname: m.nickname, minutes: travel[i] as number })) : null,
    skill: { min, max, spread: max - min },
    averageManner: round(plan.members.reduce((sum, m) => sum + m.manner, 0) / plan.members.length, 2),
    teams,
    score: round(plan.score, 4),
  };
}

/**
 * Records the group as a meeting and holds every member's escrow in one transaction. When any
 * member lacks the balance, nobody is debited: the meeting is `escrow_failed`, the short members'
 * requests become `needs_charge` and the others stay `waiting` with their registration order.
 */
export function commitGroup(app: AppContext, plan: GroupPlan): CommitResult {
  const { slot, members } = plan;
  if (!slot) throw new Error('a formed group needs a meeting slot');
  const first = members[0];
  if (!first) throw new Error('a formed group needs members');
  return transaction(app.db, () => {
    const meetingId = nextMeetingId(app);
    const split = isTeamSport(first.category) ? splitTeams(members) : null;
    const reasons = buildReasons(plan, split && { sums: split.sums, diff: split.diff });
    const now = app.clock.now().toISOString();
    app.db
      .prepare(
        `INSERT INTO meetings (id, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, created_at)
         VALUES (?, ?, 'confirmed', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        meetingId,
        first.category,
        new Date(slot.start).toISOString(),
        new Date(slot.end).toISOString(),
        plan.venue?.id ?? null,
        POLICY.escrowTokens,
        JSON.stringify(reasons),
        now,
      );
    const insertMember = app.db.prepare(
      'INSERT INTO meeting_members (meeting_id, user_id, request_id, skill, manner, travel_minutes, team, effective_skill) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    members.forEach((m, i) => {
      insertMember.run(
        meetingId,
        m.userId,
        m.requestId,
        m.declaredSkill ?? m.skill,
        m.manner,
        plan.travel?.[i] ?? null,
        split?.teams[i] ?? null,
        m.skill,
      );
    });

    try {
      holdGroup(app, {
        idempotencyKey: `meeting:${meetingId}:hold`,
        meetingId,
        members: members.map((m) => ({ userId: m.userId, amount: POLICY.escrowTokens })),
      });
    } catch (error) {
      if (!(error instanceof InsufficientBalanceError)) throw error;
      const failure = error.shortfalls
        .filter((s) => s.userId !== null)
        .map((s) => ({ userId: s.userId as string, missing: s.missing }));
      app.db
        .prepare("UPDATE meetings SET status = 'escrow_failed', failure = ? WHERE id = ?")
        .run(JSON.stringify(failure), meetingId);
      const markShort = app.db.prepare(
        "UPDATE match_requests SET status = 'needs_charge', updated_at = ? WHERE id = ?",
      );
      for (const m of members) if (failure.some((f) => f.userId === m.userId)) markShort.run(now, m.requestId);
      return { ok: false, failedUserIds: failure.map((f) => f.userId) };
    }

    const markMatched = app.db.prepare(
      "UPDATE match_requests SET status = 'matched', meeting_id = ?, updated_at = ? WHERE id = ?",
    );
    const where = plan.venue ? plan.venue.name : '온라인';
    for (const m of members) {
      markMatched.run(meetingId, now, m.requestId);
      notify(app, m.userId, {
        type: 'match_formed',
        title: '매칭이 성사되었습니다',
        body: `${categoryLabel(first.category)} ${members.length}명 그룹이 확정되어 ${POLICY.escrowTokens}토큰이 예치되었습니다. ${formatSeoulDateTime(new Date(slot.start))} · ${where}`,
        link: '/match',
      });
    }
    // FR-06: the confirmed members get their room in the same transaction; the bot speaks later (NFR-04).
    createRoom(app, meetingId);
    scheduleBot(app, meetingId);
    return { ok: true };
  });
}

/** One matching run over the whole waiting pool. */
export function runMatching(app: AppContext): void {
  runEngine(loadWaitingPool(app), engineContext(app), (plan) => commitGroup(app, plan));
}

/** Queues a matching run; a run that has not started yet absorbs later requests for one. */
export function scheduleMatching(app: AppContext): void {
  app.jobs.enqueue('matching', () => runMatching(app), { coalesce: true });
}

export const matchingPending = (app: AppContext): boolean => app.jobs.isPending('matching');

export function meetingStatus(app: AppContext, meetingId: string): MeetingStatus {
  const row = app.db.prepare('SELECT status FROM meetings WHERE id = ?').get(meetingId) as
    | { status: MeetingStatus }
    | undefined;
  if (!row) throw notFound('모임을 찾을 수 없습니다.');
  return row.status;
}

/** Re-checks a formed meeting against every member's stored hard conditions (the audit oracle). */
export function meetingHardViolations(app: AppContext, meetingId: string): string[] {
  const meeting = app.db.prepare('SELECT starts_at, ends_at, venue_id FROM meetings WHERE id = ?').get(meetingId) as
    | { starts_at: string; ends_at: string; venue_id: string | null }
    | undefined;
  if (!meeting) throw notFound('모임을 찾을 수 없습니다.');
  const rows = app.db
    .prepare(
      `${REQUEST_WITH_USER} JOIN meeting_members mm ON mm.request_id = r.id WHERE mm.meeting_id = ? ORDER BY r.id`,
    )
    .all(meetingId) as unknown as RequestRow[];
  const ctx = engineContext(app);
  return hardViolations(
    {
      members: rows.map((row) => {
        const candidate = toCandidate(app, row);
        const saved = app.db
          .prepare('SELECT effective_skill,manner FROM meeting_members WHERE meeting_id=? AND user_id=?')
          .get(meetingId, row.user_id) as { effective_skill: number; manner: number };
        return { ...candidate, skill: saved.effective_skill, manner: saved.manner };
      }),
      slot: { start: Date.parse(meeting.starts_at), end: Date.parse(meeting.ends_at) },
      venue: ctx.venues.find((v) => v.id === meeting.venue_id) ?? null,
    },
    ctx,
  );
}
