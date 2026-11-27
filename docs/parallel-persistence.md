# Parallel persistence regression suite

`test/parallel-persistence.test.ts` adds regression coverage for durable SQLite state. It checks
that committed product state, idempotency keys and refund outcomes survive a graceful close and
reopen of the same database file. It also checks that a demo reset which fails part-way rolls back
completely. The suite only adds tests: no product source, existing test, manifest, lockfile,
configuration or contract changed.

## Baseline provenance

- Accepted independent baseline: `72131f11a8e2b06c5d6e056094ce3951be853b34`. It contains the
  original t03 product (original repository commit `d90e467613246699b01381a86d2f46e3b906c1c5`, as
  snapshot `6ed98bc8250c0a5649065b16fc7ade99eee94f22`) and the previous matching regression product
  `448ea832348e97efd970046d272cd52e1c9ee9d3`.
- Loop inputs: `9d3e900b870d2d0be25260a3242f20dc634d49f3`. This holds the contract for
  `parallel-resilience-20261127.t01-persistence` only.
- The product commit adds exactly two new files: this document and the test file.

## How the suite runs

Each case creates its own directory under the OS temp directory (`mkdtemp`, prefix
`parallel-persistence-`). It opens `createAppContext({ dbPath: <dir>/app.db, realNow: () =>
FIXED_DEMO_EPOCH, demoMode: true })`, which is the same constructor `main.ts` uses. `main.ts`,
`.env`, `data/app.db`, HTTP, the network and new dependencies are all unused. State is created only
through the real exposed services. Test SQL only reads state, except for the R4 case, which creates
and drops one TEMP trigger.

Timing is deterministic: `await app.jobs.idle()` drains the matching job, with no sleeps. Each test
has a 30 s `node:test` timeout. A local `withDbFile` wrapper runs in `finally` even when an assertion
fails. It drains the job queue of every context that is still open, closes its handle, and then
removes only the temp directory that this case created (after checking its parent and prefix). The
R4 reference context is also closed in `finally`.

### Graceful reopen versus crash recovery

A "reopen" in this suite is a **graceful** shutdown and restart. It waits for the job queue, calls
`db.close()`, and then builds a brand-new context with `createAppContext` on the same file. The test
asserts that the new context, its database handle, its clock and its job queue are different
objects from the old ones. It also asserts that `db.location()` is the same file, the old handle is
closed, and the new queue is empty.

The suite does **not** cover process-crash or power-loss recovery: a killed process, WAL replay
after an unclean exit, torn writes or fsync behavior. Queued in-memory jobs are not durable either.
`JobQueue` lives in the process, so a matching run that is queued but has not run when the process
stops is lost. Every case drains the queue before closing. This document does not claim that pending
jobs, or data in tables that future migrations add, survive a restart.

## Test cases and what each adds to existing coverage

All three cases build the same nontrivial committed state through real services (`buildState`):

1. Advance the clock by 120 min (`advanceClock`).
2. Change u01's profile (`updateProfile`: nickname and birth year).
3. Create two sessions: u01 through `mockLogin` (kakao) and u02 through `createSession`.
4. Run a 30-token `mockTopUp`.
5. Register a futsal request (`registerRequest`). The queued matching run forms confirmed meeting
   `m1` with the three seeded futsal users and holds a 6-token escrow from each of the four members.
6. Request a 5-token refund (`requestRefund`), which stays `requested`.

u01 then holds available 19 and escrow 6. The jobs are idle and `verifyLedger` is ok.

`captureState` takes `snapshotData` (every table except `PRESERVED_ON_RESET`, in creation order),
asserts that the only omitted table is `sessions`, and adds `SELECT * FROM sessions ORDER BY rowid`
explicitly. Every settled checkpoint also checks `PRAGMA foreign_key_check` (empty),
`PRAGMA quick_check` (`ok`) and `verifyLedger` (ok).

