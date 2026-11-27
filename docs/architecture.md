# Architecture and conventions

## Assembled attendance, settlement, ratings and integrations

The direct continuation adds these modules without changing the ledger writer boundary:

- `attendance.ts`: two-factor offline check-in in the -30/+15 minute window and within 200m; online interval union clipped to the scheduled meeting, with a 50% participation threshold. Client-reported browser coordinates are not hardware attestation. Manual code or demo coordinates are labeled mock. Only the owner sees coordinate attempt history.
- `settlement.ts`: unverified attendance becomes no-show only after the 24-hour objection window, excluding unresolved objections. Settlement runs no earlier than the scheduled end. Rewards are integer equal shares, remainder stays unallocated. All-no-show returns escrow and still records penalties. A correction reverses attributable ledger entries atomically; insufficient recipient balance leaves a visible manual case without negative balances. Attendance/penalty correction remains recorded.
- `ratings.ts` and `reputation.ts`: verified peers rate once after settlement, within 7 days. Manner and punctuality averages default to 3; skill fit averages -1/0/+1. Effective manner is average minus active penalties clamped to 1–5. Effective skill is declared skill plus the fit average. Matching uses these automatically; meeting member values are snapshots, preserving historical hard-condition audits. Public group views expose summary counts, while detailed penalty history remains owner-only.
- `presets.ts`: eight operator-only starting states use reset, registration, ledger and clock services. A per-context loading lock rejects overlapping loads. Home uses the pure shared `nextAction` mapping. See the Korean guide for replay instructions.
- `integrations.ts` configures server-only AI and weather at process startup. Isolated contexts default to no network. AI jobs run outside the serial matching queue but serialize provider calls per room; a reset generation discards stale output. Secrets never enter browser payloads. Opening messages and mentions have unique message keys; generated summaries remain separate from computed match reasons.
- Weather sends venue coordinates and meeting date only; cache lasts 30 demo-clock minutes. Recorded fixtures and injected failures cover automatic tests. `check:live` is a manual probe and only reads an environment file explicitly passed by path.

`docs/responsive-audit.md` distinguishes source checks from the outstanding real browser/device verification. The direct continuation does not change the original Devlyn queue's acceptance receipts.

This document is the contract later tasks follow. Extend it when you add a convention; do not replace the stack.

## Stack

| Concern | Choice | Notes |
|---|---|---|
| Runtime | Node.js ≥ 24, ESM (`"type": "module"`) | Server, tests and scenarios run TypeScript **directly** through Node's built-in type stripping. No transpile step, no `tsx`. |
| Language | TypeScript 7, `strict`, `erasableSyntaxOnly` | Erasable syntax only: no `enum`, no `namespace`, no constructor parameter properties. Relative imports carry the `.ts` extension. Use `import type` for types (`verbatimModuleSyntax`). |
| Client | React 19 + React Router 8 (declarative `<Routes>`), built with Vite 8 | Plain CSS in `src/client/styles.css`; no CSS framework, no state library. |
| HTTP | `node:http`, or `node:https` with `--https`, and a small router (`src/server/http/router.ts`) | JSON API under `/api`. `createAppServer(app, client, tls?)` builds the one server for both (`AppServer`); the same server serves the client. WebSocket (added by t04) must attach to this server's `upgrade` event (both server kinds emit it) and reuse the session cookie. |
| Static files | `sirv` (production), Vite middleware (`npm run dev`) | One port in both modes. |
| Database | SQLite via built-in `node:sqlite` (`DatabaseSync`) | Synchronous API. The ExperimentalWarning on Node 24 is expected. |
| Tests | Node's built-in test runner (`node --test`) | `test/**/*.test.ts`. |

No dependency may need a compiler at install time. npm scripts must be cross-platform (no shell-only syntax; pass options as CLI flags, not `VAR=x cmd`).

## Layout

