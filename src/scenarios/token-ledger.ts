import { isDeepStrictEqual } from 'node:util';
import { getBalances, hold, InsufficientBalanceError, listUserEntries, release, topup, verifyLedger } from '../server/services/ledger.ts';
import { createUser } from '../server/services/users.ts';
import { check, type Scenario } from './harness.ts';

export const tokenLedger: Scenario = {
  id: 'token-ledger',
  title: '토큰 장부: 멱등 충전, 예치, 잔액 부족 거절, 반환, 장부 검증',
  run({ app, fact }) {
    const a = createUser(app, { nickname: '장부사용자A', birthYear: 1994, gender: 'female', region: 'busan', district: 'busan-suyeong' });
    const balances = () => {
      const b = getBalances(app, a.id);
      return `${b.available}/${b.escrow}`;
    };

    // 1. The same top-up key twice applies once and returns the original result.
    const topupInput = { userId: a.id, amount: 20, idempotencyKey: 'token-ledger:A:topup' };
    const first = topup(app, topupInput);
    const second = topup(app, topupInput);
    check(isDeepStrictEqual(first, second), 'the repeated top-up key returned a different result');
    const available = getBalances(app, a.id).available;
    fact('balance_after_topup', available);
    const topupEntries = listUserEntries(app, a.id).filter((e) => e.type === 'topup').length;
    fact('topup_entries', topupEntries);
    check(available === 20, `expected 20 available after the top-up, got ${available}`);
    check(topupEntries === 1, `expected exactly 1 top-up entry, got ${topupEntries}`);

    // 2. Hold 6.
    hold(app, { userId: a.id, amount: 6, idempotencyKey: 'token-ledger:A:hold' });
    fact('after_hold', balances());
    check(balances() === '14/6', `expected 14/6 after the hold, got ${balances()}`);

    // 3. An oversized hold is refused with the typed error and changes nothing.
    let oversized = 'accepted';
    try {
      hold(app, { userId: a.id, amount: 100, idempotencyKey: 'token-ledger:A:oversized-hold' });
    } catch (error) {
      if (!(error instanceof InsufficientBalanceError)) throw error;
      oversized = error.code;
    }
    fact('oversized_hold', oversized);
    check(oversized === 'insufficient_balance', `expected insufficient_balance, got ${oversized}`);
    check(balances() === '14/6', `the refused hold changed the balances to ${balances()}`);

    // 4. Release 6.
    release(app, { userId: a.id, amount: 6, idempotencyKey: 'token-ledger:A:release' });
    fact('after_release', balances());
    check(balances() === '20/0', `expected 20/0 after the release, got ${balances()}`);

    // 5. The ledger recomputes and conserves.
    const verification = verifyLedger(app);
    fact('ledger_consistent', verification.ok);
    check(verification.ok, `ledger inconsistent: ${verification.discrepancy}`);
  },
};
