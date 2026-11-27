import type { RefundResponse, TopUpResponse, WalletResponse } from '../../shared/api.ts';
import { ensureSelf, userRoute } from '../http/router.ts';
import { getWallet, mockTopUp, requestRefund } from '../services/wallet.ts';

// The wallet of the logged-in user only: another user's wallet is 403, no session is 401.
export const walletRoutes = [
  userRoute('GET', '/api/users/:id/wallet', (c): WalletResponse => {
    ensureSelf(c, c.params.id ?? '');
    return { wallet: getWallet(c.app, c.session.userId) };
  }),
  userRoute('POST', '/api/users/:id/wallet/topups', (c): TopUpResponse => {
    ensureSelf(c, c.params.id ?? '');
    const result = mockTopUp(c.app, c.session.userId, c.body);
    return { result, wallet: getWallet(c.app, c.session.userId) };
  }),
  userRoute('POST', '/api/users/:id/wallet/refunds', (c): RefundResponse => {
    ensureSelf(c, c.params.id ?? '');
    const refund = requestRefund(c.app, c.session.userId, c.body);
    return { refund, wallet: getWallet(c.app, c.session.userId) };
  }),
];
