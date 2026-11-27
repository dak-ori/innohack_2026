import { clearedSessionCookie, sessionCookie } from '../http/cookies.ts';
import { publicRoute, userRoute } from '../http/router.ts';
import { deleteSession, listPersonas, mockLogin, sessionResponse } from '../services/auth.ts';

export const authRoutes = [
  publicRoute('GET', '/api/auth/personas', ({ app }) => ({ personas: listPersonas(app) })),
  publicRoute('POST', '/api/auth/mock-login', ({ app, body, req, res }) => {
    const session = mockLogin(app, body);
    res.setHeader('Set-Cookie', sessionCookie(req, session.id));
    return sessionResponse(app, session);
  }),
  publicRoute('POST', '/api/auth/logout', ({ app, session, req, res }) => {
    if (session) deleteSession(app, session.id);
    res.setHeader('Set-Cookie', clearedSessionCookie(req));
    return { ok: true };
  }),
  userRoute('GET', '/api/me', ({ app, session }) => sessionResponse(app, session)),
];
