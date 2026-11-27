---
id: t10-live
loop_id: match-demo-resume-20261127
title: Live device and data - weather and sea data, camera QR, HTTPS mode, assembled check
kind: feature
review_requirements: [R2, R5, R7]
---
# Live device and data: weather and sea data, camera QR, HTTPS mode, assembled check

## Context and goal

The product is a demo of a group-matching platform for the 부울경 region. Weather still comes from a sample dataset and the venue QR code is typed in. This last task connects the remaining real things the owner asked to attempt — live weather and sea data and the phone's camera and GPS — while keeping every stand-in as a visible fallback, so the demo never breaks when a network or a permission is missing.

It is also the loop's integration task: it proves the assembled product installs, builds and passes every scenario.

## Requirements

- R1: Live weather and sea data: the weather briefing fetches the forecast for the venue's coordinates and meeting date — temperature, precipitation chance, wind speed, and wave height for the marine category — from a public data source that needs no account or key. Confirm the provider's current documentation and usage terms before relying on it and name it in the docs. A successful result is labeled "실시간 기상정보" with the provider and fetch time and cached for 30 minutes; a failure, timeout or missing field falls back to the sample dataset labeled "샘플 기상정보", with the reason recorded in the integration status. The weather client is injected; tests use recorded fixtures and failure injection and make no network call.
- R2: Camera QR scan: the check-in screen offers "QR 스캔" using the device camera to read the venue code. When the camera is unavailable, permission is denied or the context is not secure, the screen says so in Korean and the typed "현장 QR 코드 입력" remains. A scanned code with a device location is not labeled as a mock record.
- R3: HTTPS mode for phones (NFR-03): `npm run start:https` serves the built app over HTTPS with a self-signed certificate generated locally into a git-ignored directory, bound to all interfaces, printing `HTTPS https://<ip>:<port>` lines. A test starts it on a free port and gets 200 from `/api/health` over TLS with certificate verification disabled for that request only.
- R4: Integration status: the control panel's rows for 기상·해황, 위치 and 카메라 show 모의, 샘플 or 실제 for the current configuration with the last result and any fallback reason. `npm run check:live` also makes one real weather call and prints its outcome; it remains a manual aid that no automated check runs.
- R5: Live weather check: run `npm run check:live` once for the weather source (no key is needed) and record the truthful outcome in `docs/live-check.md` (date, provider, success or the error class). If the service cannot be reached, record exactly that and do not describe the integration as verified.
- R6: Scenario `live-data` exercises the weather client through fixtures and prints `FACT weather_success=live`, `FACT weather_failure=sample`, `FACT weather_cache=hit`, `FACT marine_wave_height=included`, `FACT ledger_consistent=true` and `SCENARIO live-data PASS`.
- R7: Documents: `docs/demo-guide.md`, `README.md` and `.env.example` are updated — the real-and-mock table reflects this task, and the guide explains how to open the HTTPS address on a phone, the browser's certificate warning and that the certificate is for the local demo only, and what each source label on screen means.
- R8: Assembled product: on the final tree, a clean `npm ci`, `npm run typecheck`, `npm test` and `npm run build` succeed, `.env` is ignored and untracked, and `npm run scenario -- all` passes every registered scenario, including the owner's eight (`offline-normal`, `online-normal`, `no-show`, `all-no-show`, `insufficient-people`, `escrow-failure`, `verification-reversal`, `meeting-cancelled`), `ai-integration`, `category-tour` and `live-data`, with the ledger consistent after each.

## Scope and constraints

- Read `README.md`, `docs/architecture.md` and `docs/demo-guide.md` first and follow their conventions. Back the existing weather source with the live implementation; the sample dataset remains the fallback and is not forked.
- Send the weather provider only venue coordinates and dates.
- Do not read, copy or print any `.env` file, and do not commit one. No automated check may need a key or the network beyond `npm ci`.
- The QR scanning library must be pure JavaScript or use a browser API, with no install-time compilation.
- All shared constraints apply. No deployment, tunnelling or publishing to an external host.

## Out of scope

- Changing the generative-AI integration.
- Real social login, a real payment gateway, a push service, a real video or voice service.
- Public deployment or a trusted certificate.

## Prerequisite inputs

- The accepted products of `t07-ai` (generative AI with its fallback, the integration status rows, `npm run check:live`, `docs/live-check.md`) and `t09-demo-kit` (presets, `docs/demo-guide.md`, the full scenario suite), and everything before them.
- From `t04-chat`: the sample weather dataset behind the weather briefing. From `t05-attendance`: the check-in screen with typed code entry and device or demo location sources. From `t01-foundation`: the LAN start script.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm ci --no-audit --no-fund`, `npm run typecheck`, `npm test` and `npm run build` exit 0 on the final tree (R8). The tests cover the weather client with fixtures, cache and failure injection (R1), the HTTPS start (R3) and the status rows (R4).
- `git check-ignore -q .env` exits 0 and `git ls-files --error-unmatch .env` exits 1 (R8).
- `npm run scenario -- live-data` prints the FACT lines above and `SCENARIO live-data PASS` (R1, R6).
- `npm run scenario -- all` prints a PASS line for each of the owner's eight scenarios, `ai-integration`, `category-tour` and `live-data`, and `SCENARIOS ALL PASS` (R8).

Review:

- R2: the scan flow and each failure message behave as described, and the typed entry always remains.
- R5: `docs/live-check.md` states a truthful outcome of one real weather call.
- R7: the documents match the product, and following them opens the HTTPS address.

## Deliverable and cleanup

Keep the live weather client with its fallback, the scan UI, the HTTPS start script, the status rows, tests, the scenario and the updated documents. Leave no certificate, database file, build output or `.env` in the commit.
