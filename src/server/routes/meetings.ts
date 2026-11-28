import type { MeetingOverview } from '../../shared/consent.ts';
import { userRoute } from '../http/router.ts';
import { meetingOverview } from '../services/meeting-view.ts';

// Members only: 403 for anyone who is not in the meeting, 401 without a session.
export const meetingRoutes = [
  userRoute('GET', '/api/meetings/:id/overview', (c): MeetingOverview => meetingOverview(c.app, c.params.id ?? '', c.session.userId)),
];
