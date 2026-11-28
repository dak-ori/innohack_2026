// Minimal JSON API router. Every route declares its access level; the router enforces it
// before the handler runs, so no handler can forget authentication or the demo-mode guard.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ApiErrorBody } from '../../shared/api.ts';
import type { AppContext } from '../context.ts';
import { findSession, type Session } from '../services/auth.ts';
import { readCookie, SESSION_COOKIE } from './cookies.ts';
import { demoModeOff } from './demo-mode.ts';
import { forbidden, HttpError, unauthenticated } from './errors.ts';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface RequestContext {
  app: AppContext;
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  /** Parsed JSON body (undefined when the request has none). Validate before use. */
  body: unknown;
  session: Session | null;
}

export interface UserContext extends RequestContext {
  session: Session;
}

type Handler<C> = (c: C) => unknown;

export interface Route {
  method: Method;
  pattern: RegExp;
  keys: string[];
  access: 'public' | 'user' | 'demo' | 'operator';
  handler: Handler<RequestContext>;
}

function compile(method: Method, path: string, access: Route['access'], handler: Handler<RequestContext>): Route {
  const keys: string[] = [];
  const source = path.replace(/:([a-zA-Z]+)/g, (_, key: string) => {
    keys.push(key);
    return '([^/]+)';
  });
  return { method, pattern: new RegExp(`^${source}$`), keys, access, handler };
}

/** Open to anyone (health, login). */
export const publicRoute = (method: Method, path: string, handler: Handler<RequestContext>): Route =>
  compile(method, path, 'public', handler);

/** Requires a session (401 otherwise). Check ownership inside with `ensureSelf`. */
export const userRoute = (method: Method, path: string, handler: Handler<UserContext>): Route =>
  compile(method, path, 'user', handler as Handler<RequestContext>);

/** Control-panel endpoint: 403 when DEMO_MODE is off. */
export const demoRoute = (method: Method, path: string, handler: Handler<RequestContext>): Route =>
  compile(method, path, 'demo', handler);

/**
 * 운영자 endpoint: 403 `demo_mode_off` when DEMO_MODE is off, 401 without a session and 403
 * `operator_only` unless that session was switched to 운영자 mode. The session's user is the 처리자.
 */
export const operatorRoute = (method: Method, path: string, handler: Handler<UserContext>): Route =>
  compile(method, path, 'operator', handler as Handler<RequestContext>);

/** A user may only act on their own resources. */
export function ensureSelf(c: UserContext, userId: string): void {
  if (c.session.userId !== userId) throw forbidden('본인의 정보만 조회하거나 수정할 수 있습니다.');
}

const MAX_BODY_BYTES = 64 * 1024;

/**
 * Every non-GET request must declare `Content-Type: application/json`, even without a body.
 * A cross-site page cannot send that header without a CORS preflight, which this server never
 * approves — so forms, no-cors fetches and empty cross-site POSTs (e.g. to /api/demo/reset) are refused.
 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'unsupported_media_type', 'JSON 형식(Content-Type: application/json)으로 요청해 주세요.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'payload_too_large', '요청 본문이 너무 큽니다.');
    chunks.push(buffer);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', '요청 본문이 올바른 JSON이 아닙니다.');
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function sendError(res: ServerResponse, error: HttpError): void {
  const body: ApiErrorBody = { error: { code: error.code, message: error.message } };
  if (error.fields) body.error.fields = error.fields;
  sendJson(res, error.status, body);
}

export function createApiHandler(app: AppContext, routes: readonly Route[]) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const candidates = routes
        .map((route) => ({ route, match: route.pattern.exec(url.pathname) }))
        .filter((c) => c.match !== null);
      if (candidates.length === 0) throw new HttpError(404, 'not_found', '존재하지 않는 API입니다.');
      const found = candidates.find((c) => c.route.method === req.method);
      if (!found || !found.match) throw new HttpError(405, 'method_not_allowed', '허용되지 않는 요청 방식입니다.');
      const { route, match } = found;

      if ((route.access === 'demo' || route.access === 'operator') && !app.demoMode) throw demoModeOff();
      const sessionId = readCookie(req, SESSION_COOKIE);
      const session = sessionId ? findSession(app, sessionId) : null;
      if ((route.access === 'user' || route.access === 'operator') && !session) throw unauthenticated();
      if (route.access === 'operator' && !session?.operator) {
        throw new HttpError(403, 'operator_only', '운영자 세션에서만 사용할 수 있습니다.');
      }

      const params: Record<string, string> = {};
      route.keys.forEach((key, i) => {
        try {
          params[key] = decodeURIComponent(match[i + 1] ?? '');
        } catch {
          throw new HttpError(400, 'invalid_path', '요청 경로가 올바르지 않습니다.');
        }
      });
      const body = req.method === 'GET' ? undefined : await readJsonBody(req);
      const result = await route.handler({ app, req, res, params, query: url.searchParams, body, session });
      sendJson(res, 200, result);
    } catch (error) {
      if (error instanceof HttpError) {
        sendError(res, error);
      } else {
        console.error('API error', req.method, req.url, error);
        sendError(res, new HttpError(500, 'internal', '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'));
      }
    }
  };
}
