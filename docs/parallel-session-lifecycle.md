# Parallel session lifecycle regression suite

`test/parallel-session-lifecycle.test.ts` adds regression coverage for HTTP session revocation. It
checks that a demo user switch rotates only the switching browser's session, that logout revokes
only the logged-out session, and that a replaced or logged-out cookie replayed later gets 401 and
changes nothing. It also checks that a failed or refused switch keeps the current session. The
suite only adds tests: no product source, existing test, manifest, lockfile, configuration or
contract changed, and the current mock authentication policy is asserted as it is, not redesigned.

## Baseline provenance

- Accepted independent baseline: `72131f11a8e2b06c5d6e056094ce3951be853b34`. It contains the
  original t03 product (original repository commit `d90e467613246699b01381a86d2f46e3b906c1c5`, as
  snapshot `6ed98bc8250c0a5649065b16fc7ade99eee94f22`) and the previous matching regression product
  `448ea832348e97efd970046d272cd52e1c9ee9d3`.
- Accepted prerequisite: `parallel-resilience-20261127.t01-persistence`, product commit
  `d9beb267f15da31ad37d3386cee5e94ad85d6198` (`test/parallel-persistence.test.ts`,
  `docs/parallel-persistence.md`).
- Loop inputs: `6f71e1507a214a3cacd91188e563770cb0ecd4a4`. This holds the contract for
  `parallel-resilience-20261127.t02-sessions` only.
- The product commit adds exactly two new files: this document and the test file. The t01 suite and
  the previous matching suite are byte-identical to their accepted commits.

## Session semantics under test

These come from the current source and `docs/architecture.md`; the suite invents no other policy:

- `POST /api/auth/mock-login` creates a new server-side `sessions` row and sets
  `sid=<id>; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` (not `Secure`: the LAN demo is plain
  HTTP). Logging in again never removes another session, so one user may hold several sessions.
- `POST /api/demo/switch-user` (a `demoRoute`) creates a session for the target with provider
  `null`, then deletes the session of the cookie it was called with, and sets the new cookie. An
  unknown target is 404 before anything is written; a non-string `userId` is 400.
- `POST /api/auth/logout` is public. It deletes the supplied session if it exists and always answers
  `200 { ok: true }` with `sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`.
- `userRoute`s answer 401 without a valid session; `ensureSelf` answers 403 for another user's
  resource. With `DEMO_MODE` off every `demoRoute` answers `403 demo_mode_off`, while mock login and
  logout stay available (README: only the demo panel APIs are refused).

Not covered, because the product has no such policy: session expiry, revocation of earlier sessions
on repeated login, and logout from all devices.

## How the suite runs

Each case starts its own `startTestServer` (isolated in-memory, seeded database, frozen clock, free
port on 127.0.0.1). No `.env`, `data/app.db`, external network or new dependency is used.

`TestClient` replaces its cookie on every `Set-Cookie` and drops it on logout, so it cannot replay a
cookie the server has replaced or cleared. The suite therefore sends every request with `fetch` and
an explicit raw `sid=...` pair kept in test memory. Every non-GET request sends
`Content-Type: application/json` and a valid JSON body (or none, for logout). Cookie values and
session ids are never logged and never appear in an assertion message or diff: Set-Cookie checks use
boolean assertions, and session rows are compared through a `SessionBook` that maps each issued id
to a label (`A1`, `B`, ...). Any row whose id the test did not issue appears as `unlabeled` and fails
the comparison.

State checks:

- Complete product state is `snapshotData` (every table except `sessions`, in creation order).
  Sessions are compared as full rows (`id` by label, `user_id`, `provider`, `created_at`).
- "Nothing queued": before each denial phase the case holds the job queue with `app.jobs.hold()`, so
  any job a request queued would stay visible. The case asserts `jobs.size === 0` and no pending
  `matching` run. In the switch case a control proves the probe works: the same match registration
  from the valid session leaves the matching run pending while held.
