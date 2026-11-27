// Test helpers: an isolated app on a free port and a cookie-keeping JSON client.
import type { AddressInfo } from 'node:net';
import { createIsolatedContext, type AppContext } from '../src/server/context.ts';
import { createAppServer } from '../src/server/http/server.ts';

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
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, options.host ?? '127.0.0.1', resolve);
  });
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

  /** Mock-login as a featured persona. */
  async login(userId = 'u01', provider = 'kakao'): Promise<void> {
    const response = await this.post('/api/auth/mock-login', { provider, userId });
    if (response.status !== 200) throw new Error(`login failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
}
