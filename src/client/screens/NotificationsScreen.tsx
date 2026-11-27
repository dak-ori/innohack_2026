// 알림함: in-app notifications standing in for push (앱 안 알림, 모의 푸시). New ones arrive live;
// opening one marks it read. Only the signed-in user's own notifications are listed.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { NotificationsResponse, NotificationView } from '../../shared/api.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { api, errorMessage } from '../api.ts';
import { Button, Card, Notice, PageHeader, SourceLabel } from '../components/ui.tsx';
import { useRealtime, useServerFrames } from '../realtime.tsx';
import { useSession } from '../session.tsx';

export function NotificationsScreen() {
  const { state } = useSession();
  const userId = state.status === 'ready' ? (state.session?.user.id ?? '') : '';
  const { setUnread } = useRealtime();
  const navigate = useNavigate();
  const [items, setItems] = useState<NotificationView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/users/${userId}/notifications`;

  const apply = useCallback(
    (response: NotificationsResponse) => {
      setItems(response.notifications);
      setUnread(response.unread);
      setError(null);
    },
    [setUnread],
  );

  const run = useCallback(
    (request: Promise<NotificationsResponse>) => request.then(apply).catch((e: unknown) => setError(errorMessage(e))),
    [apply],
  );

  useEffect(() => {
    void run(api<NotificationsResponse>('GET', base));
  }, [base, run]);

  useServerFrames((frame) => {
    if (frame.type === 'notification') setItems((list) => [frame.notification, ...(list ?? []).filter((n) => n.id !== frame.notification.id)]);
  });

  function open(n: NotificationView) {
    if (!n.read) void run(api<NotificationsResponse>('POST', `${base}/${n.id}/read`));
    if (n.link) void navigate(n.link);
  }

  const hasUnread = items?.some((n) => !n.read) ?? false;
  return (
    <div className="screen narrow">
      <PageHeader title="알림함" description="매칭 성사, 채팅방 개설 같은 소식을 앱 안에서 알려 드립니다." />
      <div className="row">
        <SourceLabel>앱 안 알림(모의 푸시)</SourceLabel>
        <span className="muted small">실제 푸시 서비스는 연결하지 않은 데모입니다.</span>
      </div>
      {error && (
        <Notice tone="error">
          <p>{error}</p>
        </Notice>
      )}
      <Card
        title="받은 알림"
        actions={
          <Button variant="secondary" disabled={!hasUnread} onClick={() => void run(api<NotificationsResponse>('POST', `${base}/read-all`))}>
            모두 읽음
          </Button>
        }
      >
        {items === null ? (
          <p className="muted">불러오는 중…</p>
        ) : items.length === 0 ? (
          <p className="muted">아직 받은 알림이 없습니다.</p>
        ) : (
          <ul className="notification-list">
            {items.map((n) => (
              <li key={n.id}>
                <button type="button" className={`notification${n.read ? '' : ' notification-unread'}`} onClick={() => open(n)}>
                  <span className="notification-title">
                    {!n.read && <span className="unread-dot" aria-label="읽지 않음" />}
                    <strong>{n.title}</strong>
                  </span>
                  <span>{n.body}</span>
                  <span className="muted small">{formatSeoulDateTime(n.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