- Denied requests must have the expected status and error `code` and no `Set-Cookie` header.

Each test has a 30 s `node:test` timeout, and every `fetch` has a 10 s `AbortSignal.timeout`, so a
hung request fails instead of blocking cleanup. A local `withServer` wrapper runs in `finally` even
when an assertion fails. It releases every job hold, then calls `server.close()`, which closes all
HTTP connections, waits for the job queue and closes the database. The suite creates no files or
directories.

## Test cases and what each adds to existing coverage

| Case | Requirements | Existing coverage | What this case adds |
|---|---|---|---|
| A demo user switch rotates only the switching browser session and revokes its old cookie | R1, R2 | `demo.test.ts` switches one `TestClient` from u01 to u42 and checks the new identity and a total of one session row. It never keeps the old cookie, so it cannot replay it, and there is no second browser. `auth-profile.test.ts` covers 403 for another user's profile for a fresh login only. | Browsers A and B both log in as u01 (kakao, naver). A switches to generated user u42: the cookie rotates with the documented attributes, the A1 row is removed and one new row (u42, provider `null`) exists, and B's full row is unchanged. With jobs held, replaying A1 gives 401 `unauthenticated` with no Set-Cookie on `/api/me`, u01 profile read and update, wallet read, a valid top-up and a valid match registration. Product state and sessions are unchanged and nothing is queued. The new cookie authenticates as u42 and reads u42's profile and wallet, but gets 403 `forbidden` on the same five u01 calls, again with nothing changed or queued. B still authenticates as u01. Control: B then makes the same profile update, top-up and registration successfully (the registration's matching run is pending while held), proving the denials were authentication and authorization, not validation. Three further switches from A (to u02, u43, u42) each leave exactly one row for A plus B's unchanged row, so the session count stays 2, and every replaced A cookie is 401. |
| Logout of one same-user session revokes only that cookie; repeated logout is idempotent | R1, R3 | `auth-profile.test.ts` logs one `TestClient` in and out and checks a count of 0 rows for that user. The client drops its cookie on logout, so the logged-out cookie is never replayed, and there is no second session of the same user, no cleared-cookie attribute check and no repeated logout. | C1 and C2 log in as u01 (kakao, google) and D as u02. C1's logout answers `200 { ok: true }` with exactly `sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`; exactly the C1 row is removed, the C2 and D rows are unchanged and product state is unchanged. With jobs held, replaying C1 gives 401 on `/api/me`, u01 profile read and update, wallet read and a valid top-up, with nothing changed or queued. C2 still authenticates as u01 and D as u02. Logout again with the stale C1 cookie, and then with no cookie, gives the same public answer and cleared cookie and deletes nothing. Control: C2 makes the same profile update and top-up successfully. |
| A failed switch keeps the current session and changes nothing | R1, R4 | `demo.test.ts` checks only the status codes 404 (`nobody`) and 400 (`{}`) after a successful switch. It does not check the cookie, the sessions table, product state, queued jobs or that the caller is still authenticated. | E (u01) and F (u02) are logged in; the fixture asserts that u99 does not exist. With jobs held, E's switch to u99 gives 404 `not_found` with a Korean message, and switches with `userId` 42, `null` and `["u02"]` each give 400 `validation` with a `userId` field error. None sets a cookie, changes product state or session rows (E and F unchanged) or queues a job, and E still authenticates as u01 after each one and reads its own profile. |
| With DEMO_MODE off the switch is refused while mock login and logout work as documented | R1, R4 | `demo.test.ts` checks 403 `demo_mode_off` for every demo endpoint with DEMO_MODE off and that the clock offset did not move. It does not check sessions, product state, queued jobs or the switch caller's session. | On a server with `demoMode: false` (health reports `demoMode: false`), mock login as u01 works and authenticates. With jobs held, a switch to u02 with that cookie, and one without a cookie, each give 403 `demo_mode_off` with no Set-Cookie, unchanged product state and session row, and nothing queued. The session still authenticates. Logout then answers with the cleared cookie, removes the row and changes no product state, and the cookie is 401 afterwards. |

