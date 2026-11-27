---
id: t05-attendance
loop_id: match-demo-resume-20261127
title: Attendance - offline GPS and QR check-in, online session presence, immediate return
kind: feature
review_requirements: [R1, R9]
---
# Attendance: offline GPS and QR check-in, online session presence, immediate return

## Context and goal

The product is a demo of a group-matching platform for the 부울경 region. Members of a confirmed meeting have tokens in escrow. Proving attendance returns those tokens at once (owner requirements FR-08 and the "100% 즉시 환불" part of FR-09).

Offline attendance needs both a location inside the venue radius and the venue's QR code. Online attendance is measured from join and leave records of an in-app session room; this stands in for a real video or voice service and is labeled as a mock. Because a presenter cannot stand at a seeded venue, the demo control panel can set a user's location and act for virtual members; such records are labeled "모의 출석 기록".

This task ends at "verified" or "출석 미확인". What happens to a member who is not verified is the next task.

## Requirements

- R1: Meeting screen for a confirmed meeting: schedule, venue name, address and district (offline) or session entry (online), the check-in window with a countdown driven by the demo clock, and my status per factor (위치 인증, QR 인증) or my accumulated presence (online). Other members' rows show status only.
- R2: Offline check-in (FR-08): inside the check-in window (from 30 minutes before start to 15 minutes after start, a setting) a member may submit a location and a QR code, in either order. The location passes when its great-circle distance to the venue is at most the radius setting (200 m); the code passes when it equals the meeting's check-in code. A submission outside the window is rejected with the reason and changes nothing. Every attempt is recorded with time, factor, result, source and, for location, the distance. The member becomes `verified` only when both factors have passed; one passed factor leaves the status `pending`.
- R3: Location and code sources: the 위치 인증 button uses the browser's geolocation when it is available and permitted (source `device`, shown as "기기 위치"), and otherwise explains why it cannot and offers the demo location when one is set. The code is typed into a "현장 QR 코드 입력" field. A record whose location came from the control panel or whose code was typed is shown as "모의 출석 기록".
- R4: Online attendance (FR-08): an online meeting has an in-app session room labeled "모의 세션" with 입장 and 퇴장 actions. The server records each join and leave with the demo clock; presence is the total of joined time inside the scheduled meeting time. The member becomes `verified` when presence reaches 50% of the scheduled duration (a setting). Opening the page without joining counts for nothing, and a member below the threshold stays `pending` (tested).
- R5: Immediate return (FR-09): the moment a member becomes `verified`, their escrow for that meeting is released to their available balance through the ledger, exactly once however many times verification is re-evaluated (idempotency key derived from meeting and member). The wallet history shows 반환 and the member receives an `escrow_returned` notification.
- R6: Closing the window: when the offline check-in window ends, or an online meeting's scheduled time ends, each member who is not `verified` becomes `unverified` (shown as "출석 미확인", with a sentence that the result is not final). This runs as a clock-driven job and also right after the demo clock is advanced. Their escrow stays held. Nothing further happens to them in this task.
- R7: Authorization and privacy: a member can check in only for themselves and only for a meeting they belong to (403 otherwise). Check-in coordinates and distances are visible to that member and to the demo operator only; other members see status alone (tested on payload keys).
- R8: Control panel additions (demo mode only): 현장 QR — shows the selected meeting's QR image and its code text, standing in for a code posted at the venue; 위치 지정 — set a user's demo location to the venue, to about 1 km away, or to typed coordinates; 가상 참가자 출석 처리 — mark chosen members verified with a "모의 출석 기록"; clock shortcuts to the check-in start, the meeting start and the meeting end of the selected meeting.
- R9: The meeting screen, session room and the control-panel additions work at 360 px and on a PC with no horizontal scroll or clipped control; the labels "기기 위치", "모의 출석 기록" and "모의 세션" appear where those sources are used.
- R10: Scenarios, each ending with a ledger check and `FACT ledger_consistent=true`:
  - `offline-normal`: A, B, C, D in a confirmed futsal meeting (20 tokens each, 6 escrowed). A check-in before the window is rejected; a member with only the location passed is still pending; then all four pass both factors. Prints `FACT early_checkin=rejected_outside_window`, `FACT location_only_status=pending`, `FACT attendance=verified,verified,verified,verified`, `FACT balances=20,20,20,20`, `FACT escrow=0,0,0,0`, `FACT return_entries=4`.
  - `online-normal`: A, B, C, D in a confirmed `online-study` meeting. Each joins at the start; before the threshold the status is pending; after 60% of the duration all are verified. Prints `FACT below_threshold_status=pending`, `FACT attendance=verified,verified,verified,verified`, `FACT balances=20,20,20,20`, `FACT escrow=0,0,0,0`.

## Scope and constraints

- Read `README.md` and `docs/architecture.md` first and follow their conventions. Use the ledger's `release` primitive for returns and the notification service from the chat task for `escrow_returned`. Document the attendance settings and the clock-driven job in `docs/architecture.md`.
- Generating the QR image needs a small pure-JavaScript library; scanning with the camera is not part of this task.
- The check-in code is random per meeting and is never included in member-facing payloads before a member submits it.
- All shared constraints apply, in particular the attendance statuses, mock labels, the demo clock and authorization.

## Out of scope

- Objections, the confirmation window, no-show confirmation, forfeiture, rewards, penalties, corrections and cancellations (next task).
- Camera QR scanning, HTTPS mode and any real video or voice service.

## Prerequisite inputs

- The accepted product of `t04-chat`: confirmed meetings with members, time and (offline) venue coordinates; the notification service; the chat room screen from which the meeting screen is reachable.
- From earlier tasks: ledger primitives and `verifyLedger`, demo clock and control panel, sessions and authorization, the job queue, scenario runner.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm run typecheck` and `npm run build` exit 0 (R1, R3, R8, R9 compile).
- `npm test` exits 0 with tests for the window, distance and code rules and attempt records (R2), source labeling (R3), presence accounting and the threshold (R4), the exactly-once return and its notification (R5), the closing job and its trigger on clock advance (R6), authorization and payload privacy (R7) and the control-panel actions with the demo-mode guard (R8).
- `npm run scenario -- offline-normal` and `-- online-normal` print the FACT lines above and their PASS line (R2, R4, R5, R10).
- `npm run scenario -- all` prints `SCENARIOS ALL PASS` (R10).

Review:

- R1, R9: the meeting screen and session room match the description, show the countdown and per-factor status, carry the source labels, and have no horizontal scroll or clipped control at 360 px.

## Deliverable and cleanup

Keep the attendance module, the session room, the meeting screen, the control-panel additions, tests, scenarios and architecture notes. Leave no database file or build output in the commit.