```
index.html                 Vite entry (links the web app manifest)
public/                    Static assets copied as-is (manifest.webmanifest, icons/)
src/shared/                Code used by both server and client — no Node or DOM APIs
  domain.ts                Vocabulary: categories, regions, districts, genders, login providers, match formats,
                           성별 구성, request/meeting statuses, waiting reasons (+ Korean labels)
  api.ts                   JSON shapes of API requests/responses
  time.ts                  Asia/Seoul display helpers, Seoul date + time → instant
  match-text.ts            Consent summary lines, age bands and 매칭 이유 lines (server and client)
src/server/
  main.ts                  Process entry: loads .env, reads config, opens the DB, serves
  config.ts                PORT / HOST / DEMO_MODE / --dev / --lan
  context.ts               AppContext { db, clock, demoMode, jobs }; createIsolatedContext() for tests/scenarios
  jobs.ts                  In-process job queue (JobQueue)
  db.ts                    openDatabase(), MIGRATIONS, transaction(), snapshotData()
  clock.ts                 Demo clock
  seed.ts                  Deterministic seed data and the seeded waiting pool
  seed-places.ts           샘플 시설 (venues) and the 샘플 이동시간 table
  policy.ts                Policy settings (POLICY) with their documented defaults
  http/                    router (access levels), errors, cookies, server, LAN addresses,
                           local-cert (self-signed certificate for --https)
  routes/                  One file per feature, each exporting a route list; registered in routes/index.ts
  services/                Business logic. Routes and scenarios call these; nothing else touches tables.
src/scenarios/             Scenario runner (cli.ts), registry, one file per scenario
src/client/
  main.tsx, App.tsx        Router and route table
  api.ts                   fetch wrapper (ApiError with Korean message + field errors)
  session.tsx              SessionProvider / useSession(): { status, demoMode, session }
  components/              AppShell (navigation + 데모 모드 badge) and UI building blocks (ui.tsx)
  screens/                 One file per screen
test/                      Tests and helpers
data/                      Development database (git-ignored, created on first run)
dist/client/               Client build output (git-ignored)
```

## Server conventions

### AppContext and services

Every service function takes `app: AppContext` as its first argument and does its own validation of untrusted input (`unknown` in, typed value out). Routes stay thin: authorize, call a service, return its result. Scenarios call the **same services**; never re-implement a rule in a route or a scenario.

Errors: throw `HttpError` (or the helpers `unauthenticated`, `forbidden`, `notFound`, `validationError(fields)`) from `src/server/http/errors.ts`. Messages are Korean user-facing text. Validation errors are `400 { error: { code: 'validation', message, fields: { <field>: <Korean message> } } }`; the client shows `fields` next to each input. Any other exception becomes a logged 500 with a generic Korean message.

### Adding an API route with authorization

1. Create or extend `src/server/routes/<feature>.ts` and export a route list built with exactly one of:
   - `publicRoute(method, path, handler)` — no session needed (health, login).
   - `userRoute(method, path, handler)` — the router answers **401** without a session; the handler receives `c.session` (non-null).
   - `demoRoute(method, path, handler)` — control-panel/operator endpoints; the router answers **403 `demo_mode_off`** when `DEMO_MODE` is off.
2. Inside a `userRoute`, enforce ownership: a user reads and changes only their own resources. For a path like `/api/users/:id/...` call `ensureSelf(c, c.params.id)` (403). For resources owned through other tables (a request, a chat room) check membership in the service and throw `forbidden()`.
3. Register the list in `src/server/routes/index.ts`.
4. Every non-GET request must send `Content-Type: application/json`, even with no body (otherwise 415). A cross-site page cannot send that header without a CORS preflight, which the server never approves, so this blocks cross-site form posts and empty cross-site POSTs; `api()` in the client always sends it. Bodies are max 64 KB. The handler gets `c.body: unknown`; pass it to the service for validation.
5. Return a JSON-serializable value (200). Add its shape to `src/shared/api.ts` when the client uses it.
6. Test 401, 403 and the happy path over HTTP (see Tests).

Sessions are server-side rows in `sessions`, referenced by the `sid` cookie (HttpOnly, SameSite=Lax; `Secure` only when the request arrived over TLS, because the LAN demo is plain HTTP).

### Database, schema and the transaction helper