## Commands and actual results

These ran on Windows 10 with Node v24.14.0 and the npm cache under the packet scratch directory, on
the final test source. Expected values were derived beforehand (12 = 5 matching + 3 persistence + 4
session tests; 107 = 103 existing + 4 new):

| Command | Expected | Actual |
|---|---|---|
| `npm ci --no-audit --no-fund` | exit 0 | exit 0 |
| `npm run typecheck` | exit 0 | exit 0 |
| `node --test test/parallel-session-lifecycle.test.ts` | 4/4 pass | 4 tests, 4 pass, 0 fail |
| `node --test test/parallel-matching-regression.test.ts test/parallel-persistence.test.ts test/parallel-session-lifecycle.test.ts` | 12/12 pass | 12 tests, 12 pass, 0 fail |
| `npm test` | 107/107 pass | 107 tests, 107 pass, 0 fail |
| `npm run build` | exit 0 | exit 0 (`dist/client`, ignored by Git) |
| `npm run scenario -- all` | all pass | `SCENARIOS ALL PASS (5/5)` |
| `git check-ignore -q .env` | exit 0 | exit 0 |
| `git ls-files --error-unmatch .env` | exit 1 | exit 1 |

Before the commit, `git status` showed only the two new files. No server process was left running.
No real source defect was found: every expectation matched the current behavior.

To check that no existing tracked file changed, run this against the product commit (see below):

```bash
git diff --name-status 6f71e1507a214a3cacd91188e563770cb0ecd4a4 "$PRODUCT_COMMIT"
# A  docs/parallel-session-lifecycle.md
# A  test/parallel-session-lifecycle.test.ts
```

## Limitations

- HTTP-level only, against one in-process server on 127.0.0.1. No browser, phone or device is used,
  so the browser's own cookie storage and `SameSite` enforcement are not exercised; the suite checks
  the attributes the server sends.
- No HTTPS, `Secure` cookie, CSRF audit, real OAuth provider or WebSocket session reuse is claimed or
  tested. The switch is a demo control-panel feature, accepted without login when `DEMO_MODE` is on.
  That is the documented policy, and this suite neither changes nor endorses it.
- Session expiry, revocation on repeated login and logout from all devices do not exist in the
  product and are not tested.
- Requests within a case are sequential; concurrent switch/logout races are not covered.
- The representative protected writes are the profile update, the mock top-up and (in the switch
  case) the match registration. Refunds and the other match actions go through the same router
  session check and `ensureSelf`, but no revoked cookie is replayed against them here. The previous
  matching suite covers the match-request authorization matrix; refund requests are not exercised
  by this suite.
- The suite does not claim acceptance of t04–t10, weather, camera, chat, attendance, settlement, AI,
  ratings or any later integration.

## Integrating into the main drain

Integrate only the product commits, never the snapshot or loop-input commits of this repository.
`PRODUCT_COMMIT` is the commit ID of this task supplied at handoff; integrate the accepted t01
product commit `d9beb267f15da31ad37d3386cee5e94ad85d6198` first. In the main drain's chosen worktree:

```bash
git fetch <path-to-this-independent-repository> devlyn/parallel-resilience-20261127/t02-sessions
git cherry-pick d9beb267f15da31ad37d3386cee5e94ad85d6198 "$PRODUCT_COMMIT"
npm run typecheck
node --test test/parallel-matching-regression.test.ts test/parallel-persistence.test.ts test/parallel-session-lifecycle.test.ts
npm test
```

Each commit only adds two new paths, so it applies without conflicts unless a later task has created
files with the same names. If a later task changes session, switch or logout behavior on purpose,
update the affected expectation in a reviewed change. Do not weaken it to make the suite pass.
