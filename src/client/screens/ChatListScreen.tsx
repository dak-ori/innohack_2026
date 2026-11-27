// 채팅: my members-only rooms with the last message and my unread count. The rooms stay subscribed
// while this screen is open, so a new message or a newly opened room updates the list live.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { ChatRoomListItem, ChatRoomsResponse } from '../../shared/api.ts';
import { categoryLabel } from '../../shared/domain.ts';
import { formatSeoulRange } from '../../shared/time.ts';
import { api, errorMessage } from '../api.ts';
import { Card, Chip, Notice, PageHeader } from '../components/ui.tsx';
import { useRealtime, useServerFrames } from '../realtime.tsx';
import { senderName } from './chat-text.ts';

export function ChatListScreen() {
  const { subscribeRoom, connected } = useRealtime();
  const [rooms, setRooms] = useState<ChatRoomListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastSeq = useRef(new Map<string, number>());

  const load = useCallback(async () => {
    try {
      const { rooms: list } = await api<ChatRoomsResponse>('GET', '/api/chat/rooms');
      for (const r of list) lastSeq.current.set(r.id, r.lastMessage?.seq ?? 0);
      setRooms(list);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, connected]);

  const roomIds = rooms?.map((r) => r.id).join(',') ?? '';
  useEffect(() => {
    if (!roomIds) return;
    const unsubscribe = roomIds.split(',').map((id) => subscribeRoom(id, () => lastSeq.current.get(id) ?? 0));
    return () => unsubscribe.forEach((u) => u());
  }, [roomIds, subscribeRoom]);

  useServerFrames((frame) => {
    const changed =
      (frame.type === 'message' && lastSeq.current.has(frame.roomId)) ||
      (frame.type === 'subscribed' && frame.messages.length > 0) ||
      (frame.type === 'notification' && frame.notification.type === 'room_opened');
    if (changed) void load();
  });

  return (
    <div className="screen">
      <PageHeader title="채팅" description="매칭이 확정되고 예치가 끝난 멤버만 들어오는 전용 채팅방입니다. 연락처 없이 대화할 수 있어요." />
      {error && (
        <Notice tone="error">
          <p>{error}</p>
          <button type="button" className="btn btn-secondary" onClick={() => void load()}>다시 시도</button>
        </Notice>
      )}
      {rooms === null ? (
        !error && <p className="muted">불러오는 중…</p>
      ) : rooms.length === 0 ? (
        <Card>
          <p className="muted">아직 열린 채팅방이 없습니다. 매칭이 확정되면 멤버 전용 채팅방이 자동으로 열립니다.</p>
          <Link to="/match" className="btn btn-secondary">
            매칭하러 가기
          </Link>
        </Card>
      ) : (
        <ul className="room-list">
          {rooms.map((room) => (
            <li key={room.id}>
              <Link to={`/chat/${room.id}`} className="room-item">
                <span className="room-item-head">
                  <Chip>{categoryLabel(room.category)}</Chip>
                  <strong className="room-item-title">{room.venue ? room.venue.name : '온라인 모임'}</strong>
                  {room.unread > 0 && (
                    <span className="count-badge" aria-label={`읽지 않은 메시지 ${room.unread}개`}>
                      {room.unread}
                    </span>
                  )}
                </span>
                <span className="muted small">
                  {formatSeoulRange(room.startsAt, room.endsAt)} · {room.memberCount}명
                </span>
                <span className="room-item-last">
                  {room.lastMessage ? `${senderName(room.lastMessage)}: ${room.lastMessage.body}` : '아직 메시지가 없습니다.'}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
