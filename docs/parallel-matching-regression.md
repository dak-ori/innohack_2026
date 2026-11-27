# Parallel matching regression suite

`test/parallel-matching-regression.test.ts` adds HTTP regression coverage for matching and wallet
interleavings that the existing suites do not exercise. It adds tests only: no product source,
existing test, manifest, lockfile, configuration or contract changed.

## Baseline provenance

- Accepted t03 product: original repository commit `d90e467613246699b01381a86d2f46e3b906c1c5`.
- Snapshot in this independent repository: `6ed98bc8250c0a5649065b16fc7ade99eee94f22`, a
  byte-preserving copy of that product that leaves out the original `docs/specs` queues.
- Loop inputs: `45723ab32df5255f1cfaf6b613270e39128953ec` (contract and queue for
  `parallel-regression-20261127.t01-regression` only).
- The product commit adds exactly two new files: this document and the test file.

## How the suite runs

Each case starts its own `startTestServer()` (from `test/helpers.ts`). That gives it a seeded
in-memory SQLite database, the frozen demo clock, port 0 on `127.0.0.1` and real mock-login
sessions through `TestClient`. Requests go through the real router, the services, the in-process
`JobQueue` and the ledger. Nothing is mocked. No `.env`, development database, internet access,
new dependency or fixed port is used.

To make timing deterministic, the tests use `app.jobs.hold()` and `app.jobs.idle()` instead of
sleeps. Each test has a 30 s `node:test` timeout. A local `withServer` wrapper releases every hold
in `finally` and then calls `server.close()`, which closes connections, waits for jobs and closes
the database. This happens even when an assertion fails.

## Test cases and what each adds to existing coverage

| Case | Requirement | Existing coverage | What this case adds |
|---|---|---|---|
| 8 concurrent identical `futsal` registrations | R2 | `matching.test.ts` sends one service-level duplicate (409), with no HTTP and no concurrency. | 8 identical HTTP registrations for u01 via `Promise.all` while matching is held. Exactly one 200 and seven `409 duplicate_request`, counted without depending on order. One active row and no stored rejected row. The ledger tables (`ledger_accounts`, `ledger_entries`, `idempotency_keys`) are byte-identical before the run. After release: a confirmed meeting with one membership and exactly one 6-token hold tied to that meeting. Balances are 4/6, the three seeded members are at 14/6 with one hold each, and `verifyLedger` is ok. Two more full matching runs through the real queue leave `snapshotData` unchanged. |
| 8 concurrent identical `online-study` registrations | R2 | Same as above. | The same regression for the online category. Online requests have no departure, travel or cost terms. |
| Withdrawal before the queued run | R3 | `matching.test.ts` withdraws a request only after `jobs.idle()`, when no run is pending. | Hold, register a matchable futsal request (the seed pool completes a group), withdraw it over HTTP while the run is still queued, then release. The withdrawn request has no membership, no futsal meeting forms, the three seeded members keep waiting and the ledger tables do not change. A re-registration gets a new request id and matches exactly once with one hold. The original stays `withdrawn` with no membership, and repeated runs change nothing. |
| 8-way top-up replay burst, then matching | R4 | `wallet.test.ts` sends a 5-way burst and a conflicting replay, with no follow-on matching. | 8 concurrent HTTP top-ups with one key all return 200 and the identical stored result. There is one `topup` entry and one `idempotency_keys` row. A conflicting amount gets `409 idempotency_conflict` and leaves `snapshotData` unchanged. A futsal registration then matches with exactly one hold. Per-user net is top-up 10 and hold 6, and available + escrow = top-ups − refunds. A replay after matching returns the original result without a second credit (4/6). A late conflict also changes nothing. |
| Mutation authorization matrix | R5 | `matching.test.ts` checks list 401/403 and a single withdraw 403 on both URL shapes. It never checks register, resume or apply-suggestion denials, state, queued jobs or malformed ids. | Fixtures: a waiting 보드게임 request with suggestions (`not_enough_people`), a `needs_charge` request (from two groups formed while u01 can afford only one escrow) and a top-up so that the owner's resume would pass the balance check. Register gets anonymous 401 and 403 on another user's URL. Withdraw, resume and apply-suggestion each get anonymous 401, 403 on the owner's URL, and 403 for the owner's request id under the attacker's own URL. Ids `0`, `-1`, `1.5` and `9007199254740993` on the owner's URL get `400 validation` with a `requestId` field. Each of the 23 denials is checked against a full `snapshotData` (requests, consent snapshots, memberships, meetings and every ledger table) taken just before it. With the queue held, `jobs.size` stays 0, so no denial queued a matching job. Afterwards the owner sends the same inputs and all succeed (apply-suggestion, withdraw, resume, register). That proves no refusal came from a validation failure, and the resumed and registered requests then match with a consistent ledger. |

