// The DEMO_MODE guard, shared by the router (demo and operator routes) and by the services that
// exist only for the demo (new demo accounts, 운영자 mode, 관리자 재지급).
import type { AppContext } from '../context.ts';
import { HttpError } from './errors.ts';

export const demoModeOff = () => new HttpError(403, 'demo_mode_off', '데모 모드가 꺼져 있어 사용할 수 없습니다.');

export function requireDemoMode(app: AppContext): void {
  if (!app.demoMode) throw demoModeOff();
}
