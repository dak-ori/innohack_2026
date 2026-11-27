import type { HealthResponse } from '../../shared/api.ts';
import { publicRoute } from '../http/router.ts';

export const healthRoutes = [
  publicRoute('GET', '/api/health', ({ app }): HealthResponse => ({
    ok: true,
    demoMode: app.demoMode,
    now: app.clock.now().toISOString(),
  })),
];
