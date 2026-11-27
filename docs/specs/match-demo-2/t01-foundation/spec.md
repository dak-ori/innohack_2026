---
id: t01-foundation
loop_id: match-demo-2
title: Foundation - app shell, demo accounts, seed data, control panel
kind: feature
review_requirements: [R6, R10]
---
# Foundation: app shell, demo accounts, seed data, control panel

## Context and goal

The repository holds only `README.md`. This task creates the skeleton every later task extends: a demo-ready, Korean, responsive web app for an AI-based group-matching platform in the Busan–Ulsan–Gyeongnam (부울경) region. The owner presents it tomorrow morning on a laptop and a phone, switching between seeded virtual users from a demo control panel.

After this task a presenter can start the app, log in through a mock social login as a seeded user, edit a profile, open the control panel to switch users, move the demo clock and reset the data, on both a 360 px phone and a PC.

Later tasks add tokens, matching, chat, attendance, settlement and ratings. Do not build them here; do make the conventions they need obvious and documented.

## Requirements

- R1: A fresh clone works with only Node 24+ installed: `npm ci`, `npm run typecheck`, `npm test` and `npm run build` succeed offline on Windows and POSIX. `package.json` is the single root package, declares `engines.node` >= 24 and the scripts `dev`, `start`, `start:lan`, `build`, `typecheck`, `test` and `scenario`. `npm run dev` starts the app for development; `npm start` serves the built client and the API from one port (`PORT`, with a documented default).
- R2: Server and database foundation: a Node HTTP server exposes the API under `/api`; SQLite is used through `node:sqlite`; the schema is applied automatically at boot; the database file lives in a git-ignored directory; a transaction helper commits all writes or rolls all back (a test throws inside it and proves nothing was written). `GET /api/health` returns ok with the demo-mode flag and the current demo time.
- R3: Demo clock: one server-side clock abstraction supplies "now" to all code; it can be advanced and set through the control-panel API, keeps its offset across requests and restarts, and returns to real time on reset. A test proves advancing it changes the time the API reports.
- R4: Seed data: a deterministic seed creates at least 60 virtual users covering all five categories (`futsal`, `running`, `surfing`, `boardgame`, `online-study`), the three regions (부산, 울산, 경남) and at least 12 districts (구·군), with varied birth years, genders and skill levels 1–4, plus at least 8 featured demo personas. Loading the seed twice yields the same data, and reset restores exactly the seed state.
- R5: Mock social login and profile (FR-01): the login screen shows 카카오, 네이버 and 구글 buttons, each visibly labeled "모의 로그인", leading to a demo-persona picker; choosing a persona creates a server-side session; logout ends it. The profile screen shows and edits 닉네임, 출생연도, 성별, 주 활동 권역 (부산·울산·경남) and 구·군, with validation errors shown in Korean. A user can read and update only their own profile: a request against another user's profile is rejected with 403 (tested), and unauthenticated API calls get 401.
- R6: Responsive Korean app shell: navigation to 홈, 매칭, 채팅, 지갑 and 프로필 (a bottom tab bar on narrow screens, side or top navigation on wide ones); screens that later tasks fill show a plain "준비 중" state; a "데모 모드" badge is visible on every screen. At 360 px, 768 px and 1280 px widths no screen scrolls horizontally and no control is clipped or overlapped; touch targets are at least 44 px.
- R7: The client ships a web app manifest (name, icons, `display: standalone`, theme color) linked from the HTML entry, so the app can be added to a phone's home screen. A test asserts the manifest is linked and valid JSON with those fields.
- R8: Demo control panel v1 at `/demo`: 사용자 전환 (log in as any seeded user in one tap, with search), 초기화 (reset to the seed after a confirmation), 시간 넘기기 (advance the demo clock by a chosen amount and show the current demo time). Its API endpoints are refused with 403 when `DEMO_MODE` is off (tested); `DEMO_MODE` defaults to on.
- R9: Scenario runner per the shared contract: `npm run scenario -- <id>`, `-- all`, `-- list`. Register the scenario `smoke`: on a fresh isolated database it loads the seed, logs in as a featured persona through the service layer, updates the profile, advances the clock, resets, and asserts each step. It prints `FACT users=<n>` with n >= 60, `FACT categories=5`, `FACT regions=3`, `FACT reset_restored=true` and `SCENARIO smoke PASS`. `-- all` ends with `SCENARIOS ALL PASS (1/1)`.
- R10: Repository hygiene and documentation: `.gitignore` covers `node_modules`, build output, database files and `.env`; `.env.example` lists `OPENAI_API_KEY`, `OPENAI_MODEL`, `PORT`, `HOST` and `DEMO_MODE` with empty or default values and no secret; the app loads `.env` at startup when it exists. `README.md` (Korean) explains install, run, test, scenarios, the control panel and which parts are mock. `docs/architecture.md` describes the layout and the conventions later workers must follow: adding an API route with authorization, a screen, a test, a scenario, using the clock and the transaction helper, and the UI building blocks.
- R11: Phone access on the same network, from the first task: the server binds to the address in `HOST` (default localhost); `npm run start:lan` starts the built app bound to all interfaces and prints each reachable address as a line `LAN http://<ip>:<port>`. A test starts the server bound to all interfaces on a free port and gets 200 from `/api/health`. `README.md` explains opening that address on a phone on the same Wi-Fi, and that device GPS and camera need a secure context, which plain LAN HTTP is not.
- R12: `.env` protection: `.env` is ignored by Git and not tracked — `git check-ignore -q .env` exits 0 and `git ls-files --error-unmatch .env` exits 1.

