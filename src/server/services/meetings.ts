// Confirming a meeting: the one place a new meeting comes into existence. The group proposal flow
// calls `confirmMeeting` once every member has agreed; everything a confirmed meeting needs — the
// policy snapshot, every member's escrow, the chat room and the attendance rows — is written in one
// transaction, or nothing is.
import type { BaseballZone, SelectableCategoryId, SkillLevel } from '../../shared/domain.ts';
import { categoryLabel } from '../../shared/domain.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { notFound } from '../http/errors.ts';
import { meetingPolicy, type MeetingPolicy } from '../policy.ts';
import { createRoom } from './chat.ts';
import { scheduleBot } from './chat-bot.ts';
import { holdGroup, InsufficientBalanceError } from './ledger.ts';
import { notify } from './notifications.ts';
import { effectiveManner } from './reputation.ts';

export interface MeetingMemberPlan {
  userId: string;
  /** The member's match request; it becomes `matched` with this meeting. */
  requestId: number;
  /** The member's declared 숙련도 for the category. */
  skill: SkillLevel;
  /** One-way travel time from the member's 출발지 to the place, or null when it does not apply. */
  travelMinutes: number | null;
}

export interface MeetingPlan {
  kind: 'conditional' | 'fixed';
  category: SelectableCategoryId;
  startsAt: Date;
  endsAt: Date;
  /** The 활동 포인트 or 구장 (`venues.id`). */
  placeId: string;
  members: readonly MeetingMemberPlan[];
  /** The computed facts behind the match, stored as `meetings.reasons` (JSON-serializable). */
  reasons: unknown;
  /** 일정 고정형 (야구) only. */
  gameId?: string;
  zone?: BaseballZone;
}

export type ConfirmOutcome =
  | { ok: true; meetingId: string }
  /** Somebody's available balance is below the escrow: nobody was debited and nothing was written. */
  | { ok: false; shortfalls: { userId: string; missing: number }[] };

function nextMeetingId(app: AppContext): string {
  const { n } = app.db
    .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(id, 2) AS INTEGER)), 0) AS n FROM meetings WHERE id GLOB 'm[0-9]*'")
    .get() as { n: number };
  return `m${n + 1}`;
}

/**
 * Confirms `plan` under the current policy: stores the meeting with its policy snapshot, holds the
 * escrow of every member (all or nothing), marks their requests `matched`, opens the members-only
 * chat room with its attendance rows, notifies the members and queues the bot's briefing.
 * Callers check consent, eligibility and the weather first; this function only guarantees atomicity.
 */
export function confirmMeeting(app: AppContext, plan: MeetingPlan): ConfirmOutcome {
  if (plan.members.length === 0) throw new Error('a meeting needs members');
  const snapshot = meetingPolicy(app.policy);
  try {
    return transaction(app.db, () => {
      const meetingId = nextMeetingId(app);
      const now = app.clock.now().toISOString();
      app.db
        .prepare(
          `INSERT INTO meetings (id, category, status, starts_at, ends_at, venue_id, escrow_amount, reasons, created_at,
             policy_version, policy, kind, game_id, zone, weather_state)
           VALUES (?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          meetingId,
          plan.category,
          plan.startsAt.toISOString(),
          plan.endsAt.toISOString(),
          plan.placeId,
          snapshot.escrowTokens,
          JSON.stringify(plan.reasons),
          now,
          snapshot.version,
          JSON.stringify(snapshot),
          plan.kind,
          plan.gameId ?? null,
          plan.zone ?? null,
          plan.kind === 'conditional' ? 'ok' : 'none',
        );
      const insertMember = app.db.prepare(
        `INSERT INTO meeting_members (meeting_id, user_id, request_id, skill, manner, travel_minutes, team, effective_skill)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      );
      for (const m of plan.members) {
        insertMember.run(meetingId, m.userId, m.requestId, m.skill, effectiveManner(app, m.userId), m.travelMinutes, m.skill);
      }
      holdGroup(app, {
        idempotencyKey: `meeting:${meetingId}:hold`,
        meetingId,
        members: plan.members.map((m) => ({ userId: m.userId, amount: snapshot.escrowTokens })),
      });
      const markMatched = app.db.prepare(
        "UPDATE match_requests SET status = 'matched', meeting_id = ?, updated_at = ? WHERE id = ?",
      );
      const place = app.db.prepare('SELECT name FROM venues WHERE id = ?').get(plan.placeId) as { name: string } | undefined;
      if (!place) throw new Error(`place ${plan.placeId} does not exist`);
      for (const m of plan.members) {
        markMatched.run(meetingId, now, m.requestId);
        notify(app, m.userId, {
          type: 'match_formed',
          title: '매칭이 성사되었습니다',
          body: `${categoryLabel(plan.category)} ${plan.members.length}명 모임이 확정되어 데모 토큰 ${snapshot.escrowTokens}개가 예치되었습니다. ${formatSeoulDateTime(plan.startsAt)} · ${place.name}`,
          link: `/meetings/${meetingId}`,
        });
      }
      createRoom(app, meetingId);
      scheduleBot(app, meetingId);
      return { ok: true as const, meetingId };
    });
  } catch (error) {
    if (!(error instanceof InsufficientBalanceError)) throw error;
    return {
      ok: false,
      shortfalls: error.shortfalls
        .filter((s) => s.userId !== null)
        .map((s) => ({ userId: s.userId as string, missing: s.missing })),
    };
  }
}

/** The policy a meeting was confirmed under, or null for a meeting from before the pivot (version 1). */
export function storedMeetingPolicy(app: AppContext, meetingId: string): MeetingPolicy | null {
  const row = app.db.prepare('SELECT policy FROM meetings WHERE id = ?').get(meetingId) as
    | { policy: string | null }
    | undefined;
  if (!row) throw notFound('모임을 찾을 수 없습니다.');
  return row.policy === null ? null : (JSON.parse(row.policy) as MeetingPolicy);
}
