// The realtime endpoint (NFR-02): WebSocket at /api/ws on the same HTTP server, authenticated by
// the same `sid` session cookie. The handshake answers 401 without a session and 403 for a page of
// another origin (a cross-site page must not ride the cookie). After that the client subscribes to
// rooms; the chat service decides membership. Protocol frames: `ClientFrame` / `ServerFrame`.
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { ClientFrame, ServerFrame } from '../../shared/api.ts';
import type { AppContext } from '../context.ts';
import type { RealtimeConnection } from '../realtime.ts';
import { findSession } from '../services/auth.ts';
import { parseSeq, subscribeRoom } from '../services/chat.ts';
import { readCookie, SESSION_COOKIE } from './cookies.ts';
import { HttpError } from './errors.ts';

export const WEBSOCKET_PATH = '/api/ws';

/** Client frames are tiny (subscribe/unsubscribe); anything larger is refused by the socket. */
const MAX_FRAME_BYTES = 4 * 1024;

const STATUS_TEXT: Record<number, string> = { 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found' };

function refuse(socket: Duplex, status: number): void {
  socket.end(`HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Browsers always send Origin on a WebSocket handshake; it must be this server's own origin. */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true; // not a browser page
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function parseFrame(data: RawData, isBinary: boolean): ClientFrame | null {
  if (isBinary) return null;
  let value: unknown;
  try {
    value = JSON.parse(data.toString());
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const frame = value as Record<string, unknown>;
  if (typeof frame.roomId !== 'string') return null;
  if (frame.type === 'unsubscribe') return { type: 'unsubscribe', roomId: frame.roomId };
  if (frame.type === 'subscribe' && typeof frame.afterSeq === 'number') return { type: 'subscribe', roomId: frame.roomId, afterSeq: frame.afterSeq };
  return null;
}

function handleFrame(app: AppContext, conn: RealtimeConnection, frame: ClientFrame): void {
  if (frame.type === 'unsubscribe') {
    app.realtime.unsubscribe(conn, frame.roomId);
    return;
  }
  try {
    const messages = subscribeRoom(app, conn, frame.roomId, parseSeq(frame.afterSeq, 'afterSeq'));
    conn.send({ type: 'subscribed', roomId: frame.roomId, messages });
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    conn.send({ type: 'subscribe_denied', roomId: frame.roomId, code: error.code, message: error.message });
  }
}

/** Accepts WebSocket upgrades on `server` for the app's realtime hub. */
export function attachWebSocket(server: Server, app: AppContext): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Until ws takes the socket over, a reset by the peer must not crash the process.
    const onSocketError = (error: Error) => console.warn('WebSocket handshake socket error', error.message);
    socket.on('error', onSocketError);
    const path = (req.url ?? '/').split('?')[0];
    if (path !== WEBSOCKET_PATH) return refuse(socket, 404);
    if (!sameOrigin(req)) return refuse(socket, 403);
    const sessionId = readCookie(req, SESSION_COOKIE);
    const session = sessionId ? findSession(app, sessionId) : null;
    if (!session) return refuse(socket, 401);
    socket.removeListener('error', onSocketError);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const conn: RealtimeConnection = {
        userId: session.userId,
        sessionId: session.id,
        send(frame: ServerFrame) {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
        },
        close(code, reason) {
          ws.close(code, reason);
        },
      };
      app.realtime.add(conn);
      ws.on('message', (data, isBinary) => {
        const frame = parseFrame(data, isBinary);
        if (!frame) {
          conn.send({ type: 'error', code: 'invalid_frame', message: '알 수 없는 요청입니다.' });
          return;
        }
        try {
          handleFrame(app, conn, frame);
        } catch (error) {
          console.error('WebSocket frame failed', error);
          conn.send({ type: 'error', code: 'internal', message: '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' });
        }
      });
      ws.on('close', () => app.realtime.remove(conn));
      // A protocol error (e.g. an oversized frame) closes the socket; 'close' then unregisters it.
      ws.on('error', (error) => console.warn('WebSocket error', error.message));
    });
  });
}
