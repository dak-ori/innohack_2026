// Chat test helpers: confirmed groups from before the pivot (see legacy-fixtures.ts) and a WebSocket
// client that buffers server frames so a test can await the next frame of a type.
import { WebSocket } from 'ws';
import type { ClientFrame, ServerFrame } from '../src/shared/api.ts';
import { WEBSOCKET_PATH } from '../src/server/http/websocket.ts';
import type { TestClient, TestServer } from './helpers.ts';

/**
 * A confirmed legacy group of `labels.length` fixture users for `category` (three days ahead, 19:00,
 * a group of exactly that size) with its chat room. Without `settle: false` the bot job finishes too.
 */
export { formLegacyGroup as formGroup, type LegacyGroup as Group } from './legacy-fixtures.ts';

type FrameOf<T extends ServerFrame['type']> = Extract<ServerFrame, { type: T }>;

export class TestSocket {
  readonly ws: WebSocket;
  readonly frames: ServerFrame[] = [];
  #waiters: (() => void)[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      this.frames.push(JSON.parse(data.toString()) as ServerFrame);
      for (const wake of this.#waiters.splice(0)) wake();
    });
  }

  /** Opens a socket with the client's session cookie; rejects with the HTTP status when refused. */
  static open(server: TestServer, client: TestClient | null, headers: Record<string, string> = {}): Promise<TestSocket> {
    const cookie = client?.cookieHeader;
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}${WEBSOCKET_PATH}`, { headers: { ...headers, ...(cookie ? { cookie } : {}) } });
    const socket = new TestSocket(ws);
    return new Promise((resolve, reject) => {
      ws.once('open', () => resolve(socket));
      ws.once('unexpected-response', (_req, res) => reject(new RefusedError(res.statusCode ?? 0)));
      ws.once('error', reject);
    });
  }

  send(frame: ClientFrame): void {
    this.ws.send(JSON.stringify(frame));
  }

  /** Takes the first buffered frame of `type` matching `where`, waiting up to `timeoutMs` for it. */
  next<T extends ServerFrame['type']>(type: T, where: (frame: FrameOf<T>) => boolean = () => true, timeoutMs = 3000): Promise<FrameOf<T>> {
    return this.#take((f) => f.type === type && where(f as FrameOf<T>), timeoutMs, type) as Promise<FrameOf<T>>;
  }

  /** Subscribes to a room and returns the reply (subscribed or subscribe_denied). */
  subscribe(roomId: string, afterSeq = 0): Promise<FrameOf<'subscribed'> | FrameOf<'subscribe_denied'>> {
    this.send({ type: 'subscribe', roomId, afterSeq });
    return this.#take((f) => (f.type === 'subscribed' || f.type === 'subscribe_denied') && f.roomId === roomId, 3000, 'subscribe reply') as Promise<
      FrameOf<'subscribed'> | FrameOf<'subscribe_denied'>
    >;
  }

  async #take(match: (frame: ServerFrame) => boolean, timeoutMs: number, what: string): Promise<ServerFrame> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = this.frames.findIndex(match);
      if (index >= 0) return this.frames.splice(index, 1)[0] as ServerFrame;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`no ${what} frame within ${timeoutMs} ms; got ${JSON.stringify(this.frames)}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.#waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

export class RefusedError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`WebSocket handshake refused with HTTP ${status}`);
    this.status = status;
  }
}
