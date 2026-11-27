// Every API route. Add a new feature's route list here.
import type { Route } from '../http/router.ts';
import { authRoutes } from './auth.ts';
import { demoRoutes } from './demo.ts';
import { healthRoutes } from './health.ts';
import { matchRoutes } from './match.ts';
import { profileRoutes } from './profile.ts';
import { walletRoutes } from './wallet.ts';

export const routes: readonly Route[] = [...healthRoutes, ...authRoutes, ...profileRoutes, ...walletRoutes, ...matchRoutes, ...demoRoutes];
