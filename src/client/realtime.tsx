// The live channel (NFR-02): one WebSocket per signed-in user at /api/ws, authenticated by the
// session cookie. It reconnects with backoff and, on every (re)connect, re-subscribes the rooms a
// screen keeps open from the last message it has, so missed messages arrive. It also keeps the
// unread count of the 알림함 (앱 안 알림) for the notification bell.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ClientFrame, NotificationsResponse, ServerFrame } from '../shared/api.ts';
import { api } from './api.ts';
import { useSession } from './session.tsx';

type Listener = (frame: ServerFrame) => void;

interface RealtimeValue {
  /** The socket is open; while false, screens show that live updates are reconnecting. */
  connected: boolean;
  /** Receives every server frame while registered; returns the unregister function. */
  listen(listener: Listener): () => void;
  /** Keeps a room subscribed while registered; `afterSeq()` is the last message the screen has. */
  subscribeRoom(roomId: string, afterSeq: () => number): () => void;
  /** 알림함 unread count, kept current by pushed notifications. */
  unread: number;
  setUnread(unread: number): void;
}

const RealtimeContext = createContext<RealtimeValue | null>(null);

const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 10_000;

const socketUrl = () => `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/api/ws`;

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const userId = state.status === 'ready' ? (state.session?.user.id ?? null) : null;
  const [connected, setConnected] = useState(false);
  const [unread, setUnread] = useState(0);
  const listeners = useRef(new Set<Listener>());
  const rooms = useRef(new Map<string, Set<() => number>>());
  const socket = useRef<WebSocket | null>(null);

  const send = useCallback((frame: ClientFrame) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(frame));
  }, []);

  /** Subscribes from the smallest last-seen seq among the screens holding the room. */
  const sendSubscribe = useCallback(
    (roomId: string) => {
      const getters = rooms.current.get(roomId);
      if (getters && getters.size > 0) send({ type: 'subscribe', roomId, afterSeq: Math.min(...[...getters].map((get) => get())) });
    },
    [send],
  );

  useEffect(() => {
    if (!userId) return;
    let disposed = false;
    let attempt = 0;
    let timer: number | undefined;

    const refreshUnread = () =>
      api<NotificationsResponse>('GET', `/api/users/${userId}/notifications`)
        .then((r) => !disposed && setUnread(r.unread))
        // The bell keeps its last count; the next push or reconnect updates it.
        .catch((error: unknown) => console.warn('알림 개수를 불러오지 못했습니다.', error));

    const connect = () => {
      const ws = new WebSocket(socketUrl());
      socket.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setConnected(true);
        void refreshUnread();
        for (const roomId of rooms.current.keys()) sendSubscribe(roomId);
      };
      ws.onmessage = (event) => {
        const frame = JSON.parse(String(event.data)) as ServerFrame;
        if (frame.type === 'notification') setUnread(frame.unread);
        for (const listener of listeners.current) listener(frame);
      };
      ws.onclose = () => {
        if (socket.current === ws) socket.current = null;
        setConnected(false);
        if (disposed) return;
        const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** attempt);
        attempt += 1;
        timer = window.setTimeout(connect, delay);
      };
    };

    void refreshUnread();
    connect();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      socket.current?.close();
      socket.current = null;
      setConnected(false);
      setUnread(0);
    };
  }, [userId, sendSubscribe]);

  const listen = useCallback((listener: Listener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const subscribeRoom = useCallback(
    (roomId: string, afterSeq: () => number) => {
      const getters = rooms.current.get(roomId) ?? new Set<() => number>();
      getters.add(afterSeq);
      rooms.current.set(roomId, getters);
      sendSubscribe(roomId);
      return () => {
        getters.delete(afterSeq);
        if (getters.size === 0) {
          rooms.current.delete(roomId);
          send({ type: 'unsubscribe', roomId });
        }
      };
    },
    [send, sendSubscribe],
  );

  const value = useMemo(() => ({ connected, listen, subscribeRoom, unread, setUnread }), [connected, listen, subscribeRoom, unread]);
  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeValue {
  const value = useContext(RealtimeContext);
  if (!value) throw new Error('useRealtime must be used inside RealtimeProvider');
  return value;
}

/** Calls `listener` for every server frame while the component is mounted. */
export function useServerFrames(listener: Listener): void {
  const { listen } = useRealtime();
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(() => listen((frame) => latest.current(frame)), [listen]);
}
