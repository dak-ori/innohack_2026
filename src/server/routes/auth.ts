import type { PersonasResponse, SessionResponse } from '../../shared/api.ts';
import { clearedSessionCookie, sessionCookie } from '../http/cookies.ts';
import { publicRoute, userRoute } from '../http/router.ts';
import { deleteSession, demoLogin, demoSignup, listPersonas, sessionResponse } from '../services/auth.ts';

export const authRoutes = [
  publicRoute('GET', '/api/auth/personas', ({ app }): PersonasResponse => ({ personas: listPersonas(app) })),
  // 데모 계정 선택: the only login.
  publicRoute('POST', '/api/auth/demo-login', ({ app, body, req, res }): SessionResponse => {
    const session = demoLogin(app, body);
    res.setHeader('Set-Cookie', sessionCookie(req, session.id));
    return sessionResponse(app, session);
  }),
  // 신규 가입: needs no session; the service refuses it with 403 `demo_mode_off` when DEMO_MODE is off.
  publicRoute('POST', '/api/auth/demo-signup', ({ app, body, session: current, req, res }): SessionResponse => {
    const session = demoSignup(app, body);
    if (current) deleteSession(app, current.id);
    res.setHeader('Set-Cookie', sessionCookie(req, session.id));
    return sessionResponse(app, session);
  }),
  publicRoute('POST', '/api/auth/logout', ({ app, session, req, res }) => {
    if (session) deleteSession(app, session.id);
    res.setHeader('Set-Cookie', clearedSessionCookie(req));
    return { ok: true };
  }),
  userRoute('GET', '/api/me', ({ app, session }): SessionResponse => sessionResponse(app, session)),
];
