import { sessionCookie } from '../http/cookies.ts';
import { demoRoute } from '../http/router.ts';
import { validationError } from '../http/errors.ts';
import { createSession, deleteSession, sessionResponse } from '../services/auth.ts';
import { advanceClock, clockState, resetDemo, setClock } from '../services/demo.ts';
import { listUsers } from '../services/users.ts';
import { demoLedger, resolveRefund } from '../services/wallet.ts';
import { activePreset, loadPreset } from '../services/presets.ts';
import { PRESETS } from '../../shared/presets.ts';

// Demo control panel (/demo). Every route here is refused with 403 when DEMO_MODE is off.
export const demoRoutes = [
  demoRoute('GET', '/api/demo/presets', ({ app }) => ({ presets: PRESETS, active: activePreset(app) })),
  demoRoute('POST', '/api/demo/presets', async ({ app, body, req, res, session: current }) => {
    const preset = await loadPreset(app, body);
    const session = createSession(app, preset.presenterId, null);
    if (current) deleteSession(app, current.id);
    res.setHeader('Set-Cookie', sessionCookie(req, session.id));
    return { preset, session: sessionResponse(app, session) };
  }),
  demoRoute('GET', '/api/demo/users', ({ app }) => ({ users: listUsers(app) })),
  demoRoute('POST', '/api/demo/switch-user', ({ app, body, req, res, session: current }) => {
    const userId = (body as { userId?: unknown } | undefined)?.userId;
    if (typeof userId !== 'string') throw validationError({ userId: '전환할 사용자를 선택해 주세요.' });
    const session = createSession(app, userId, null);
    if (current) deleteSession(app, current.id);
    res.setHeader('Set-Cookie', sessionCookie(req, session.id));
    return sessionResponse(app, session);
  }),
  demoRoute('POST', '/api/demo/reset', ({ app }) => {
    resetDemo(app);
    return clockState(app);
  }),
  demoRoute('GET', '/api/demo/clock', ({ app }) => clockState(app)),
  demoRoute('POST', '/api/demo/clock/advance', ({ app, body }) => advanceClock(app, body)),
  demoRoute('POST', '/api/demo/clock/set', ({ app, body }) => setClock(app, body)),
  demoRoute('GET', '/api/demo/ledger', ({ app }) => demoLedger(app)),
  // The mock refund processor (모의 환불): the presenter decides each pending refund's outcome.
  demoRoute('POST', '/api/demo/refunds/:id/resolve', ({ app, params, body }) => {
    const refundId = Number(params.id);
    if (!Number.isSafeInteger(refundId) || refundId < 1)
      throw validationError({ id: '환불 요청 id가 올바르지 않습니다.' });
    return { refund: resolveRefund(app, refundId, body), ...demoLedger(app) };
  }),
];