### Mutation probes (temporary, reverted, not committed)

To show the assertions can fail, single-line source mutations were applied one at a time and
reverted with `git checkout -- src`. After every probe the source was clean.

| Mutation | Result |
|---|---|
| Duplicate-request check disabled in `registerRequest` | Both R2 cases fail |
| Waiting pool also loads `withdrawn` requests | R3 case fails |
| Idempotency conflict check removed from `runOperation` | R4 case fails |
| Owner check removed from `ownRequest` | R5 case fails |
| Request-id validation accepts unsafe integers | R5 case fails |
| `ensureSelf` removed from the resume route only | All pass. The service-level `ownRequest` check still returns the same 403, so the route check is defense in depth and the HTTP contract cannot tell the two apart. |

## Commands and actual results

These ran on Windows 10 with Node v24.14.0 and the npm cache under the packet scratch directory,
on the final test source:

| Command | Predicted | Actual |
|---|---|---|
| `npm ci --no-audit --no-fund` | exit 0 | exit 0, added 34 packages |
| `npm run typecheck` | exit 0 | exit 0 |
| `node --test test/parallel-matching-regression.test.ts` | 5/5 pass | 5 tests, 5 pass, 0 fail |
| `npm test` | all pass (95 existing + 5 new) | 100 tests, 100 pass, 0 fail |
| `npm run build` | exit 0 | exit 0 (`dist/client`, ignored by Git) |
| `npm run scenario -- all` | all pass | `SCENARIOS ALL PASS (5/5)` |
| `git check-ignore -q .env` | exit 0 | exit 0 |
| `git ls-files --error-unmatch .env` | exit 1 | exit 1 |

To check that no existing tracked file changed, run this against the product commit (see below):

```bash
git diff --name-status 45723ab32df5255f1cfaf6b613270e39128953ec "$PRODUCT_COMMIT"
# A  docs/parallel-matching-regression.md
# A  test/parallel-matching-regression.test.ts
```

## Semantic limits

- There is one Node process and one HTTP server. `Promise.all` interleaves HTTP requests on its
  event loop. Synchronous `node:sqlite` handlers serialize, so this proves HTTP-level interleaving
  and idempotency, not multi-process server concurrency. Real multi-connection ledger contention
  stays covered by `test/concurrency.test.ts`.
- Seeded personas (u01, u02) and the seeded waiting pool are fixtures. No real user is
  enumerated and no external service is contacted.
- The suite says nothing about browser UI, devices or phones, GPS, camera, weather, HTTPS, chat,
  attendance, settlement, AI or ratings. It does not claim acceptance of t04–t10 or of any later
  integration.
- Response ordering inside a burst is never asserted, only counts and final state.

## Integrating into the main drain

Integrate only the product commit, never the snapshot or loop-input commits of this repository.
`PRODUCT_COMMIT` is the commit ID supplied at handoff. In the main drain's chosen worktree:

```bash
git fetch <path-to-this-independent-repository> devlyn/parallel-regression-20261127/t01-regression
git cherry-pick "$PRODUCT_COMMIT"
npm run typecheck && node --test test/parallel-matching-regression.test.ts && npm test
```

The commit only adds two new paths, so it applies without conflicts unless a later task has created
files with the same names. If later tasks change matching or wallet behavior on purpose, update the
affected expectation in a reviewed change. Do not weaken it to make the suite pass.
