import { isDeepStrictEqual } from 'node:util';
import { getBalances, hold, InsufficientBalanceError, listUserEntries, release, topup, verifyLedger } from '../server/services/ledger.ts';
import { listUsers } from '../server/services/users.ts';
import { check, type Scenario } from './harness.ts';

export const tokenLedger: Scenario = {
  id: 'token-ledger',
  title: '데모 토큰 장부: 멱등 지급, 예치, 잔액 부족 거절, 반환, 장부 검증',
  run({ app, fact }) {
    const user = listUsers(app)[0];
    check(user !== undefined, 'the seed has no users');
    // Every result is the change (사용 가능/예치 중) from the user's balances at the start, whatever the seed granted.
    const start = getBalances(app, user.id);
    const change = () => {
      const now = getBalances(app, user.id);
      return `${now.available - start.available}/${now.escrow - start.escrow}`;
    };
    const grants = () => listUserEntries(app, user.id).filter((e) => e.type === 'topup').length;
    const grantsAtStart = grants();

    // 1. The same grant key twice applies once and returns the original result.
    const grantInput = { userId: user.id, amount: 20, idempotencyKey: 'token-ledger:grant' };
    const first = topup(app, grantInput);
    const second = topup(app, grantInput);
    check(isDeepStrictEqual(first, second), 'the repeated grant key returned a different result');
    fact('after_grant', change());
    fact('grant_entries', grants() - grantsAtStart);
    check(change() === '20/0', `expected 20/0 after the grant, got ${change()}`);
    check(grants() - grantsAtStart === 1, `expected exactly 1 grant entry, got ${grants() - grantsAtStart}`);

    // 2. Hold 10.
    hold(app, { userId: user.id, amount: 10, idempotencyKey: 'token-ledger:hold' });
    fact('after_hold', change());
    check(change() === '10/10', `expected 10/10 after the hold, got ${change()}`);

    // 3. A hold of one token more than is available is refused with the typed error and changes nothing.
    let oversized = 'accepted';
    try {
      hold(app, { userId: user.id, amount: getBalances(app, user.id).available + 1, idempotencyKey: 'token-ledger:oversized-hold' });
    } catch (error) {
      if (!(error instanceof InsufficientBalanceError)) throw error;
      oversized = error.code;
    }
    fact('oversized_hold', oversized);
    check(oversized === 'insufficient_balance', `expected insufficient_balance, got ${oversized}`);
    check(change() === '10/10', `the refused hold changed the balances by ${change()}`);

    // 4. Release 10.
    release(app, { userId: user.id, amount: 10, idempotencyKey: 'token-ledger:release' });
    fact('after_release', change());
    check(change() === '20/0', `expected 20/0 after the release, got ${change()}`);

    // 5. The ledger recomputes and conserves.
    const verification = verifyLedger(app);
    fact('ledger_consistent', verification.ok);
    check(verification.ok, `ledger inconsistent: ${verification.discrepancy}`);
  },
};
