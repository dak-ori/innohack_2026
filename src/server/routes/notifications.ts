import type { NotificationsResponse } from '../../shared/api.ts';
import { validationError } from '../http/errors.ts';
import { ensureSelf, userRoute, type UserContext } from '../http/router.ts';
import { listNotifications, markAllNotificationsRead, markNotificationRead } from '../services/notifications.ts';

function notificationId(c: UserContext): number {
  const id = Number(c.params.notificationId);
  if (!Number.isSafeInteger(id) || id < 1) throw validationError({ notificationId: '알림 id가 올바르지 않습니다.' });
  return id;
}

// 알림함 (앱 안 알림, standing in for push): the logged-in user's own notifications only (403 otherwise).
export const notificationRoutes = [
  userRoute('GET', '/api/users/:id/notifications', (c): NotificationsResponse => {
    ensureSelf(c, c.params.id ?? '');
    return listNotifications(c.app, c.session.userId);
  }),
  userRoute('POST', '/api/users/:id/notifications/read-all', (c): NotificationsResponse => {
    ensureSelf(c, c.params.id ?? '');
    return markAllNotificationsRead(c.app, c.session.userId);
  }),
  userRoute('POST', '/api/users/:id/notifications/:notificationId/read', (c): NotificationsResponse => {
    ensureSelf(c, c.params.id ?? '');
    return markNotificationRead(c.app, c.session.userId, notificationId(c));
  }),
];
