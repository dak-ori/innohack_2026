import type { IncomingMessage } from 'node:http';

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

/** HttpOnly and SameSite=Lax. Not Secure: the demo is served over plain HTTP on the LAN. */
export const sessionCookie = (sessionId: string): string =>
  `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}`;

export const clearedSessionCookie = (): string => `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
