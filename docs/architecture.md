# Architecture and conventions

This document is the contract later tasks follow. Extend it when you add a convention; do not replace the stack.

## Stack

| Concern | Choice | Notes |
|---|---|---|
| Runtime | Node.js ≥ 24, ESM (`"type": "module"`) | Server, tests and scenarios run TypeScript **directly** through Node's built-in type stripping. No transpile step, no `tsx`. |
| Language | TypeScript 7, `strict`, `erasableSyntaxOnly` | Erasable syntax only: no `enum`, no `namespace`, no constructor parameter properties. Relative imports carry the `.ts` extension. Use `import type` for types (`verbatimModuleSyntax`). |
| Client | React 19 + React Router 8 (declarative `<Routes>`), built with Vite 8 | Plain CSS in `src/client/styles.css`; no CSS framework, no state library. |
| HTTP | `node:http` with a small router (`src/server/http/router.ts`) | JSON API under `/api`. The same server serves the client. WebSocket (added by t04) must attach to this server's `upgrade` event and reuse the session cookie. |
| Static files | `sirv` (production), Vite middleware (`npm run dev`) | One port in both modes. |
| Database | SQLite via built-in `node:sqlite` (`DatabaseSync`) | Synchronous API. The ExperimentalWarning on Node 24 is expected. |
| Tests | Node's built-in test runner (`node --test`) | `test/**/*.test.ts`. |

No dependency may need a compiler at install time. npm scripts must be cross-platform (no shell-only syntax; pass options as CLI flags, not `VAR=x cmd`).

## Layout

```
index.html                 Vite entry (links the web app manifest)
public/                    Static assets copied as-is (manifest.webmanifest, icons/)
src/shared/                Code used by both server and client — no Node or DOM APIs
  domain.ts                Vocabulary: categories, regions, districts, genders, login providers (+ Korean labels)
  api.ts                   JSON shapes of API requests/responses
  time.ts                  Asia/Seoul display helpers
src/server/
  main.ts                  Process entry: loads .env, reads config, opens the DB, serves
  config.ts                PORT / HOST / DEMO_MODE / --dev / --lan
  context.ts               AppContext { db, clock, demoMode }; createIsolatedContext() for tests/scenarios
  db.ts                    openDatabase(), MIGRATIONS, transaction(), snapshotData()
  clock.ts                 Demo clock
  seed.ts                  Deterministic seed data
  policy.ts                Policy settings (POLICY) with their documented defaults
  http/                    router (access levels), errors, cookies, server, LAN addresses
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

Sessions are server-side rows in `sessions`, referenced by the `sid` cookie (HttpOnly, SameSite=Lax, not Secure because the LAN demo is plain HTTP).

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
