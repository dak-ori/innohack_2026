import type { AppContext } from '../context.ts';
import { transaction } from '../db.ts';
import { forbidden, HttpError, validationError } from '../http/errors.ts';
import { LEGACY_POLICY } from '../policy.ts';
import { attendanceRow, meetingRow, refuseCurrentMeeting } from './attendance.ts';
import type { RatingOptions } from '../../shared/ratings.ts';

export function ratingOptions(app: AppContext, id: string, userId: string): RatingOptions {
  refuseCurrentMeeting(app, id);
  const meeting = meetingRow(app, id),
    own = attendanceRow(app, id, userId);
  const ends = Date.parse(meeting.ends_at) + LEGACY_POLICY.ratingDays * 86_400_000;
  return {
    available:
      meeting.status === 'settled' &&
      own.status === 'verified' &&
      app.clock.now().getTime() <= ends &&
      app.clock.now().getTime() >= Date.parse(meeting.ends_at),
    endsAt: new Date(ends).toISOString(),
    members: app.db
      .prepare(
        "SELECT a.user_id AS userId,u.nickname,EXISTS(SELECT 1 FROM peer_ratings r WHERE r.meeting_id=a.meeting_id AND r.rater_id=? AND r.target_id=a.user_id) AS rated FROM attendance a JOIN users u ON u.id=a.user_id WHERE a.meeting_id=? AND a.status='verified' AND a.user_id<>?",
      )
      .all(userId, id, userId) as unknown as RatingOptions['members'],
  };
}
export function submitRating(
  app: AppContext,
  id: string,
  raterId: string,
  targetId: string,
  input: unknown,
): RatingOptions {
  refuseCurrentMeeting(app, id);
  return transaction(app.db, () => {
    const meeting = meetingRow(app, id);
    if (raterId === targetId) throw forbidden('자신을 평가할 수 없습니다.');
    if (attendanceRow(app, id, raterId).status !== 'verified')
      throw forbidden('출석이 확인된 참가자만 평가할 수 있습니다.');
    if (attendanceRow(app, id, targetId).status !== 'verified')
      throw forbidden('함께 출석한 참가자만 평가할 수 있습니다.');
    if (meeting.status !== 'settled' || app.clock.now().getTime() < Date.parse(meeting.ends_at))
      throw new HttpError(409, 'rating_not_ready', '모임 종료와 정산 완료 후 평가할 수 있습니다.');
    if (app.clock.now().getTime() > Date.parse(meeting.ends_at) + LEGACY_POLICY.ratingDays * 86_400_000)
      throw new HttpError(409, 'rating_expired', '평가 기간 7일이 지났습니다.');
    if (
      app.db
        .prepare('SELECT 1 FROM peer_ratings WHERE meeting_id=? AND rater_id=? AND target_id=?')
        .get(id, raterId, targetId)
    )
      throw new HttpError(409, 'duplicate_rating', '이 모임에서 이미 평가한 참가자입니다.');
    const body = input as { manner?: unknown; punctuality?: unknown; skillFit?: unknown } | undefined;
    const { manner, punctuality, skillFit } = body ?? {};
    if (
      typeof manner !== 'number' ||
      !Number.isInteger(manner) ||
      manner < 1 ||
      manner > 5 ||
      typeof punctuality !== 'number' ||
      !Number.isInteger(punctuality) ||
      punctuality < 1 ||
      punctuality > 5 ||
      typeof skillFit !== 'number' ||
      ![-1, 0, 1].includes(skillFit)
    )
      throw validationError({ rating: '매너·시간 엄수 1~5점, 실력 적합도 낮음·적절·높음 중 선택해 주세요.' });
    app.db
      .prepare('INSERT INTO peer_ratings VALUES (?,?,?,?,?,?,?)')
      .run(id, raterId, targetId, manner, punctuality, skillFit, app.clock.now().toISOString());
    return ratingOptions(app, id, raterId);
  });
}
