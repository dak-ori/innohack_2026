// One HTTP server for the API (/api/*), its WebSocket (/api/ws) and the client (everything else).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AppContext } from '../context.ts';
import { routes } from '../routes/index.ts';
import { createApiHandler } from './router.ts';
import { attachWebSocket } from './websocket.ts';

/** Connect-style middleware: sirv in production, Vite in development. */
export type ClientMiddleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

export function createAppServer(app: AppContext, client?: ClientMiddleware): Server {
  const api = createApiHandler(app, routes);
  const notFound = (res: ServerResponse) => {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  };
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (path === '/api' || path.startsWith('/api/')) {
      void api(req, res);
    } else if (client) {
      client(req, res, () => notFound(res));
    } else {
      notFound(res);
    }
  });
  attachWebSocket(server, app);
  return server;
}
