// Demo-account login and server-side sessions. There is no password, e-mail or social login: a
// visitor picks one of the featured demo accounts, or — while DEMO_MODE is on — signs up a new one.
import { randomBytes } from 'node:crypto';
import type { LegacyLoginProvider } from '../../shared/domain.ts';
import type { PublicProfile, SessionResponse } from '../../shared/api.ts';
import type { AppContext } from '../context.ts';
import { requireDemoMode } from '../http/demo-mode.ts';
import { forbidden, notFound, unauthenticated, validationError } from '../http/errors.ts';
import { findUser, getUser, listUsers, registerUser } from './users.ts';

export interface Session {
  id: string;
  userId: string;
  /** Mock social provider of a session created before the pivot; null for every session since. */
  provider: LegacyLoginProvider | null;
  /** 운영자 mode: switched on explicitly from the demo control panel, for this session only. */
  operator: boolean;
}

/** Featured demo accounts offered by the login screen's picker, as anyone may see them. */
export const listPersonas = (app: AppContext): PublicProfile[] => listUsers(app, { featuredOnly: true });

/**
 * Opens a session for `userId`, never in 운영자 mode. `provider` exists only so fixtures can build
 * a session as the pre-pivot mock login stored it; every new session leaves it null.
 */
export function createSession(app: AppContext, userId: string, provider: LegacyLoginProvider | null = null): Session {
  getUser(app, userId);
  const session: Session = { id: randomBytes(32).toString('base64url'), userId, provider, operator: false };
  app.db
    .prepare('INSERT INTO sessions (id, user_id, provider, created_at) VALUES (?, ?, ?, ?)')
    .run(session.id, userId, provider, app.clock.now().toISOString());
  return session;
}

/** 데모 계정 선택: logs in as one of the featured demo accounts. Grants nothing, however often it is repeated. */
export function demoLogin(app: AppContext, input: unknown): Session {
  const userId = (input as { userId?: unknown } | null | undefined)?.userId;
  if (typeof userId !== 'string') throw validationError({ userId: '로그인할 데모 계정을 선택해 주세요.' });
  const user = findUser(app, userId);
  if (!user) throw notFound('데모 계정을 찾을 수 없습니다.');
  if (!user.featured) throw forbidden('로그인 화면에서는 데모 계정만 선택할 수 있습니다.');
  return createSession(app, user.id);
}

/**
 * 신규 가입 (DEMO_MODE only): creates the account from the profile fields, grants the sign-up
 * tokens once and logs the new user in. The account has no credential; it is reached again
 * through the control panel's 사용자 전환.
 */
export function demoSignup(app: AppContext, input: unknown): Session {
  requireDemoMode(app);
  return createSession(app, registerUser(app, input).id);
}

/** The session for an id, or null when absent or when its user no longer exists. */
export function findSession(app: AppContext, sessionId: string): Session | null {
  const row = app.db
    .prepare('SELECT s.id, s.user_id, s.provider, s.operator FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?')
    .get(sessionId) as { id: string; user_id: string; provider: LegacyLoginProvider | null; operator: number } | undefined;
  return row ? { id: row.id, userId: row.user_id, provider: row.provider, operator: row.operator === 1 } : null;
}

/**
 * Switches 운영자 mode of one session on or off. Refused while DEMO_MODE is off. There is no
 * operator credential in this demo: any logged-in presenter may switch it on from the control panel.
 */
export function setOperatorMode(app: AppContext, sessionId: string, enabled: unknown): Session {
  requireDemoMode(app);
  if (typeof enabled !== 'boolean') throw validationError({ enabled: '운영자 모드를 켤지 끌지 선택해 주세요.' });
  if (!findSession(app, sessionId)) throw unauthenticated();
  app.db.prepare('UPDATE sessions SET operator = ? WHERE id = ?').run(enabled ? 1 : 0, sessionId);
  return findSession(app, sessionId) as Session;
}

/** Ends a session; its open WebSockets are closed too. */
export function deleteSession(app: AppContext, sessionId: string): void {
  app.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  app.realtime.closeSession(sessionId);
}

export const sessionResponse = (app: AppContext, session: Session): SessionResponse => ({
  user: getUser(app, session.userId),
  operator: session.operator,
});
