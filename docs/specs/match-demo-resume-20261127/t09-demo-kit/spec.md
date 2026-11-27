---
id: t09-demo-kit
loop_id: match-demo-resume-20261127
title: Demo kit - one-tap scenario presets, full scenario suite, demo guide
kind: feature
review_requirements: [R5, R6, R7, R8]
---
# Demo kit: one-tap scenario presets, full scenario suite, demo guide

## Context and goal

The product is a demo of a group-matching platform for the 부울경 region, presented tomorrow morning by one person on a laptop and a phone. Every core feature exists; what is missing is the ability to show it quickly and repeatedly: jumping to the start of any of the owner's eight scenarios, knowing what to tap next, and replaying after a reset.

The owner's eight scenarios and their scenario-runner ids:

1. 오프라인 정상 참석 — `offline-normal`
2. 온라인 정상 참석 — `online-normal`
3. 노쇼 발생 (몰수, 참석자 보상, 감점) — `no-show`
4. 전원 노쇼 (반환, 감점) — `all-no-show`
5. 조건 불일치·인원 부족 — `insufficient-people`
6. 잔액 부족·예치 실패 — `escrow-failure`
7. 인증 실패 후 판정 정정 (감점 복구) — `verification-reversal`
8. 모임 취소 (반환, 감점 없음) — `meeting-cancelled`

This task also audits the whole app for the owner's two cross-cutting promises: it is responsive on phone and PC, and every mocked part says it is a mock.

A generative-AI task runs before this one but is not a prerequisite: its code may or may not be present in your starting tree. Describe and label what is actually there.

## Requirements

- R1: Scenario presets: the control panel lists the eight scenarios above by their Korean titles. Loading one resets the data to the seed, prepares the starting state with featured personas (for example a confirmed meeting at the start of its check-in window), logs the presenter in as the first persona, and shows that scenario's ordered step list (who taps what, including the control-panel actions such as 사용자 전환, 위치 지정, 노쇼 만들기 or 시간 넘기기). A preset can be loaded again at any time. An automated test loads each preset through the service layer and asserts its starting state.
- R2: Full scenario suite: `npm run scenario -- all` runs every registered scenario, including the eight ids above, each still printing the FACT values defined when it was introduced, and ends with `SCENARIOS ALL PASS (<n>/<n>)`.
- R3: Category variety: the scenario `category-tour` takes fixture users through a complete normal flow — register, match, escrow, room, attendance, return — once in each of the five categories. It prints `FACT completed=futsal,running,surfing,boardgame,online-study`, `FACT marine_briefing=wave_height_included` (the surfing room's weather message includes wave height), `FACT ledger_consistent=true` and `SCENARIO category-tour PASS`. The browsable seed likewise lets a featured persona be matched in each category.
- R4: Next-action card (NFR-05): 홈 shows one primary "다음 할 일" card derived from the user's state, leading in one tap to the right screen: top up when the balance is below the escrow amount, enter conditions when there is no request, see the waiting reason when waiting, open the room when matched, check in when the window is open, object when unverified, rate when settled and unrated. A pure function maps state to action and is tested for each of these states.
- R5: State-aware real-and-mock table: the guide's table of what is real and what is mock is derived from the repository as it is — in particular, generative AI is listed as real (with its "AI 생성" label and the result recorded in `docs/live-check.md`) only if that integration is present, and otherwise as prepared sentences.
- R6: Responsive audit: every screen and dialog, including the control panel, is checked at 360 px, 768 px and 1280 px and fixed where needed: no horizontal scroll, no clipped or overlapping control, inputs not hidden behind fixed bars, touch targets at least 44 px, readable tables on narrow screens.
- R7: Mock-label audit: the "데모 모드" badge is on every screen, and every mocked result carries its specific label where it appears: "모의 로그인", "모의 충전", "모의 환불", "샘플 이동시간", "샘플 시설", "모의 출석 기록", "모의 세션", "샘플 기상정보", "준비된 문장", "앱 안 알림(모의 푸시)". Missing labels are added. Nothing in the UI or the documents calls a mock a real integration.
- R8: Demo guide: `docs/demo-guide.md` in Korean, linked from `README.md`, with setup (install, start, open on PC and on a phone through the LAN address), the real-and-mock table, the eight scenarios step by step with the expected result of each (balances, statuses, messages), how to reset and replay, a five-minute suggested running order, and troubleshooting. Every step it describes works as written.

## Scope and constraints

- Read `README.md` and `docs/architecture.md` first and follow their conventions. Presets set state through the same services the app uses, never by writing rows that the services would not produce.
- Fix responsive and labeling defects where they are; do not restyle screens that already meet the requirements.
- All shared constraints apply. No deployment, tunnelling or publishing to an external host.

## Out of scope

- Live weather or sea data, camera QR scanning and HTTPS mode (the last task).
- Building or changing the generative-AI integration.
- New product features beyond the next-action card.
- Slide decks or pitch material.

## Prerequisite inputs

- The accepted product of `t08-ratings`: all core features from login to rating, the LAN start from the foundation task, and the registered scenarios `smoke`, `token-ledger`, `match-basic`, `insufficient-people`, `escrow-failure`, `chat-access`, `offline-normal`, `online-normal`, `no-show`, `all-no-show`, `verification-reversal`, `meeting-cancelled`, `objection-approved`, `uneven-split`, `correction-after-spend` and `rating-feedback` (and `ai-integration` when the AI task landed).
- The control panel with 사용자 전환, 초기화, 시간 넘기기 and its shortcuts, 장부 검증, 현장 QR, 위치 지정, 가상 참가자 출석 처리, 노쇼 만들기, 운영자 판정 and 모임 취소.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm run typecheck` and `npm run build` exit 0 (R1, R4 compile).
- `npm test` exits 0 with tests for each preset's starting state (R1) and the state-to-action mapping (R4).
- `npm run scenario -- category-tour` prints its FACT lines and `SCENARIO category-tour PASS` (R3).
- `npm run scenario -- all` prints a PASS line for each of the eight owner scenarios and for `category-tour`, and `SCENARIOS ALL PASS` (R2, R3).

Review:

- R5: the table matches what is in the repository, checked against the code and `docs/live-check.md` when present.
- R6: walk every screen at the three widths and confirm the listed properties; record what was fixed.
- R7: list each mocked result and where its label appears; confirm the badge on every screen and the wording of the documents.
- R8: follow the guide's setup and at least scenarios 1, 3 and 7 exactly as written and confirm the stated results.

## Deliverable and cleanup

Keep the presets, the next-action card, `docs/demo-guide.md`, the README link, tests and the new scenario. Leave no database file or build output in the commit.
