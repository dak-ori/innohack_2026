---
id: t02-tokens
loop_id: match-demo-2
title: Token wallet - ledger integrity, mock top-up and refund
kind: feature
review_requirements: [R4, R7]
---
# Token wallet: ledger integrity, mock top-up and refund

## Context and goal

The product is a demo of a group-matching platform for the 부울경 region. Users pre-charge tokens; when a match forms, tokens are escrowed, and after the meeting they are returned, forfeited or paid as rewards. Money never moves in this demo: payment is mocked and labeled, but the token ledger is real and must never disagree with itself (owner requirement NFR-01).

This task builds the ledger and the wallet. Later tasks call its primitives for escrow and settlement, so the primitives and their invariants are the main deliverable.

## Requirements

- R1: Ledger model: tokens are integers. Every balance change is an append-only ledger entry of type `topup`, `refund`, `hold`, `release`, `forfeit`, `reward`, `unallocated` or `correction`, written together with the affected balances in one database transaction. Each user has an `available` and an `escrow` balance; one system account, "미배분", holds forfeited tokens that could not be split equally. No operation can make any balance negative, the system account included; such an attempt fails with a typed insufficient-balance error and changes nothing.
- R2: Idempotency: every balance-changing operation takes an idempotency key. Repeating a call with the same key and the same parameters returns the original result and writes nothing more (tested with the same top-up key sent five times, including concurrently: exactly one entry). The same key with different parameters is rejected with 409 and changes nothing.
- R3: Ledger primitives, exposed as service functions for later tasks and covered by tests: `hold` (available to escrow), `release` (escrow to available), group hold that is all-or-nothing across several users in one transaction (if any member lacks balance, no member is debited and the error names who), `forfeit` (a user's escrow into a meeting pool), `reward` (pool to a user's available), `unallocated` (pool remainder to the "미배분" account), and `correction` (compensating entries that undo named earlier entries, all in one transaction; if any affected balance cannot cover its part, the whole correction fails with the typed error naming the account and the missing amount, and nothing changes).
- R4: Mock top-up (FR-02): the wallet offers packages of 10, 30 and 50 tokens, shown with their price at 1 token = 1,000원, and a payment sheet with 간편결제 and 신용·체크카드 choices. The sheet states "모의 충전 — 실제 결제가 일어나지 않습니다". Confirming credits the tokens; cancelling changes nothing.
- R5: Mock refund: a user can request a refund of up to the refundable amount, defined as min(available, top-ups − refunds − forfeits). The request debits the tokens and shows its state as 요청됨 and then 완료; a failed refund returns the tokens and shows 실패, and is never shown as 완료. Reward tokens are not refundable, and the screen says so. The feature is labeled "모의 환불".
- R6: Wallet API and authorization: a user can read their own balances and history; another user's wallet returns 403; unauthenticated calls return 401 (tested).
- R7: Wallet screen (지갑): shows 사용 가능 and 예치 중 balances, updating without a manual reload after a change, and a history list (type in Korean: 충전, 환불, 예치, 반환, 몰수, 보상, 정정; amount; time; related meeting when there is one), newest first. It works at 360 px and on a PC.
- R8: Ledger verification: a `verifyLedger` function recomputes every balance from the entries and checks conservation (user available + user escrow + meeting pools + "미배분" = top-ups − refunds). The control panel shows the result ("장부 검증: 정상" or the first discrepancy) and the "미배분" balance with the note "배분 정책 미정". A randomized test applies a few hundred valid and invalid operations and asserts the ledger stays consistent after each.
- R9: Concurrency: 20 concurrent holds of 5 tokens against an available balance of 20 leave exactly 4 successful, available 0, escrow 20 and no negative balance (tested).
- R10: Scenario `token-ledger`: fixture user A tops up 20 with the same key twice, holds 6, attempts to hold 100, releases 6. It prints `FACT balance_after_topup=20`, `FACT topup_entries=1`, `FACT after_hold=14/6`, `FACT oversized_hold=insufficient_balance`, `FACT after_release=20/0`, `FACT ledger_consistent=true` and `SCENARIO token-ledger PASS`. `npm run scenario -- all` still passes.

## Scope and constraints

- Read `README.md` and `docs/architecture.md` first and follow their conventions (layout, test runner, clock, transaction helper, authorization helper, scenario registration, UI building blocks). Add the ledger conventions to `docs/architecture.md`.
- The payment step is a mock inside this app. Do not add a payment SDK or call any external service.
- Use the demo clock for entry timestamps.
- Where leftover forfeited tokens finally go is not decided by the owner. The "미배분" account only records them; do not add any rule that spends, redistributes or absorbs them.
- All shared constraints apply, in particular token integrity, mock labels and authorization.

## Out of scope

- Triggering holds from matching, and settlement rules (later tasks call the primitives).
- A real payment gateway, receipts, taxes, or currency other than the token display price.
- Any platform-funded balance: no account may go negative to cover a shortfall.

## Prerequisite inputs

- The accepted product of `t01-foundation`: server, database and transaction helper, demo clock, sessions and authorization, seeded users, responsive shell with a 지갑 placeholder, control panel, scenario runner and `docs/architecture.md`.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm run typecheck` and `npm run build` exit 0 (R4, R5, R7 compile).
- `npm test` exits 0 with tests for transactional entries and non-negative balances (R1), idempotency including the concurrent case and the 409 case (R2), every primitive including the all-or-nothing group hold and the refused correction (R3), refund limits and states (R5), wallet authorization (R6), the randomized consistency test (R8) and the concurrent holds (R9).
- `npm run scenario -- token-ledger` prints the six FACT lines above and `SCENARIO token-ledger PASS` (R2, R3, R8, R10).
- `npm run scenario -- all` prints `SCENARIOS ALL PASS` (R10).

Review:

- R4: the top-up sheet shows both payment choices and the exact mock notice; nothing suggests a real charge.
- R7: the wallet shows both balances and the Korean history, refreshes after a top-up without reload, and has no horizontal scroll or clipped control at 360 px.

## Deliverable and cleanup

Keep the ledger module, wallet API and screen, the control-panel ledger status, tests, the scenario and the updated architecture notes. Remove the 지갑 placeholder state and any unused scaffolding. Leave no database file or build output in the commit.
