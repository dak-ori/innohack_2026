// In-app notifications (앱 안 알림, standing in for push — NFR-02). Any service records an event
// for a user with `notify`; the notification is stored and, once the caller's transaction commits,
// pushed live to that user's open sockets. `type` is an open string, so later tasks add event types
// without a schema change. Every read and change acts on the caller's own notifications only.
import type { NotificationsResponse, NotificationView } from '../../shared/api.ts';
import type { AppContext } from '../context.ts';
import { afterCommit } from '../db.ts';
import { forbidden, notFound } from '../http/errors.ts';
import { POLICY } from '../policy.ts';

export interface NotificationInput {
  type: string;
  title: string;
  body: string;
  link: string | null;
}

interface NotificationRow {
  id: number;
  user_id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  created_at: string;
  read_at: string | null;
}

const COLUMNS = 'id, user_id, type, title, body, link, created_at, read_at';

const toView = (row: NotificationRow): NotificationView => ({
  id: row.id,
  type: row.type,
  title: row.title,
  body: row.body,
  link: row.link,
  createdAt: row.created_at,
  read: row.read_at !== null,
});

export function unreadCount(app: AppContext, userId: string): number {
  const row = app.db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(userId) as { n: number };
  return row.n;
}

/** Records a notification for `userId` and delivers it live after the surrounding transaction commits. */
export function notify(app: AppContext, userId: string, input: NotificationInput): NotificationView {
  const row = app.db
    .prepare(`INSERT INTO notifications (user_id, type, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING ${COLUMNS}`)
    .get(userId, input.type, input.title, input.body, input.link, app.clock.now().toISOString()) as unknown as NotificationRow;
  const notification = toView(row);
  afterCommit(app.db, () => {
    app.realtime.toUser(userId, { type: 'notification', notification, unread: unreadCount(app, userId) });
  });
  return notification;
}

/** The user's newest notifications with the unread count. */
export function listNotifications(app: AppContext, userId: string): NotificationsResponse {
  const rows = app.db
    .prepare(`SELECT ${COLUMNS} FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?`)
    .all(userId, POLICY.notifications.listLimit) as unknown as NotificationRow[];
  return { notifications: rows.map(toView), unread: unreadCount(app, userId) };
}

export function markNotificationRead(app: AppContext, userId: string, notificationId: number): NotificationsResponse {
  const row = app.db.prepare('SELECT user_id FROM notifications WHERE id = ?').get(notificationId) as { user_id: string } | undefined;
  if (!row) throw notFound('알림을 찾을 수 없습니다.');
  if (row.user_id !== userId) throw forbidden('본인의 알림만 읽음 처리할 수 있습니다.');
  app.db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL').run(app.clock.now().toISOString(), notificationId);
  return listNotifications(app, userId);
}

export function markAllNotificationsRead(app: AppContext, userId: string): NotificationsResponse {
  app.db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(app.clock.now().toISOString(), userId);
  return listNotifications(app, userId);
}