- Schema changes: **append** a SQL string to `MIGRATIONS` in `src/server/db.ts`. `PRAGMA user_version` counts applied migrations, so every database (dev file, test memory) is migrated at open. Never edit or reorder an existing migration.
- `transaction(db, fn)` runs `fn` atomically: all writes commit or, if `fn` throws, all roll back. Nested calls become savepoints, so a service that uses a transaction can be called inside another. `fn` must be synchronous (returning a Promise throws and rolls back). Any operation that writes more than one row that must stay consistent (every ledger change in t02 onward) goes inside one `transaction`.
- Use prepared statements with `?` parameters; never interpolate values into SQL.
- Reset: `resetDemo(app)` clears **every** table except those in `PRESERVED_ON_RESET` (currently `sessions`), inserts the seed and returns the clock to real time, in one transaction. New tables are therefore reset automatically; if a new table holds seeded data, insert it from `insertSeed` in `src/server/seed.ts`.

### Demo clock

`app.clock.now()` is the only source of "now" in application code. **Never call `Date.now()` or `new Date()` without an argument in services, routes or scenarios** (only `main.ts` passes `Date.now` as the real-time source). Demo time = real time + an offset stored in `app_state`, so it survives requests and restarts. `advance(ms)`, `set(date)` and `reset()` are used by the control panel. Tests and scenarios use `createIsolatedContext()`, whose real time is frozen at `FIXED_DEMO_EPOCH` (2026-11-28 09:00 Asia/Seoul); pass `realNow` to simulate time passing.

Store instants as ISO 8601 UTC strings (`toISOString()`); display with `formatSeoulDateTime` from `src/shared/time.ts`.

### Policy settings

Policy values (escrow amount, check-in window, GPS radius, and so on) are named settings with their documented defaults in `POLICY` in `src/server/policy.ts`, never literals at call sites. Add a new setting there with its default and a comment. The client receives the values it displays through the API (for example `WalletView.tokenPriceKrw` and `packages`), not by importing the server module.

| Setting | Default | Meaning |
|---|---|---|
| `tokenPriceKrw` | `1000` | Display price of one token (tokens are integers; nothing is charged) |
| `topupPackages` | `[10, 30, 50]` | Mock top-up packages in tokens |
| `escrowTokens` | `6` | Tokens escrowed from every member when a group forms |
| `freeCancellationHours` | `24` | Free cancellation until this many hours before the start (consent terms) |
| `noShowPenaltyPoints` | `0.5` | Manner points deducted per confirmed no-show (consent terms) |
| `newUserMannerRating` | `3.0` | Effective manner rating of a user with no ratings |
| `matching` | see Matching below | Engine weights, durations, search bound, form limits and defaults |

### Token ledger (`src/server/services/ledger.ts`)

The ledger is the only writer of `ledger_accounts`, `ledger_entries` and `idempotency_keys`; `refunds` is written only by `wallet.ts`. Never write those tables from another service, a route or a scenario.

