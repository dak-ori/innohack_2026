// 현장 코드 출석 of current meetings. The member is always the session's user; only the operator
// route returns the code.
import type { CheckinCodeResponse, CheckinResult, QrAttendanceView } from '../../shared/qr-attendance.ts';
import { operatorRoute, userRoute } from '../http/router.ts';
import { checkinCode, codeCheckin, getQrAttendance } from '../services/qr-attendance.ts';

export const qrAttendanceRoutes = [
  userRoute(
    'GET',
    '/api/meetings/:id/qr-attendance',
    (c): QrAttendanceView => getQrAttendance(c.app, c.params.id ?? '', c.session.userId),
  ),
  userRoute(
    'POST',
    '/api/meetings/:id/checkin',
    (c): CheckinResult => codeCheckin(c.app, c.params.id ?? '', c.session.userId, c.body),
  ),
  operatorRoute(
    'GET',
    '/api/operator/meetings/:id/checkin-code',
    (c): CheckinCodeResponse => checkinCode(c.app, c.params.id ?? ''),
  ),
];
