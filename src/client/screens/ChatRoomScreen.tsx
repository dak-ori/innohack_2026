// A members-only chat room: header summary (종목, 일시, 장소 or 온라인, 인원, 예치 상태), the messages
// with sender and time — the AI manager's messages set apart with their source labels — and an
// input pinned to the bottom. New messages arrive over the live channel; after a reconnect the
// room re-subscribes from its last message, so nothing is missed.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useParams } from 'react-router';
import type { ChatMessageResponse, ChatMessageView, ChatRoomResponse } from '../../shared/api.ts';
import { categoryLabel, districtLabel, meetingStatusLabel } from '../../shared/domain.ts';
import { formatSeoulDay, formatSeoulRange, seoulDateKey, seoulTimeKey } from '../../shared/time.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { Button, Chip, Notice, SourceLabel } from '../components/ui.tsx';
import { useRealtime, useServerFrames } from '../realtime.tsx';
import { senderName } from './chat-text.ts';

/** Same limit as the server (POLICY.chat.maxMessageLength); the server stays the authority. */
const MAX_LENGTH = 1000;
/** Within this distance of the bottom, a new message scrolls the list down. */
const STICK_TO_BOTTOM_PX = 120;

/** Adds messages by seq (duplicates from the live feed and the send response collapse). */
function merge(current: ChatMessageView[], incoming: readonly ChatMessageView[]): ChatMessageView[] {
  const bySeq = new Map(current.map((m) => [m.seq, m]));
  for (const m of incoming) bySeq.set(m.seq, m);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function Message({ message, showDay }: { message: ChatMessageView; showDay: boolean }) {
  const kind = message.kind === 'bot' ? 'msg-bot' : message.mine ? 'msg-mine' : 'msg-other';
  return (
    <>
      {showDay && <li className="msg-day">{formatSeoulDay(message.createdAt)}</li>}
      <li className={`msg ${kind}`}>
        <span className="msg-meta">
          <strong>{message.mine ? '나' : senderName(message)}</strong>
          <time dateTime={message.createdAt}>{seoulTimeKey(message.createdAt)}</time>
        </span>
        <p className="msg-body">{message.body}</p>
        {message.labels.length > 0 && (
          <span className="msg-labels">
            {message.labels.map((label) => (
              <SourceLabel key={label}>{label}</SourceLabel>
            ))}
          </span>
        )}
      </li>
    </>
  );
}

export function ChatRoomScreen() {
  const roomId = useParams().roomId ?? '';
  const { connected, subscribeRoom } = useRealtime();
  const [data, setData] = useState<ChatRoomResponse | null>(null);
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const lastSeq = useRef(0);
  const readSeq = useRef(0);
  const stick = useRef(true);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setMessages([]);
    setLoadError(null);
    lastSeq.current = 0;
    api<ChatRoomResponse>('GET', `/api/chat/rooms/${encodeURIComponent(roomId)}`)
      .then((room) => {
        if (cancelled) return;
        setData(room);
        setMessages(room.messages);
        readSeq.current = room.lastReadSeq;
      })
      .catch((error: unknown) => !cancelled && setLoadError(errorMessage(error)));
    return () => {
      cancelled = true;
    };
  }, [roomId]);

  // Subscribe once the history is loaded, from its last message.
  const loaded = data !== null;
  useEffect(() => {
    if (!loaded) return;
    return subscribeRoom(roomId, () => lastSeq.current);
  }, [loaded, roomId, subscribeRoom]);

  useServerFrames((frame) => {
    if (frame.type === 'subscribed' && frame.roomId === roomId) setMessages((m) => merge(m, frame.messages));
    if (frame.type === 'message' && frame.roomId === roomId) setMessages((m) => merge(m, [frame.message]));
  });

  // Track the last message; mark it read while the room is on screen.
  const markRead = useCallback(() => {
    const seq = lastSeq.current;
    if (seq <= readSeq.current || document.visibilityState !== 'visible') return;
    readSeq.current = seq;
    api('POST', `/api/chat/rooms/${encodeURIComponent(roomId)}/read`, { seq }).catch((error: unknown) => {
      readSeq.current = 0; // retry on the next message or focus
      console.warn('읽음 처리에 실패했습니다.', error);
    });
  }, [roomId]);

  useEffect(() => {
    lastSeq.current = messages.at(-1)?.seq ?? 0;
    if (loaded) markRead();
  }, [messages, loaded, markRead]);

  useEffect(() => {
    document.addEventListener('visibilitychange', markRead);
    return () => document.removeEventListener('visibilitychange', markRead);
  }, [markRead]);

  // Keep the newest message in view unless the reader scrolled up.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && stick.current) list.scrollTop = list.scrollHeight;
  }, [messages]);

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (sending) return;
    setSending(true);
    setSendError(null);
    try {
      const { message } = await api<ChatMessageResponse>(
        'POST',
        `/api/chat/rooms/${encodeURIComponent(roomId)}/messages`,
        { body: draft },
      );
      stick.current = true;
      setMessages((m) => merge(m, [message]));
      setDraft('');
    } catch (error) {
      setSendError(error instanceof ApiError ? (error.fields.body ?? error.message) : errorMessage(error));
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends, Shift+Enter adds a line; never while a Korean IME is composing.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  if (loadError) {
    return (
      <div className="screen">
        <Notice tone="error">
          <p>{loadError}</p>
          <Link to="/chat" className="btn btn-secondary">
            채팅 목록으로
          </Link>
        </Notice>
      </div>
    );
  }
  if (!data) return <p className="muted">불러오는 중…</p>;

  const { room, members } = data;
  const length = [...draft].length;
  return (
    <div className="chat-room">
      <header className="chat-head">
        <Link to={`/meetings/${roomId}`} className="btn btn-secondary">
          모임 · 출석 확인
        </Link>
        <div className="chat-head-title">
          <Link to="/chat" className="btn btn-ghost chat-back" aria-label="채팅 목록으로">
            ‹ 목록
          </Link>
          <Chip>{categoryLabel(room.category)}</Chip>
          <h1>{room.venue ? room.venue.name : '온라인 모임'}</h1>
        </div>
        <dl className="chat-facts">
          <div>
            <dt>일시</dt>
            <dd>{formatSeoulRange(room.startsAt, room.endsAt)}</dd>
          </div>
          <div>
            <dt>장소</dt>
            <dd>
              {room.venue ? (
                <>
                  {districtLabel(room.venue.district)} <SourceLabel>샘플 시설</SourceLabel>
                </>
              ) : (
                '온라인'
              )}
            </dd>
          </div>
          <div>
            <dt>인원</dt>
            <dd>{room.memberCount}명</dd>
          </div>
          <div>
            <dt>예치</dt>
            <dd>
              {room.escrow.held ? (
                <span className="status-chip status-matched">
                  1인 예치 기준 {room.escrow.amount}토큰 · 반환 현황은 모임 화면
                </span>
              ) : (
                <span className="status-chip">{meetingStatusLabel(room.meetingStatus)}</span>
              )}
            </dd>
          </div>
        </dl>
        <details className="chat-members">
          <summary>멤버 {members.length}명 보기</summary>
          <ul>
            {members.map((m, i) => (
              <li key={`${i}-${m.nickname}`}>
                <strong>{m.nickname}</strong>
                <span className="chips">
                  <Chip>숙련도 {m.skill}</Chip>
                  <Chip>매너 {m.manner.toFixed(1)}</Chip>
                  <Chip>{m.ageBand}</Chip>
                </span>
              </li>
            ))}
          </ul>
        </details>
      </header>

      {!connected && (
        <p className="chat-offline small">
          실시간 연결이 끊겨 다시 연결하는 중입니다. 보낸 메시지는 저장되고, 연결되면 놓친 메시지를 받아옵니다.
        </p>
      )}

      <ol
        className="msg-list"
        ref={listRef}
        aria-label="메시지"
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_TO_BOTTOM_PX;
        }}
      >
        {messages.length === 0 && (
          <li className="msg-empty muted">AI 매니저가 곧 인사를 건넵니다. 먼저 인사를 남겨도 좋아요.</li>
        )}
        {messages.map((m, i) => (
          <Message
            key={m.seq}
            message={m}
            showDay={i === 0 || seoulDateKey(messages[i - 1]?.createdAt ?? m.createdAt) !== seoulDateKey(m.createdAt)}
          />
        ))}
      </ol>

      <form className="composer" onSubmit={(e) => void send(e)}>
        <label htmlFor="chat-input" className="sr-only">
          메시지
        </label>
        <textarea
          id="chat-input"
          rows={1}
          value={draft}
          placeholder="메시지를 입력하세요"
          aria-invalid={sendError ? true : undefined}
          aria-describedby={sendError ? 'chat-input-error' : 'chat-input-count'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <Button type="submit" disabled={sending || draft.trim() === '' || length > MAX_LENGTH}>
          보내기
        </Button>
        <p className="composer-note small">
          {sendError ? (
            <span id="chat-input-error" className="field-error" role="alert">
              {sendError}
            </span>
          ) : (
            <span id="chat-input-count" className={length > MAX_LENGTH ? 'field-error' : 'muted'}>
              {length.toLocaleString('ko-KR')} / {MAX_LENGTH.toLocaleString('ko-KR')}자
            </span>
          )}
        </p>
      </form>
    </div>
  );
}
