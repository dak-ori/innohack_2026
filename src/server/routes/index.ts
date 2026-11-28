// Every API route. Add a new feature's route list here.
import type { Route } from '../http/router.ts';
import { authRoutes } from './auth.ts';
import { chatRoutes } from './chat.ts';
import { demoRoutes } from './demo.ts';
import { healthRoutes } from './health.ts';
import { matchRoutes } from './match.ts';
import { notificationRoutes } from './notifications.ts';
import { operatorRoutes } from './operator.ts';
import { profileRoutes } from './profile.ts';
import { walletRoutes } from './wallet.ts';
import { attendanceRoutes } from './attendance.ts';
import { settlementRoutes } from './settlement.ts';
import { baseballRoutes } from './baseball.ts';
import { weatherWatchRoutes } from './weather-watch.ts';
import { qrAttendanceRoutes } from './qr-attendance.ts';
import { proposalRoutes } from './proposals.ts';
import { meetingRoutes } from './meetings.ts';

export const routes: readonly Route[] = [
  ...healthRoutes,
  ...authRoutes,
  ...profileRoutes,
  ...walletRoutes,
  ...matchRoutes,
  ...chatRoutes,
  ...notificationRoutes,
  ...attendanceRoutes,
  ...settlementRoutes,
  ...demoRoutes,
  ...operatorRoutes,
  ...baseballRoutes,
  ...weatherWatchRoutes,
  ...qrAttendanceRoutes,
  ...proposalRoutes,
  ...meetingRoutes,
];
