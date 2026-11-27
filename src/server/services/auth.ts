// Mock social login (모의 로그인) and server-side sessions. No real OAuth provider is contacted.
import { randomBytes } from 'node:crypto';
import { isLoginProvider, type LoginProvider } from '../../shared/domain.ts';
import type { SessionResponse, UserProfile } from '../../shared/api.ts';
import type { AppContext } from '../context.ts';
import { forbidden, notFound, validationError } from '../http/errors.ts';
import { findUser, getUser, listUsers } from './users.ts';

export interface Session {
  id: string;
  userId: string;
  /** Mock provider used to log in; null for a control-panel user switch. */
  provider: LoginProvider | null;
}

/** Featured demo personas offered by the login screen's picker. */
export const listPersonas = (app: AppContext): UserProfile[] => listUsers(app, { featuredOnly: true });

export function createSession(app: AppContext, userId: string, provider: LoginProvider | null): Session {
  getUser(app, userId);
  const session: Session = { id: randomBytes(32).toString('base64url'), userId, provider };
  app.db
    .prepare('INSERT INTO sessions (id, user_id, provider, created_at) VALUES (?, ?, ?, ?)')
    .run(session.id, userId, provider, app.clock.now().toISOString());
  return session;
}

/** Mock social login: the chosen provider button plus a featured persona from the picker. */
export function mockLogin(app: AppContext, input: unknown): Session {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  if (!isLoginProvider(raw.provider)) throw validationError({ provider: '로그인 방식을 선택해 주세요.' });
  if (typeof raw.userId !== 'string') throw validationError({ userId: '로그인할 데모 사용자를 선택해 주세요.' });
  const user = findUser(app, raw.userId);
  if (!user) throw notFound('데모 사용자를 찾을 수 없습니다.');
  if (!user.featured) throw forbidden('로그인 화면에서는 데모 페르소나만 선택할 수 있습니다.');
  return createSession(app, user.id, raw.provider);
}

/** The session for an id, or null when absent or when its user no longer exists. */
export function findSession(app: AppContext, sessionId: string): Session | null {
  const row = app.db
    .prepare('SELECT s.id, s.user_id, s.provider FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?')
    .get(sessionId) as { id: string; user_id: string; provider: LoginProvider | null } | undefined;
  return row ? { id: row.id, userId: row.user_id, provider: row.provider } : null;
}

/** Ends a session; its open WebSockets are closed too. */
export function deleteSession(app: AppContext, sessionId: string): void {
  app.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  app.realtime.closeSession(sessionId);
}

export const sessionResponse = (app: AppContext, session: Session): SessionResponse => ({
  user: getUser(app, session.userId),
  provider: session.provider,
});
