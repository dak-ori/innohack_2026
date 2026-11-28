import type { AppContext } from '../context.ts';
import type { LedgerResult } from '../../shared/api.ts';
import type { SettlementView } from '../../shared/settlement.ts';
import { transaction } from '../db.ts';
import { forbidden, HttpError, validationError } from '../http/errors.ts';
import { LEGACY_POLICY } from '../policy.ts';
import {
  refuseCurrentMeeting,
  attendanceRow,
  closeAttendance,
  confirmationEnd,
  meetingRow,
  returnEscrow,
  verifyAttendance,
  demoAttendance,
  offlineCheckin,
  checkinWindow,
  type AttendanceRow,
  type MeetingRow,
} from './attendance.ts';
import { correctEntries, forfeit, reward, transferToUnallocated, InsufficientBalanceError } from './ledger.ts';
import { notify } from './notifications.ts';
import { appendMessage } from './chat.ts';
import { scheduleBot } from './chat-bot.ts';
import { rankVenues, type VenueLimits } from './legacy-venues.ts';
import { legacyConditions } from './match-requests.ts';
import { listLegacyVenues, travelLookup } from './places.ts';

export const cancellationReasons = ['기상 악화', '인증 장애', '장소 이용 불가', '기타'] as const;
const members = (app: AppContext, id: string) =>
  app.db.prepare('SELECT * FROM attendance WHERE meeting_id=? ORDER BY rowid').all(id) as unknown as AttendanceRow[];
