import { demoRoute, userRoute, ensureSelf } from '../http/router.ts';
import {
  fileObjection,
  confirmObjection,
  ruleObjection,
  correctRuling,
  cancelMeeting,
  cancelParticipation,
  settlementView,
  makeDemoNoShow,
} from '../services/settlement.ts';
import { processMeetingClock } from '../services/meeting-clock.ts';
import { isCurrentMeeting, noShowSettlementView } from '../services/noshow-settlement.ts';
import { reputation } from '../services/reputation.ts';
import { attendanceRow } from '../services/attendance.ts';
import { integrationStatus } from '../services/integrations.ts';
import { ratingOptions, submitRating } from '../services/ratings.ts';
import { userNextAction } from '../services/next-action.ts';

export const settlementRoutes = [
  userRoute('GET', '/api/users/:userId/next-action', (c) => {
    ensureSelf(c, c.params.userId ?? '');
    return userNextAction(c.app, c.session.userId);
  }),
  userRoute('GET', '/api/meetings/:id/ratings', (c) => ratingOptions(c.app, c.params.id ?? '', c.session.userId)),
  userRoute('POST', '/api/meetings/:id/ratings/:userId', (c) =>
    submitRating(c.app, c.params.id ?? '', c.session.userId, c.params.userId ?? '', c.body),
  ),
  userRoute('GET', '/api/meetings/:id/summary', (c) => {
    attendanceRow(c.app, c.params.id ?? '', c.session.userId);
    return {
      summary:
        c.app.db
          .prepare('SELECT body,source,label,reason FROM meeting_summaries WHERE meeting_id=?')
          .get(c.params.id ?? '') ?? null,
    };
  }),
  demoRoute('GET', '/api/demo/integrations', (c) => integrationStatus(c.app)),
  // A current meeting (stored policy snapshot) answers with NoShowSettlementView; a meeting from before the pivot with SettlementView.
  userRoute('GET', '/api/meetings/:id/settlement', (c) => {
    processMeetingClock(c.app);
    const id = c.params.id ?? '';
    return isCurrentMeeting(c.app, id)
      ? noShowSettlementView(c.app, id, c.session.userId)
      : settlementView(c.app, id, c.session.userId);
  }),
  userRoute('POST', '/api/meetings/:id/objection', (c) =>
    fileObjection(c.app, c.params.id ?? '', c.session.userId, c.body),
  ),
  userRoute('POST', '/api/meetings/:id/objections/:userId/confirm', (c) =>
    confirmObjection(c.app, c.params.id ?? '', c.session.userId, c.params.userId ?? ''),
  ),
  userRoute('POST', '/api/meetings/:id/cancel', (c) => cancelParticipation(c.app, c.params.id ?? '', c.session.userId)),
  userRoute('GET', '/api/users/:userId/reputation', (c) => {
    ensureSelf(c, c.params.userId ?? '');
    return reputation(c.app, c.session.userId);
  }),
  demoRoute('GET', '/api/demo/meetings/:id/settlement', (c) => {
    processMeetingClock(c.app);
    const member = c.app.db
      .prepare('SELECT user_id FROM attendance WHERE meeting_id=? LIMIT 1')
      .get(c.params.id ?? '') as { user_id: string } | undefined;
    return settlementView(c.app, c.params.id ?? '', member?.user_id ?? '');
  }),
  demoRoute('POST', '/api/demo/meetings/:id/objections/:userId/rule', (c) =>
    ruleObjection(c.app, c.params.id ?? '', c.params.userId ?? '', c.body),
  ),
  demoRoute('POST', '/api/demo/meetings/:id/corrections/:userId', (c) =>
    correctRuling(c.app, c.params.id ?? '', c.params.userId ?? '', c.body),
  ),
  demoRoute('POST', '/api/demo/meetings/:id/cancel', (c) => cancelMeeting(c.app, c.params.id ?? '', c.body)),
  demoRoute('POST', '/api/demo/meetings/:id/no-show', (c) => makeDemoNoShow(c.app, c.params.id ?? '', c.body)),
];
