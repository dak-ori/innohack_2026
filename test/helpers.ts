// Test helpers: an isolated app on a free port and a cookie-keeping JSON client.
import type { AddressInfo } from 'node:net';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { transaction } from '../src/server/db.ts';
import { createAppServer, listen } from '../src/server/http/server.ts';
import { createUser } from '../src/server/services/users.ts';

/** An account that holds no tokens: created like an account from before the pivot, without the 가입 지급. */
export const tokenlessUser = (app: AppContext, nickname: string): string =>
  createUser(app, { nickname, birthYear: 1990, gender: 'female', region: 'busan', district: 'busan-nam' }).id;

/**
 * A mock refund exactly as the pre-pivot wallet recorded it at request time: the tokens left the
 * user's available balance (ledger entry `refund`) and the request waits for an outcome. No
 * service can create one any more, so tests of such records write the rows directly.
 * Returns the refund id.
 */
export function insertLegacyRefund(app: AppContext, userId: string, amount: number): number {
  return transaction(app.db, () => {
    const now = app.clock.now().toISOString();
    const account = `user:${userId}:available`;
    const debit = app.db.prepare('UPDATE ledger_accounts SET balance = balance - ? WHERE id = ?').run(amount, account);
    if (debit.changes !== 1) throw new Error(`no available account for ${userId}`);
    const entry = app.db
      .prepare(
        `INSERT INTO ledger_entries (type, amount, from_account, to_account, user_id, operation_key, created_at)
         VALUES ('refund', ?, ?, NULL, ?, 'legacy-refund-request', ?) RETURNING id`,
      )
      .get(amount, account, userId, now) as { id: number };
    const refund = app.db
      .prepare("INSERT INTO refunds (user_id, amount, status, entry_id, requested_at) VALUES (?, ?, 'requested', ?, ?) RETURNING id")
      .get(userId, amount, entry.id, now) as { id: number };
    return refund.id;
  });
}

export interface TestServer {
  app: AppContext;
  port: number;
  /** A fresh client with its own cookie jar (one per simulated browser). */
  client(): TestClient;
  close(): Promise<void>;
}

export async function startTestServer(options: { demoMode?: boolean; host?: string } = {}): Promise<TestServer> {
  const app = createIsolatedContext({ demoMode: options.demoMode ?? true });
  const server = createAppServer(app);
  await listen(server, 0, options.host ?? '127.0.0.1');
  const { port } = server.address() as AddressInfo;
  return {
    app,
    port,
    client: () => new TestClient(`http://127.0.0.1:${port}`),
    close: async () => {
      app.realtime.closeAll();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await app.jobs.idle();
      app.db.close();
    },
  };
}

export interface TestResponse<T = unknown> {
  status: number;
  body: T;
  headers: Headers;
}

export class TestClient {
  readonly base: string;
  private cookie: string | undefined;

  constructor(base: string) {
    this.base = base;
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<TestResponse<T>> {
    const headers: Record<string, string> = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (method !== 'GET') headers['content-type'] = 'application/json';
    const response = await fetch(this.base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0] ?? '';
      this.cookie = pair.endsWith('=') ? undefined : pair;
    }
    return { status: response.status, body: (await response.json()) as T, headers: response.headers };
  }

  /** The session cookie as a request header value (for the WebSocket handshake). */
  get cookieHeader(): string | undefined {
    return this.cookie;
  }

  get = <T = unknown>(path: string) => this.request<T>('GET', path);
  post = <T = unknown>(path: string, body?: unknown) => this.request<T>('POST', path, body);
  put = <T = unknown>(path: string, body?: unknown) => this.request<T>('PUT', path, body);

  /** Logs in as any user through the demo control panel's user switch (demo mode on). */
  async switchUser(userId: string): Promise<void> {
    const response = await this.post('/api/demo/switch-user', { userId });
    if (response.status !== 200) throw new Error(`switch failed: ${response.status} ${JSON.stringify(response.body)}`);
  }

  /** Logs in as a featured demo account (데모 계정 선택). */
  async login(userId = 'u01'): Promise<void> {
    const response = await this.post('/api/auth/demo-login', { userId });
    if (response.status !== 200) throw new Error(`login failed: ${response.status} ${JSON.stringify(response.body)}`);
  }

  /** Switches 운영자 mode of the current session on or off (demo mode on, logged in). */
  async operatorMode(enabled = true): Promise<void> {
    const response = await this.post('/api/demo/operator-session', { enabled });
    if (response.status !== 200) throw new Error(`operator switch failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
}
