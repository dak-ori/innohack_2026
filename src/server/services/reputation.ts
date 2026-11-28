import type { AppContext } from '../context.ts';
import { LEGACY_POLICY } from '../policy.ts';
import type { ReputationView } from '../../shared/settlement.ts';

export function ratingAverages(app: AppContext, userId: string) {
  const row = app.db
    .prepare(
      'SELECT COUNT(*) AS count,AVG(manner) AS manner,AVG(punctuality) AS punctuality,AVG(skill_fit) AS skillFit FROM peer_ratings WHERE target_id=?',
    )
    .get(userId) as { count: number; manner: number | null; punctuality: number | null; skillFit: number | null };
  return {
    count: row.count,
    manner: row.manner ?? LEGACY_POLICY.newUserMannerRating,
    punctuality: row.punctuality ?? 3,
    skillFit: Math.max(-1, Math.min(1, row.skillFit ?? 0)),
  };
}
export const effectiveSkill = (app: AppContext, userId: string, declared: number) =>
  declared + ratingAverages(app, userId).skillFit;

export function effectiveManner(app: AppContext, userId: string): number {
  const row = app.db
    .prepare("SELECT COALESCE(SUM(points),0) AS points FROM penalties WHERE user_id=? AND status='active'")
    .get(userId) as { points: number };
  return Math.max(1, Math.min(5, ratingAverages(app, userId).manner - row.points));
}
export function reputation(app: AppContext, userId: string): ReputationView {
  const counts = app.db
    .prepare(
      "SELECT COALESCE(SUM(status='verified'),0) AS attended,COALESCE(SUM(status='no_show'),0) AS noShow FROM attendance WHERE user_id=?",
    )
    .get(userId) as { attended: number; noShow: number };
  const penalties = app.db
    .prepare(
      'SELECT meeting_id AS meetingId,reason,points,status,created_at AS createdAt,reversed_at AS reversedAt FROM penalties WHERE user_id=? ORDER BY created_at DESC',
    )
    .all(userId) as unknown as ReputationView['penalties'];
  const ratings = ratingAverages(app, userId);
  return {
    manner: effectiveManner(app, userId),
    ...counts,
    penalties,
    punctuality: ratings.punctuality,
    ratingCount: ratings.count,
    skillFit: ratings.skillFit,
    baseManner: ratings.manner,
  };
}
