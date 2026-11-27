import type { AppContext } from '../context.ts';
import { POLICY } from '../policy.ts';

export function effectiveManner(app: AppContext,userId:string):number {
 const row=app.db.prepare("SELECT COALESCE(SUM(points),0) AS points FROM penalties WHERE user_id=? AND status='active'").get(userId) as {points:number};
 return Math.max(1,Math.min(5,POLICY.newUserMannerRating-row.points));
}
export function reputation(app:AppContext,userId:string){
 const counts=app.db.prepare("SELECT COALESCE(SUM(status='verified'),0) AS attended,COALESCE(SUM(status='no_show'),0) AS noShow FROM attendance WHERE user_id=?").get(userId) as {attended:number;noShow:number};
 const penalties=app.db.prepare('SELECT meeting_id AS meetingId,reason,points,status,created_at AS createdAt,reversed_at AS reversedAt FROM penalties WHERE user_id=? ORDER BY created_at DESC').all(userId);
 return {manner:effectiveManner(app,userId),...counts,penalties};
}
