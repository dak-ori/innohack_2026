import type { IncomingMessage } from 'node:http';
import { TLSSocket } from 'node:tls';

export const SESSION_COOKIE = 'sid';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export function readCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return undefined; // a malformed cookie is treated as absent
    }
  }
  return undefined;
}

/**
 * HttpOnly and SameSite=Lax. Secure only when the request came over TLS (`npm run start:https`):
 * the LAN demo is plain HTTP, where a Secure cookie would never be sent back.
 */
export const sessionCookie = (req: IncomingMessage, sessionId: string): string =>
  `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secureFlag(req)}`;

export const clearedSessionCookie = (req: IncomingMessage): string =>
  `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag(req)}`;

const secureFlag = (req: IncomingMessage): string => (req.socket instanceof TLSSocket ? '; Secure' : '');
