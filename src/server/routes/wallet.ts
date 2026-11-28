import type { WalletResponse } from '../../shared/api.ts';
import { ensureSelf, userRoute } from '../http/router.ts';
import { getWallet } from '../services/wallet.ts';

// The wallet of the logged-in user only: another user's wallet is 403, no session is 401.
// It is read-only: demo tokens arrive by 가입 지급 or an operator's 관리자 재지급, never by a charge.
export const walletRoutes = [
  userRoute('GET', '/api/users/:id/wallet', (c): WalletResponse => {
    ensureSelf(c, c.params.id ?? '');
    return { wallet: getWallet(c.app, c.session.userId) };
  }),
];