function tell(app: AppContext, id: string, userId: string, type: string, title: string, body: string) {
  notify(app, userId, { type, title, body, link: `/meetings/${id}` });
}
function noteText(input: unknown): string {
  const note = (input as { note?: unknown } | undefined)?.note;
  if (typeof note !== 'string' || note.trim().length === 0 || [...note].length > 500)
    throw validationError({ note: '판정 사유를 1~500자로 입력해 주세요.' });
  return note.trim();
}
function operator(app: AppContext) {
  if (!app.demoMode) throw forbidden('운영자 도구는 데모 모드에서만 사용할 수 있습니다.');
}
export function fileObjection(app: AppContext, id: string, userId: string, input: unknown) {
  refuseCurrentMeeting(app, id);
  return transaction(app.db, () => {
    closeAttendance(app);
    const meeting = meetingRow(app, id),
      own = attendanceRow(app, id, userId);
    if (meeting.status !== 'confirmed' || own.status !== 'unverified')
      throw new HttpError(409, 'objection_unavailable', '출석 미확인 상태에서만 이의를 신청할 수 있습니다.');
    if (app.clock.now().getTime() >= confirmationEnd(meeting))
      throw new HttpError(409, 'objection_expired', '확인 기간이 끝났습니다.');
    const body = (input as { body?: unknown } | undefined)?.body;
    if (typeof body !== 'string' || !body.trim() || [...body].length > 500)
      throw validationError({ body: '이의 사유를 1~500자로 입력해 주세요.' });
    if (app.db.prepare('SELECT 1 FROM objections WHERE meeting_id=? AND user_id=?').get(id, userId))
      throw new HttpError(409, 'duplicate_objection', '이미 이의를 신청했습니다.');
    app.db
      .prepare('INSERT INTO objections(meeting_id,user_id,body,created_at) VALUES (?,?,?,?)')
      .run(id, userId, body.trim(), app.clock.now().toISOString());
    app.db.prepare("UPDATE attendance SET status='objection_pending' WHERE meeting_id=? AND user_id=?").run(id, userId);
    return settlementView(app, id, userId);
  });
}
export function confirmObjection(app: AppContext, id: string, witnessId: string, userId: string) {
  refuseCurrentMeeting(app, id);
  return transaction(app.db, () => {
    if (attendanceRow(app, id, witnessId).status !== 'verified' || witnessId === userId)
      throw forbidden('출석한 다른 멤버만 확인할 수 있습니다.');
    if (attendanceRow(app, id, userId).status !== 'objection_pending')
      throw new HttpError(409, 'objection_closed', '판정 대기 중인 이의만 확인할 수 있습니다.');
    if (
      app.db
        .prepare('SELECT 1 FROM objection_confirmations WHERE meeting_id=? AND user_id=? AND witness_id=?')
        .get(id, userId, witnessId)
    )
      throw new HttpError(409, 'duplicate_confirmation', '이미 함께 있었다고 확인했습니다.');
    app.db
      .prepare('INSERT INTO objection_confirmations VALUES (?,?,?,?)')
      .run(id, userId, witnessId, app.clock.now().toISOString());
    return settlementView(app, id, witnessId);
  });
}
export function ruleObjection(app: AppContext, id: string, userId: string, input: unknown) {
  refuseCurrentMeeting(app, id);
  operator(app);
  const note = noteText(input);
  const decision = (input as { decision?: unknown }).decision;
  if (decision !== 'approve' && decision !== 'reject')
    throw validationError({ decision: '승인 또는 거절을 선택해 주세요.' });
  return transaction(app.db, () => {
    const meeting = meetingRow(app, id);
    if (meeting.status !== 'confirmed' || attendanceRow(app, id, userId).status !== 'objection_pending')
      throw new HttpError(409, 'ruling_unavailable', '판정 대기 중인 이의가 아닙니다.');
    app.db
      .prepare('UPDATE objections SET ruling=?,note=?,ruled_at=? WHERE meeting_id=? AND user_id=?')
      .run(decision, note, app.clock.now().toISOString(), id, userId);
    if (decision === 'approve') verifyAttendance(app, meeting, userId);
    else markNoShow(app, id, userId);
    settleMeeting(app, id);
    return settlementView(app, id, userId);
  });
}
function markNoShow(app: AppContext, id: string, userId: string) {
  app.db.prepare("UPDATE attendance SET status='no_show' WHERE meeting_id=? AND user_id=?").run(id, userId);
  tell(app, id, userId, 'no_show_confirmed', '노쇼 확정', '확인 기간 만료 또는 운영자 판정으로 노쇼가 확정되었습니다.');
}
function track(app: AppContext, id: string, userId: string, result: LedgerResult) {
  for (const entry of result.entries)
    app.db.prepare('INSERT INTO settlement_allocations VALUES (?,?,?)').run(id, userId, entry.id);
}
export function settleMeeting(app: AppContext, id: string): boolean {
  refuseCurrentMeeting(app, id);
  return transaction(app.db, () => {
    const meeting = meetingRow(app, id);
    if (meeting.status !== 'confirmed' || app.clock.now().getTime() < Date.parse(meeting.ends_at)) return false;
    const all = members(app, id);
    if (all.some((m) => ['pending', 'unverified', 'objection_pending'].includes(m.status))) return false;
    const verified = all.filter((m) => m.status === 'verified'),
      missing = all.filter((m) => m.status === 'no_show');
    const pool = missing.length * meeting.escrow_amount,
      totalDistributed = verified.length ? Math.floor(pool / verified.length) * verified.length : 0;
    let offset = 0;
    for (const m of missing) {
      if (verified.length === 0) returnEscrow(app, meeting, m.user_id, '전원 노쇼 반환 규칙');
      else {
        track(
          app,
          id,
          m.user_id,
          forfeit(app, {
            meetingId: id,
            userId: m.user_id,
            amount: meeting.escrow_amount,
            idempotencyKey: `settle:${id}:${m.user_id}:forfeit`,
          }),
        );
        const amounts = new Map<string, number>();
        let remainder = 0;
        for (let n = 0; n < meeting.escrow_amount; n++, offset++) {
          if (offset >= totalDistributed) {
            remainder++;
            continue;
          }
          const target = verified[offset % verified.length]!.user_id;
          amounts.set(target, (amounts.get(target) ?? 0) + 1);
        }
        for (const [target, amount] of amounts)
          track(
            app,
            id,
            m.user_id,
            reward(app, {
              meetingId: id,
              userId: target,
              amount,
              idempotencyKey: `settle:${id}:${m.user_id}:reward:${target}`,
            }),
          );
        if (remainder)
          track(
            app,
            id,
            m.user_id,
            transferToUnallocated(app, {
              meetingId: id,
              amount: remainder,
              idempotencyKey: `settle:${id}:${m.user_id}:unallocated`,
            }),
          );
      }
      app.db
        .prepare(
          "INSERT INTO penalties(meeting_id,user_id,reason,points,status,created_at) VALUES (?,?,'no_show',?,'active',?)",
        )
        .run(id, m.user_id, LEGACY_POLICY.noShowPenaltyPoints, app.clock.now().toISOString());
      tell(
        app,
        id,
        m.user_id,
        'penalty_applied',
        '매너 감점',
        `노쇼로 매너 평점 ${LEGACY_POLICY.noShowPenaltyPoints}점이 차감되었습니다.`,
      );
    }
    if (missing.length && verified.length)
      for (const m of verified)
        tell(
          app,
          id,
          m.user_id,
          'reward_paid',
          '보상 지급',
          `${Math.floor(pool / verified.length)}토큰이 지급되었습니다.`,
        );
    app.db.prepare("UPDATE meetings SET status='settled' WHERE id=?").run(id);
    for (const m of verified)
      tell(
        app,
        id,
        m.user_id,
        'rating_requested',
        '함께한 멤버를 평가해 주세요',
        `매너·시간 엄수·실력 적합도를 예정 종료 후 ${LEGACY_POLICY.ratingDays}일 이내에 평가할 수 있습니다.`,
      );
    return true;
  });
}
/** The clock of meetings from before the pivot (policy version 1). Current meetings have their own steps in meeting-clock.ts. */
export function processLegacyMeetingClock(app: AppContext): void {
  transaction(app.db, () => {
    closeAttendance(app);
    const meetings = app.db
      .prepare("SELECT * FROM meetings WHERE status='confirmed' AND policy_version = 1")
      .all() as unknown as MeetingRow[];
    for (const meeting of meetings) {
      if (app.clock.now().getTime() >= confirmationEnd(meeting))
        for (const m of members(app, meeting.id)) if (m.status === 'unverified') markNoShow(app, meeting.id, m.user_id);
      // Early attendance alone must not settle a meeting before its scheduled end.
      if (app.clock.now().getTime() >= Date.parse(meeting.ends_at)) settleMeeting(app, meeting.id);
    }
  });
}
export function correctRuling(app: AppContext, id: string, userId: string, input: unknown) {
  refuseCurrentMeeting(app, id);
  operator(app);
  const note = noteText(input);
  return transaction(app.db, () => {
    const previous = app.db
      .prepare('SELECT * FROM ruling_corrections WHERE meeting_id=? AND user_id=?')
      .get(id, userId);
    if (previous) return settlementView(app, id, userId);
    const meeting = meetingRow(app, id),
      own = attendanceRow(app, id, userId);
    if (meeting.status !== 'settled' || own.status !== 'no_show')
      throw new HttpError(409, 'correction_unavailable', '정산된 노쇼 판정만 정정할 수 있습니다.');
    let restored = true;
    const entries = app.db
      .prepare('SELECT entry_id FROM settlement_allocations WHERE meeting_id=? AND noshow_id=? ORDER BY entry_id')
      .all(id, userId) as { entry_id: number }[];
    if (entries.length) {
      try {
        transaction(app.db, () => {
          correctEntries(app, { entryIds: entries.map((e) => e.entry_id), idempotencyKey: `correct:${id}:${userId}` });
          returnEscrow(app, meeting, userId);
        });
      } catch (e) {
        if (!(e instanceof InsufficientBalanceError)) throw e;
        restored = false;
      }
    }
    app.db
      .prepare("UPDATE penalties SET status='reversed',reversed_at=? WHERE meeting_id=? AND user_id=?")
      .run(app.clock.now().toISOString(), id, userId);
    app.db
      .prepare("UPDATE attendance SET status='verified',verified_at=? WHERE meeting_id=? AND user_id=?")
      .run(app.clock.now().toISOString(), id, userId);
    app.db
      .prepare('INSERT INTO ruling_corrections VALUES (?,?,?,?,?,?)')
      .run(id, userId, restored ? 1 : 0, restored ? 0 : meeting.escrow_amount, note, app.clock.now().toISOString());
    for (const m of members(app, id))
      tell(
        app,
        id,
        m.user_id,
        'ruling_corrected',
        '출석 판정 정정',
        restored
          ? '출석 판정과 토큰 정정이 완료되었습니다.'
          : `출석 판정은 복구되었습니다. 토큰 미반환 ${meeting.escrow_amount} — 수동 처리 필요`,
      );
    return settlementView(app, id, userId);
  });
}
function cancel(app: AppContext, meeting: MeetingRow, reason: string) {
  for (const m of members(app, meeting.id)) {
    if (!m.returned) returnEscrow(app, meeting, m.user_id, '모임 취소');
    tell(
      app,
      meeting.id,
      m.user_id,
      'meeting_cancelled',
      '모임 취소',
      `${reason}: 남은 예치금은 모두 반환되며 감점은 없습니다.`,
    );
  }
  app.db.prepare("UPDATE meetings SET status='cancelled' WHERE id=?").run(meeting.id);
  app.db.prepare("UPDATE attendance SET status='cancelled' WHERE meeting_id=? AND status<>'verified'").run(meeting.id);
  appendMessage(app, meeting.id, {
    senderId: null,
    botKey: 'meeting_cancelled',
    body: `모임 취소 · ${reason}. 남은 예치금을 반환했습니다.`,
    labels: ['운영 안내'],
  });
}
function changeVenue(app: AppContext, meeting: MeetingRow): boolean {
  if (!meeting.venue_id) return false;
  app.db.prepare('INSERT OR IGNORE INTO unavailable_venues VALUES (?,?)').run(meeting.id, meeting.venue_id);
  const rows = app.db
    .prepare(
      "SELECT mm.user_id,r.id,r.conditions FROM meeting_members mm JOIN match_requests r ON r.id=mm.request_id JOIN attendance a ON a.meeting_id=mm.meeting_id AND a.user_id=mm.user_id WHERE mm.meeting_id=? AND a.status<>'cancelled' ORDER BY mm.request_id",
    )
    .all(meeting.id) as { user_id: string; id: number; conditions: string }[];
  const limits: VenueLimits[] = rows.map((r) => {
    const c = legacyConditions(r.conditions);
    return {
      requestId: r.id,
      category: meeting.category,
      departure: c.departure,
      maxTravelMinutes: c.maxTravelMinutes,
      maxExtraCostKrw: c.maxExtraCostKrw,
    };
  });
  const unavailable = new Set(
    (
      app.db.prepare('SELECT venue_id FROM unavailable_venues WHERE meeting_id=?').all(meeting.id) as {
        venue_id: string;
      }[]
    ).map((v) => v.venue_id),
  );
  const next = rankVenues(limits, {
    venues: listLegacyVenues(app).filter((v) => !unavailable.has(v.id)),
    travel: travelLookup(app),
  })[0];
  if (!next) return false;
  app.db.prepare('UPDATE meetings SET venue_id=? WHERE id=?').run(next.venue.id, meeting.id);
  app.db.prepare('DELETE FROM meeting_weather WHERE meeting_id=?').run(meeting.id);
  scheduleBot(app, meeting.id);
  rows.forEach((r, i) =>
    app.db
      .prepare('UPDATE meeting_members SET travel_minutes=? WHERE meeting_id=? AND user_id=?')
      .run(next.travel[i]!, meeting.id, r.user_id),
  );
  // Any pending location factor must be checked against the new venue.
  app.db.prepare("UPDATE attendance SET location_ok=0 WHERE meeting_id=? AND status='pending'").run(meeting.id);
  appendMessage(app, meeting.id, {
    senderId: null,
    botKey: `venue_changed:${next.venue.id}`,
    body: `장소 이용 불가로 ${next.venue.name}(으)로 변경했습니다. 모든 멤버의 이동 범위와 비용 한도를 충족합니다.`,
    labels: ['샘플 시설', '샘플 이동시간'],
  });
  for (const m of members(app, meeting.id))
    tell(app, meeting.id, m.user_id, 'venue_changed', '모임 장소 변경', `${next.venue.name}(으)로 변경되었습니다.`);
  return true;
}
export function cancelMeeting(app: AppContext, id: string, input: unknown) {
  refuseCurrentMeeting(app, id);
  operator(app);
  const reason = (input as { reason?: unknown } | undefined)?.reason;
  if (!cancellationReasons.some((r) => r === reason)) throw validationError({ reason: '취소 사유를 선택해 주세요.' });
  return transaction(app.db, () => {
    const meeting = meetingRow(app, id);
    if (meeting.status !== 'confirmed')
      throw new HttpError(409, 'cancel_unavailable', '확정된 미정산 모임만 취소할 수 있습니다.');
    if (reason === '장소 이용 불가' && changeVenue(app, meeting)) return { status: 'venue_changed' };
    cancel(app, meeting, String(reason));
    return { status: 'cancelled' };
  });
}
export function cancelParticipation(app: AppContext, id: string, userId: string) {
  refuseCurrentMeeting(app, id);
  return transaction(app.db, () => {
    const meeting = meetingRow(app, id),
      own = attendanceRow(app, id, userId);
    if (own.status === 'cancelled') return settlementView(app, id, userId);
    if (
      meeting.status !== 'confirmed' ||
      app.clock.now().getTime() > Date.parse(meeting.starts_at) - LEGACY_POLICY.freeCancellationHours * 3_600_000
    )
      throw new HttpError(
        409,
        'cancellation_deadline',
        '시작 24시간 전까지 취소할 수 있습니다. 이후 불참 시 노쇼 약관이 적용됩니다.',
      );
    returnEscrow(app, meeting, userId, '참여 취소');
    app.db.prepare("UPDATE attendance SET status='cancelled' WHERE meeting_id=? AND user_id=?").run(id, userId);
    app.db.prepare('DELETE FROM chat_room_members WHERE room_id=? AND user_id=?').run(id, userId);
    const remaining = app.db
      .prepare(
        "SELECT r.conditions FROM attendance a JOIN meeting_members mm ON mm.meeting_id=a.meeting_id AND mm.user_id=a.user_id JOIN match_requests r ON r.id=mm.request_id WHERE a.meeting_id=? AND a.status<>'cancelled'",
      )
      .all(id) as { conditions: string }[];
    if (
      remaining.length === 0 ||
      remaining.some((r) => legacyConditions(r.conditions).sizeMin > remaining.length)
    )
      cancel(app, meeting, '참여 취소로 최소 인원 미달');
    return settlementView(app, id, userId);
  });
}
export function makeDemoNoShow(app: AppContext, id: string, input: unknown) {
  refuseCurrentMeeting(app, id);
  operator(app);
  const selected = (input as { userIds?: unknown } | undefined)?.userIds;
  if (!Array.isArray(selected) || selected.length === 0 || !selected.every((u) => typeof u === 'string'))
    throw validationError({ userIds: '미확인으로 남길 멤버를 선택해 주세요.' });
  const meeting = meetingRow(app, id);
  if (meeting.status !== 'confirmed' || meeting.category === 'online-study')
    throw validationError({ meeting: '진행 중인 오프라인 모임에서 사용해 주세요.' });
  const all = members(app, id);
  if (selected.some((u) => !all.some((m) => m.user_id === u && m.status === 'pending')))
    throw validationError({ userIds: '아직 확인 대기 중인 멤버만 미확인으로 남길 수 있습니다.' });
  return transaction(app.db, () => {
    const data = demoAttendance(app, id);
    if (!data.venue) throw validationError({ venue: '장소가 없습니다.' });
    app.clock.set(new Date(meeting.starts_at));
    for (const m of all)
      if (!selected.includes(m.user_id) && m.status === 'pending') {
        offlineCheckin(app, id, m.user_id, {
          factor: 'location',
          source: 'demo',
          lat: data.venue.lat,
          lng: data.venue.lng,
        });
        offlineCheckin(app, id, m.user_id, { factor: 'code', source: 'typed', code: data.code });
      }
    app.clock.set(new Date(checkinWindow(meeting).close + 1));
    processLegacyMeetingClock(app);
    return { status: 'unverified' };
  });
}
export function settlementView(app: AppContext, id: string, userId: string): SettlementView {
  refuseCurrentMeeting(app, id);
  const meeting = meetingRow(app, id);
  attendanceRow(app, id, userId);
  const objections = app.db
    .prepare(
      'SELECT o.user_id AS userId,u.nickname,o.body,o.ruling,o.note,o.ruled_at AS ruledAt FROM objections o JOIN users u ON u.id=o.user_id WHERE meeting_id=?',
    )
    .all(id) as {
    userId: string;
    nickname: string;
    body: string;
    ruling: string | null;
    note: string | null;
    ruledAt: string | null;
  }[];
  return {
    status: meeting.status,
    confirmationEndsAt: new Date(confirmationEnd(meeting)).toISOString(),
    cancellationDeadline: new Date(
      Date.parse(meeting.starts_at) - LEGACY_POLICY.freeCancellationHours * 3_600_000,
    ).toISOString(),
    objections: objections.map((o) => ({
      ...o,
      confirmations: app.db
        .prepare(
          'SELECT c.witness_id AS userId,u.nickname FROM objection_confirmations c JOIN users u ON u.id=c.witness_id WHERE meeting_id=? AND c.user_id=?',
        )
        .all(id, o.userId) as { userId: string; nickname: string }[],
    })),
    corrections: app.db
      .prepare(
        'SELECT user_id AS userId,tokens_restored AS tokensRestored,unreturned,note FROM ruling_corrections WHERE meeting_id=?',
      )
      .all(id) as unknown as SettlementView['corrections'],
    entries: app.db
      .prepare(
        'SELECT e.id,e.type,e.amount,e.user_id AS userId,u.nickname,e.corrects_entry_id AS correctsEntryId FROM ledger_entries e LEFT JOIN users u ON u.id=e.user_id WHERE e.meeting_id=? ORDER BY e.id',
      )
      .all(id) as unknown as SettlementView['entries'],
    unallocated: (
      app.db
        .prepare(
          "SELECT COALESCE(SUM(CASE WHEN e.type='unallocated' THEN e.amount WHEN original.type='unallocated' THEN -e.amount ELSE 0 END),0) AS n FROM ledger_entries e LEFT JOIN ledger_entries original ON original.id=e.corrects_entry_id WHERE e.meeting_id=?",
        )
        .get(id) as { n: number }
    ).n,
  };
}