## Scope and constraints

- You choose the concrete libraries within the shared engineering constraints (single root package, Node 24+, TypeScript, React with Vite, Node HTTP server, `node:sqlite`, no install-time compilation, cross-platform scripts). Pick a server-side test runner that can import `node:sqlite`; Node's built-in test runner is known to work on Node 24.
- `node:sqlite` prints an ExperimentalWarning on Node 24; that is acceptable.
- Tests and the scenario use an isolated in-memory or temporary database and leave the worktree clean.
- Keep the design small: no ORM is required, no state-management framework unless the shell needs it.
- All shared constraints apply, in particular: Korean UI, the "데모 모드" badge and mock labels, the demo clock rule, authorization on every API, and the secret rules.

## Out of scope

- Tokens, matching, chat, attendance, settlement, ratings and any AI or weather call.
- Real OAuth with Kakao, Naver or Google.
- Deployment to any external host, HTTPS mode, service workers and offline support.

## Prerequisite inputs

- The repository at the loop baseline: only `README.md`.
- Node.js 24.14 and npm 11 are installed on the machine that runs the checks.
- No predecessor task.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm ci --no-audit --no-fund` exits 0 (R1).
- `npm run typecheck` exits 0 (R1).
- `npm test` exits 0 and includes tests for the transaction rollback and health endpoint (R2), the clock (R3), seed determinism, coverage and reset (R4), login, profile validation and the 401/403 cases (R5), the manifest (R7) and the demo-mode guard (R8).
- `npm run build` exits 0 (R1).
- `npm run scenario -- smoke` prints `FACT categories=5`, `FACT regions=3`, `FACT reset_restored=true` and `SCENARIO smoke PASS` (R4, R9).
- `npm run scenario -- list` prints `smoke`; `npm run scenario -- all` prints `SCENARIOS ALL PASS (1/1)` (R9).
- The LAN start test is part of `npm test` (R11).
- `git check-ignore -q .env` exits 0 and `git ls-files --error-unmatch .env` exits 1 (R12).

Review:

- R6: open every screen at 360, 768 and 1280 px (a browser tool, or reading the layout code when none is available) and confirm no horizontal scroll, no clipped control, the navigation switch, the "데모 모드" badge and Korean text throughout.
- R10: `README.md` and `docs/architecture.md` match what the code does, every documented command works, and no secret value appears in any committed file.

## Deliverable and cleanup

Keep: the application source, `package.json` and `package-lock.json`, `.gitignore`, `.env.example`, `README.md`, `docs/architecture.md`, tests and the scenario runner. Remove scaffolding leftovers (sample components, unused assets, template READMEs). Leave no database file, build output or `.env` in the commit.