| Case | Requirements | Existing coverage | What this case adds |
|---|---|---|---|
| Graceful close and reopen preserves every committed row | R1, R2 | `clock.test.ts` reopens a file database, but only to check the clock offset. `concurrency.test.ts` uses a file database for multi-connection contention and never reopens it. Every other test, including the previous parallel matching suite, uses in-memory databases that are discarded on close. | The full state is captured before close. After reopen it is identical, sessions included, and `PRAGMA user_version` is unchanged. The test then asserts the stored rows directly: clock offset 120 min and demo time `FIXED_DEMO_EPOCH + 120 min`; the modified profile; both sessions through `findSession`; balances 19/6 for u01 and 14/6 for each seeded member; u01's request `matched` → `m1` with the consent snapshot equal to the one shown at registration (`consentedAt` = demo time); `m1` `confirmed` futsal with escrow 6; four memberships whose requests all belong to the member and point at `m1`; one 6-token hold per member; and the pending refund with its refund ledger entry. A third open still shows the identical snapshot, `users` still has exactly the seed count, and the modified profile was not overwritten. This proves that migrations and `ensureSeeded` neither duplicate nor overwrite rows. |
| Wallet idempotency and refund failure stay exactly-once across reopen | R3 | `ledger.test.ts` and `wallet.test.ts` cover replays, conflicts and failed refunds inside one in-memory context. No test reads a stored idempotency result back after a restart. | After reopen, replaying the top-up key and the refund key returns the stored original results and leaves the full state unchanged. The same keys with a different valid payload (50-token package; 4-token refund) give `409 idempotency_conflict` and change nothing. `resolveRefund(..., 'failed')` through the existing processor then writes exactly one new ledger entry: a 5-token `correction` of the refund entry, credited to `user:u01:available`, with key `refund:<id>:resolve`. It also writes exactly one new key, marks the refund `failed` with that correction id, and changes only u01's available balance (now 24, escrow 6). Every other table and account stays unchanged. After a second close and reopen, the state is identical. Replaying `failed` returns the stored result and writes nothing, `completed` gives `409 idempotency_conflict`, and there is still exactly one correction for the refund entry. The test never recomputes ledger rules itself: balances come from `getBalances` and consistency from `verifyLedger`. |
| Failing reset rolls back completely, and the retried reset restores the seed and persists | R4 | `seed.test.ts` and `matching.test.ts` reset in-memory databases on the success path only. `db.test.ts` checks `transaction()` rollback with synthetic `app_state` writes. No test makes `resetDemo` itself fail, and no reset test compares sessions or reopens the file. | On the modified file database, `createUser` and `createSession` also add a non-seed user with a session. The test then installs a TEMP trigger (connection-local, never stored in the file) `BEFORE INSERT ON main.ledger_entries`. Its `WHEN` clause holds only after reset has already deleted every meeting and u01's request and re-inserted the seeded pool. So it aborts the first seed top-up INSERT, after the deletes, the clock reset, the seed user and place inserts, and the pool inserts. `resetDemo` throws the original injected error (`ERR_SQLITE_ERROR`, the trigger's message), and `db.isTransaction` is false. Every table, all three sessions, the clock offset and time, the profile and the non-seed session are unchanged, and the database is still consistent. After the trigger is dropped, a retried `resetDemo` produces product rows equal to `snapshotData` of a freshly seeded `createIsolatedContext` at the same `realNow`. The u01 and u02 sessions survive byte-for-byte, the non-seed user's session is removed, the clock offset is 0 and `user_version` is unchanged. After reopen, there is no temp trigger and the reset state is identical, sessions included. |

### Why the R4 fault is in the database only

The contract forbids source changes, even temporary ones. The fault therefore lives entirely in the
isolated test database connection. A TEMP trigger exists only on that connection and disappears
when the connection closes. The reopen check also confirms that no trigger reached the file.

## Commands and actual results

These ran on Windows 10 with Node v24.14.0, with the npm cache under the packet scratch directory,
on the final test source. Predictions were stated before the runs:

| Command | Predicted | Actual |
|---|---|---|
| `npm ci --no-audit --no-fund` | exit 0 | exit 0 |
| `npm run typecheck` | exit 0 | exit 0 |
| `node --test test/parallel-persistence.test.ts` | 3/3 pass | 3 tests, 3 pass, 0 fail |
| `npm test` | all pass (100 existing + 3 new) | 103 tests, 103 pass, 0 fail |
| `npm run build` | exit 0 | exit 0 (`dist/client`, ignored by Git) |
| `npm run scenario -- all` | all pass | `SCENARIOS ALL PASS (5/5)` |
| `git check-ignore -q .env` | exit 0 | exit 0 |
| `git ls-files --error-unmatch .env` | exit 1 | exit 1 |

After the runs, no `parallel-persistence-*` directory was left under the OS temp directory, and
`git status` showed only the two new files before the commit.

To check that no existing tracked file changed, run this against the product commit (see below):

```bash
git diff --name-status 9d3e900b870d2d0be25260a3242f20dc634d49f3 "$PRODUCT_COMMIT"
# A  docs/parallel-persistence.md
# A  test/parallel-persistence.test.ts
```

## Limitations

- Only graceful close and reopen are covered. Crash and power-loss recovery and queued in-memory
  jobs are out of scope, as described above.
- The suite uses one process and one connection at a time. Concurrent multi-connection behavior
  stays covered by `test/concurrency.test.ts`.
- The fault is injected at one deterministic point: the first seed top-up INSERT. Other abort
  points rely on the same single `transaction()` that wraps the whole reset. The test proves that
  the transaction rolls back everything written before this point, not every possible failure
  site.
- Snapshots cover the 13 tables of the current three migrations, through `tableNames` at run time.
  If a later migration adds a table, its rows are captured automatically, but nothing here claims
  that their data persists or resets correctly.
- Seeded personas and the seeded waiting pool are fixtures. No browser UI, HTTP session flow,
  phone, camera, weather, HTTPS, chat, attendance, settlement, AI or ratings behavior is covered.
  The suite does not claim acceptance of t04–t10 or of any later integration.

## Integrating into the main drain

Integrate only the product commit, never the snapshot or loop-input commits of this repository.
`PRODUCT_COMMIT` is the commit ID supplied at handoff. In the main drain's chosen worktree:

```bash
git fetch <path-to-this-independent-repository> devlyn/parallel-resilience-20261127/t01-persistence
git cherry-pick "$PRODUCT_COMMIT"
npm run typecheck && node --test test/parallel-persistence.test.ts && npm test
```

The commit only adds two new paths, so it applies without conflicts unless a later task has created
files with the same names. If a later task changes persistence, reset or wallet behavior on purpose,
update the affected expectation in a reviewed change. Do not weaken it to make the suite pass.