- **Accounts** are created on first use. Ids: `user:<userId>:available`, `user:<userId>:escrow`, `pool:<meetingId>` and `system:unallocated` (the "미배분" account). Every balance is an integer with a `CHECK (balance >= 0)` backstop.
- **Entries** are append-only (an `UPDATE` trigger aborts; only the demo reset deletes rows). Each entry moves a positive integer `amount` from one account to another; `NULL` is outside the ledger (source of a `topup`, destination of a `refund`). Types: `topup` (outside → available), `refund` (available → outside), `hold` (available → escrow), `release` (escrow → available), `forfeit` (escrow → pool), `reward` (pool → available), `unallocated` (pool → 미배분), `correction` (the reverse of the entry in `corrects_entry_id`; each entry is corrected at most once; a correction is never corrected, and a refund entry is reversed only by its refund's failure so the refund state and the ledger agree). Timestamps come from the demo clock.
- **Primitives** for later tasks (all take `idempotencyKey`): `topup`, `hold`, `release` (optional `meetingId`), `holdGroup` (all-or-nothing across members), `forfeit`, `reward`, `transferToUnallocated`, `correctEntries`. Reads: `getBalances`, `balanceOf`, `listUserEntries`, `netByType` (per type, net of corrections), `verifyLedger`.
- **Transactions and balance checks**: every primitive goes through `runOperation`, which in one `transaction` checks the key, computes each affected account's *net* change, refuses the whole operation with `InsufficientBalanceError` (422 `insufficient_balance`, `shortfalls: [{ account, userId, meetingId, balance, required, missing }]`) if any balance would go negative, then writes the entries and balances. A primitive called inside another service's `transaction` joins it as a savepoint, so a settlement can combine several primitives atomically. No balance may go negative to cover a shortfall: there is no platform-funded account.
- **Idempotency**: a key identifies one operation with its normalized parameters. The same key and parameters return the stored original result and write nothing; the same key with other parameters or another operation is 409 `idempotency_conflict`. A refused operation stores nothing, so it can be retried. Use deterministic keys for system operations (for example `meeting:<id>:hold`, `refund:<id>:resolve`); the wallet API prefixes client keys with `wallet:<userId>:<operation>:` so users cannot collide.
- **미배분**: `transferToUnallocated` only records leftover forfeited tokens. Their final destination is undecided ("배분 정책 미정"): add no rule that spends, redistributes or absorbs that balance.
- **Verification**: `verifyLedger` recomputes every account from its entries, compares with the stored balances and checks conservation: user available + user escrow + meeting pools + 미배분 = top-ups − refunds (both net of corrections). It returns the first discrepancy in Korean; the control panel shows it.

### Wallet (`src/server/services/wallet.ts`)

- `getWallet` returns balances, the refundable amount, packages, the user's history (newest first, with the change to each of their balances) and their refunds.
- `mockTopUp` (모의 충전) accepts a `POLICY.topupPackages` amount and a payment method (`easy-pay` | `card`); the method is part of the idempotency parameters. No payment service is called.
- Refunds (모의 환불): refundable = min(available, top-ups − refunds − forfeits), so in total a user never refunds more than they topped up and did not forfeit; reward tokens are not refundable. `requestRefund` debits immediately (`requested`, 요청됨). `resolveRefund` is the mock processor, driven from the control panel: `completed` (완료) closes it; `failed` (실패) returns the tokens with a `correction` of the refund entry. A refund resolves once (natural key `refund:<id>:resolve`).

### Seed

`src/server/seed.ts` is deterministic (fixed PRNG seed, fixed timestamps, no clock). It creates 8 featured personas `u01`–`u08` (shown in the login picker) and 56 generated users `u09`–`u64` across all 5 categories, 3 regions and 21 districts. District ids are region-qualified (`busan-haeundae`, `ulsan-nam`) because names repeat across regions; the full list is in `src/shared/domain.ts`.

`src/server/seed-places.ts` adds 28 샘플 시설 (7 per offline category, with district, coordinates and per-person cost; descriptive names, not real businesses) and the symmetric 샘플 이동시간 table for every district pair (15 minutes inside a district, otherwise 15 + 1.6 min/km between approximate district centers, rounded to 5 minutes). No map or routing API is called.

The seeded waiting pool (`SEED_POOL`) is inserted by the demo reset through the same request and ledger services the API uses, dated from the restored demo day. Per category three virtual users near 부산 해운대 wait with the form's default values and hold 20 tokens each, so the featured persona `u01` (바다타는지수, 해운대) who submits the defaults completes a group of four in each of the five categories. `u33` waits alone for 보드게임 the day after tomorrow 19:00–22:00: registering that combination yields `not_enough_people`. Reset restores the pool.

### Job queue (`src/server/jobs.ts`)

`app.jobs` is an in-process `JobQueue` (NFR-04). A handler calls `enqueue(name, run, { coalesce })` and responds at once; jobs run one at a time on a later turn of the event loop. With `coalesce`, a job of the same name that has not started yet absorbs the new one; a running job never does, because it may already have read its input. A job that throws is logged and changes nothing (its transaction rolled back); the next run retries the work. `isPending(name)` lets the client show that a run is pending. Tests and scenarios `await app.jobs.idle()` (the scenario runner does so before closing the database) so results stay deterministic; `hold()` keeps queued jobs from starting until its release function is called, which is how a test proves that a response did not wait for the job.

### Matching (`src/server/services/match-*.ts`, `matching.ts`, `places.ts`)

- `match-requests.ts`: the condition form (FR-04). `validateConditions` (Korean field errors, `windows.<i>` per window), `matchDefaults` (form defaults; departure and 숙련도 from the profile), `matchOptions`, `registerRequest`, `withdrawRequest`, `resumeRequest`, `applySuggestion` and the views. Registration requires `consent: true`, refuses with 422 `insufficient_balance` when the available balance is below `POLICY.escrowTokens`, refuses a second open request of the same category (409), stores the consent snapshot (the summary lines as shown) with the request and schedules a matching run. Withdrawal moves no tokens. A suggestion changes a request only through `applySuggestion` with the user's renewed consent, and only while it still forms a group; the request keeps its registration order.
- `match-engine.ts`: pure, deterministic, no I/O. Hard conditions filter; `scoreGroup` ranks. `runEngine` processes waiting requests in registration order (`match_requests.id`) and for each forms the highest-scoring feasible group containing it (ties: larger group, then earlier registrations), repeating passes until one forms nothing. The search per request is bounded to its `candidateLimit` best-scoring compatible partners. `diagnose` names one waiting reason with its counts; `suggestChanges` lists single-condition changes that would form a group with the current pool; `hardViolations` is the independent audit oracle used by tests and scenarios.
- `matching.ts`: the run as a job (`scheduleMatching` enqueues a coalesced `matching` job). It loads the waiting pool, runs the engine and commits each group with `commitGroup`, which in one transaction inserts the meeting and its members (with the futsal team split and the computed reasons) and calls the ledger's `holdGroup` with the key `meeting:<id>:hold`. When any member is short, nobody is debited: the meeting is `escrow_failed` with the shortfalls, the short members' requests become `needs_charge`, and the other members stay `waiting` (their id, and so their order, never changes). `resumeRequest` returns a topped-up `needs_charge` request to the queue at its original place.
- `places.ts`: reads the seeded venues and travel table. A missing travel pair throws; a broken seed is not a value to guess.

Rules the engine implements:

- **Always hard**: same category and format; a common window, starting in the future, at least `meetingMinutes[category]` long; group size inside every member's minimum–maximum; offline: a sample venue of the category whose travel time from every member's departure is within that member's 이동 범위 and whose per-person cost is within every member's 추가 비용 한도. **Hard when 필수**: 연령대 (every other member's age inside the range), 동성만 (everyone shares the user's gender), 혼성 균형 (numbers of women and men differ by at most one), 숙련도 (every other member within one level). As 선호 they only lower the score.
- **Venue**: the feasible venue with the smallest worst-case member travel time; ties: lower cost, then name. No feasible venue, no group. Online groups have no venue.
- **Meeting time**: the earliest common window; the meeting starts at its start (the latest window start among the members) and lasts the category's duration.
- **Teams**: the team sport (`futsal`, `teamSport` in `CATEGORIES`) is split into two halves with the smallest difference in summed skill (exhaustive over at most 2^10 splits), stored in `meeting_members.team`.
- **Reasons** (`meetings.reasons`, JSON): common time, each member's travel time, skill spread, average manner, team balance and the score, built only from the computed plan. The client renders them with `reasonLines` as 매칭 이유.
- **Effective manner** is `POLICY.newUserMannerRating` until the ratings feature records ratings.

`POLICY.matching` (one settings object; never literals at call sites):

| Setting | Default | Meaning |
|---|---|---|
| `meetingMinutes` | futsal 120, running 60, surfing 120, boardgame 120, online-study 90 | Meeting duration per category; a common window must be at least this long |
| `weights` | skill 0.3, manner 0.2, travel 0.2, age 0.1, time 0.1, gender 0.1 | Score weights, normalized over the components that apply (`travel` offline only) |
| `candidateLimit` | `12` | Best compatible partners considered per request (bounds the search) |
| `travelScoreMinutes` | `120` | Worst-case travel at which the travel score reaches 0 |
| `ageScoreYears` | `10` | Years outside a member's preferred age range at which the age score reaches 0 |
| `limits` | size 2–10, age 14–80, travel ≤ 180 min, cost ≤ 200,000원, ≤ 5 windows, ≤ 30 days ahead | Accepted ranges of the condition form |
| `defaults` | tomorrow 10:00–14:00, age 20–49, size 4–4, skill 2 (when the profile has none), travel 60 min, cost cap per category | Condition form defaults; the seeded waiting pool uses the same values |

Tables: `venues` and `travel_times` (seeded), `match_requests` (the queue; `conditions` and `consent` are JSON), `meetings` (`confirmed` or `escrow_failed` in this task; `settled` and `cancelled` belong to later tasks) and `meeting_members` (every attempted group's members with skill, manner, travel minutes and team).

API (`src/server/routes/match.ts`, all `userRoute`; ownership through `ensureSelf` and the request's owner): `GET /api/match/options`, `GET /api/users/:id/match-requests` (with `matchingPending`), `POST /api/users/:id/match-requests`, and `POST .../match-requests/:requestId/withdraw`, `.../resume`, `.../apply-suggestion`. A group is visible only inside its members' own requests; member views carry nickname, 숙련도, manner, age band, travel time and team, never birth year or contact details.

The 매칭 screen (`MatchScreen.tsx`, `MatchForm.tsx`, `MatchRequests.tsx`) refreshes the list every few seconds while a run is pending or a request waits, and on focus, so a formed group appears without a manual reload. The realtime channel (WebSocket, t04) may replace this polling.

## Scenarios

Contract: `npm run scenario -- <id>` runs one scenario on a fresh isolated, seeded, in-memory database with the frozen clock; it prints `FACT <key>=<value>` lines and then exactly `SCENARIO <id> PASS` (exit 0) or `SCENARIO <id> FAIL: <reason>` (exit 1). `all` runs every registered scenario and ends with `SCENARIOS ALL PASS (<n>/<n>)` or `SCENARIOS FAILED (<passed>/<n>)`; `list` prints one id per line.

Adding a scenario:

1. Create `src/scenarios/<id>.ts` exporting a `Scenario` (`{ id, title, run({ app, fact }) }`).
2. Drive it only through services in `src/server/services/`. Use `fact(key, value)` for every printed result and `check(condition, reason)` from `harness.ts` for every assertion.
3. Create the scenario's own fixture users (A, B, C, …) with `createUser` from `services/users.ts` (next free `uNN` id) so balances are predictable, instead of relying on seeded users' state.
4. Register it in `src/scenarios/registry.ts`.

## Tests

- File: `test/<topic>.test.ts`, using `node:test` and `node:assert/strict`.
- Service-level: `const app = createIsolatedContext()`; close with `app.db.close()`.
- HTTP-level: `const server = await startTestServer({ demoMode? , host? })` from `test/helpers.ts` binds a free port on an isolated context; `server.client()` returns a cookie-keeping client (`get/post/put`, `login(userId, provider)`); always `await server.close()` (for example `after(() => server.close())`).
- Real parallelism (several SQLite connections at once) is tested with `worker_threads` against a temporary database file: see `test/concurrency.test.ts` and its worker `test/concurrent-hold.worker.ts` (not matched by the test glob).
- Tests are offline and deterministic: no network beyond localhost, no API key, no development database, and no files left behind (use `mkdtemp` in the OS temp dir and delete it).

## Client conventions

### Adding a screen

1. Create `src/client/screens/<Name>Screen.tsx`.
2. Add a `<Route>` in `src/client/App.tsx`: inside `<RequireSession>` for logged-in screens, so it renders inside `AppShell` (top bar with the 데모 모드 badge and the navigation).
3. A top-level destination goes into `TABS` in `src/client/components/AppShell.tsx` (keep at most five tabs; the bottom bar must fit 360 px).
4. Read the session with `useSession()`; after an action that changes the session or user (login, switch, reset) call `refresh()`.
5. Call the API with `api<T>(method, path, body)`. Balance-changing requests send an `idempotencyKey` created once per user intent (`crypto.getRandomValues`; `crypto.randomUUID` is unavailable on the plain-HTTP LAN page) and reused on retry. Show `ApiError.message` in a `Notice` and `ApiError.fields` in each `Field`.

### UI building blocks (`src/client/components/ui.tsx`)

| Component | Use |
|---|---|
| `Button` (`primary`/`secondary`/`danger`/`ghost`, `block`) | Every button; at least 44 px tall. |
| `Card` (`title`, `actions`) | Content sections. |
| `PageHeader` | The screen's `<h1>` and description. |
| `Field` (`label`, `htmlFor`, `error`) | Label + input/select + Korean error (`id="<htmlFor>-error"`). |
| `Notice` (`info`/`success`/`error`) | Result and error messages. |
| `SourceLabel` (`mock`/`real`) | The required source label wherever a mocked or external result appears: "모의 로그인", "모의 충전", "모의 환불", "샘플 이동시간", "샘플 시설", "모의 출석 기록", "모의 세션", "샘플 기상정보", "준비된 문장", "앱 안 알림(모의 푸시)"; real sources "AI 생성", "실시간 기상정보", "기기 위치". |
| `DemoBadge` | Rendered by `AppShell` on every screen; do not remove. |
| `ComingSoon` | Plain "준비 중" placeholder for screens a later task fills. |
| `<dialog className="sheet">` | Modal sheet (bottom sheet below 768 px, centered dialog above), opened with `showModal()`; see the payment sheet in `WalletScreen.tsx`. |
| `Chip` | Small tags (category, skill). |

### Responsive rules

Mobile-first CSS in `src/client/styles.css`. Below 768 px the navigation is a fixed bottom tab bar and `main` reserves its height; from 768 px it is a sticky side navigation. Every screen must work from 360 px to 1440 px: no horizontal scrolling, no fixed widths that can exceed the viewport (use `minmax(0, 1fr)` grids, `min-width: 0` on flex children, `flex-wrap`), no clipped or overlapping controls, touch targets at least 44 px (`--tap`). All user-facing text is Korean; times are shown in Asia/Seoul.

## Runtime and secrets

- `.env` is optional; `main.ts` loads it with `process.loadEnvFile` when present. Tests and scenarios never load it. `OPENAI_API_KEY` is read only from `process.env`, never logged and never sent to the client. `.env` is git-ignored; `.env.example` documents every variable.
- `HOST` (default `localhost`) and `PORT` (default `3000`) choose the bind address. `--lan` (`npm run start:lan`) binds `0.0.0.0` and prints `LAN http://<ip>:<port>` for each non-internal IPv4 address.
- `DEMO_MODE` defaults to on; `off` makes every `demoRoute` answer 403.

## Chat and notifications

The HTTP server upgrades `/api/ws` with the same session cookie and same-origin validation. Clients send `{type:"subscribe",roomId,afterSeq}` or `{type:"unsubscribe",roomId}`. The server returns `subscribed` with missed messages, `message` with a per-room server sequence, or `error`. Every subscription validates room membership. HTTP posts store messages before the after-commit live broadcast. A reconnect subscribes after the last received sequence. Sessions revoked by logout/switch also close their sockets.

`services/notifications.ts` persists open-string event types and broadcasts only to that user's connections after commit. Read marking and the notification list use authenticated owner routes. The global bell and 알림함 visibly identify the mock push integration.

`services/chat-bot.ts` schedules prepared text generation on the existing job queue after room creation commits. `BotWriter` receives only computed meeting facts; the room and member messages remain available while generation is pending. Unique bot keys prevent duplicate openings. Labels distinguish prepared sentences, sample venue/travel and sample weather. No external text service is called by the default writer.
- `--https` (`npm run start:https`, built client only; refused with `--dev`) binds `0.0.0.0`, serves the same app through `node:https` and prints `HTTPS https://<ip>:<port>` per LAN address plus `https://127.0.0.1:<port>` to match its IPv4 binding. It never falls back to HTTP and sends no HSTS (that would also pin the plain-HTTP LAN mode on the same address to HTTPS).
- The certificate (`src/server/http/local-cert.ts`, generated with the `selfsigned` package through Node's WebCrypto) lives in the git-ignored `data/https/` (`key.pem` written 0600, `cert.pem`). ECDSA P-256 / SHA-256, CA:false, serverAuth, subject alternative names `localhost`, `127.0.0.1` and every LAN IPv4 address; valid 30 days from one hour before creation. At start a matching, unexpired certificate that names every current address is reused; one that expires within a day, is not yet valid or misses an address is replaced. A missing half, unreadable PEM or key that does not match the certificate stops the server with a Korean message naming the folder to delete (never the file contents). Read I/O errors also identify the unreadable path and advise checking permissions. Validity uses real wall-clock time from `main.ts`, not the demo clock, because browsers check it against their own clocks. Nothing installs or trusts the certificate anywhere; TLS verification is never weakened globally (tests trust the generated certificate as their CA, and disable verification on exactly one request).

## Attendance

Each confirmed room initializes a random per-meeting check-in code and member attendance rows. Only the demo operator endpoint returns that code (including a locally encoded QR image). Member payloads return other members' status only; attempt coordinates and distances are projected solely into the caller's `own` records. Venue coordinates describe the public sample facility.

Offline checks accept either factor order inside start minus 30 minutes through start plus 15 minutes, with great-circle distance at most 200m. Both successful factors are required. Typed code or a successful demo location marks the record as simulated. Online intervals are clipped to scheduled time and unioned to avoid double counting after clock rewinds; 50% verifies. Opening a screen creates no interval. Verification and one deterministic ledger release plus its notification commit atomically. Missing attendance becomes `unverified`, retaining escrow. The one-second background clock job and demo time controls close windows. Policy settings live in `POLICY.attendance`.

Validation: offline-normal and online-normal assert balances 20/0 for four users and ledger conservation. Tests cover factor order, bounds, incorrect codes/locations, repeated release, session intervals and HTTP privacy/ownership. Browser/device camera and geolocation checks are not claimed in this environment.

## Settlement and corrections

`processMeetingClock` closes attendance, expires unverified records at scheduled end + 24 hours, and waits for explicit rulings on pending objections. Witness confirmations are evidence only. A meeting settles once in a transaction. Confirmed no-shows contribute their held tokens; verified attendees receive equal integer shares and the remainder stays in the unallocated account with no spending policy. Attribution rows retain each no-show's exact forfeiture/reward/remainder entry IDs. When multiple no-shows fund the pool, token units are attributed round-robin across attendees up to the equal-share total; this preserves pooled equal division and permits exact independent reversal.

Corrections reverse the attributable ledger entries and release the restored escrow atomically. Insufficient recipient balances roll back every token movement, while the attendance ruling and penalty are corrected and an explicit unreturned amount requires manual handling. A repeated correction is a no-op. All-no-show returns have no later token reversal. Member cancellation removes room membership and cancels below-minimum groups; unavailable sample venues are excluded per meeting before selecting the next feasible venue.

Location trust boundary: browser geolocation is client-reported, as required by this web demo's submitted-coordinate contract. `device` identifies the browser API source, not tamper-proof hardware attestation. No anti-spoofing or production proof-of-presence claim is made. Venue names and addresses are synthetic and visibly labeled; the address convention is district + numbered 시연로 + 가상 주소. Operator-set locations are stored separately and only used by an explicit demo location check.

## AI and live integration

The runtime enables the OpenAI text provider from server-side `OPENAI_API_KEY` / `OPENAI_MODEL`; no environment object enters a prompt. Default model is `gpt-6-luna`, verified against the official model documentation and a real Responses call on 2026-11-27. It phrases computed facts only and never controls grouping, attendance or money. The original prepared writer is injected as fallback for missing key, failure and the eight-second deadline. Source labels and the safe failure class are visible.

External work is tracked by `JobQueue.background` so the serial matching/clock queue remains available. The provider serializes requests per room. A generation counter drops results from before a demo reset. Mention replies have a unique key derived from the member message sequence. Summaries are stored separately from the immutable computed reason list.

`WEATHER_MODE=sample` disables external weather. Otherwise Open-Meteo forecast and marine data use only public sample-venue coordinates; sample weather remains the visible fallback. Results cache for 30 demo-clock minutes, reset clears the cache, and room/meeting surfaces retain source and timing metadata. No member coordinates are sent to weather or AI services.

`npm run check:live -- --env <path>` manually loads the supplied environment path, probes configured AI and weather once, prints safe metadata only, and exits nonzero when AI is not configured or either real probe fails. Tests and scenarios never call this with credentials or real networking. The observed successful run is documented in `docs/live-check.md`.
