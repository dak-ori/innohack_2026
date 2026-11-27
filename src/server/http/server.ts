// One server for the API (/api/*) and the client (everything else), over HTTP or HTTPS.
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import sirv from 'sirv';
import type { AppContext } from '../context.ts';
import { routes } from '../routes/index.ts';
import { createApiHandler } from './router.ts';
import { attachWebSocket } from './websocket.ts';

/** Connect-style middleware: sirv in production, Vite in development. */
export type ClientMiddleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

/** Both emit `request` and `upgrade` with the same arguments, so a WebSocket server can attach to either. */
export type AppServer = HttpServer | HttpsServer;

/** PEM key and certificate; when given, the server speaks only TLS. */
export interface TlsMaterial {
  key: string;
  cert: string;
}

/** The built client in `distDir`, with unknown paths answered by index.html (client-side routes). */
export const staticClient = (distDir: string): ClientMiddleware => sirv(distDir, { single: true, etag: true });

export function createAppServer(app: AppContext, client?: ClientMiddleware, tls?: TlsMaterial): AppServer {
  const api = createApiHandler(app, routes);
  const notFound = (res: ServerResponse) => {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (path === '/api' || path.startsWith('/api/')) {
      void api(req, res);
    } else if (client) {
      client(req, res, () => notFound(res));
    } else {
      notFound(res);
    }
  };
  const server = tls ? createHttpsServer({ key: tls.key, cert: tls.cert }, handler) : createServer(handler);
  attachWebSocket(server, app);
  return server;
}

/** Resolves once the server listens; rejects with the bind error (for example EADDRINUSE). */
export function listen(server: AppServer, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}
