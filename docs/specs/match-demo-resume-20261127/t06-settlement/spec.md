---
id: t06-settlement
loop_id: match-demo-resume-20261127
title: Settlement - unverified attendance, objections, no-show settlement, corrections, cancellations
kind: feature
review_requirements: [R10]
---
# Settlement: unverified attendance, objections, no-show settlement, corrections, cancellations

## Context and goal

The product is a demo of a group-matching platform for the 부울경 region. Members of a confirmed meeting have 6 tokens in escrow. Verified attendees already got theirs back. This task decides what happens to everyone else (owner requirement FR-09) and keeps the token ledger exact while doing it (NFR-01).

The owner's rules:

- A missing check-in is not a no-show yet. It is "출석 미확인" until a confirmation window ends, and the member may object.
- An ordinary no-show forfeits the escrow; it is split equally among the attendees as a reward, and the no-show loses manner points.
- If every member is a no-show, tokens are returned and only the penalty applies.
- A cancelled meeting, a verification outage and a venue that cannot be secured return everything with no penalty.
- A ruling that is later corrected restores the penalty; tokens are restored automatically only while the attendees still hold the reward.

Two things are deliberately left undecided by the owner and must not be invented here: where forfeited tokens that cannot be split equally finally go, and who pays when a correction comes after a reward was spent. The first is only recorded in the "미배분" account; the second is shown as needing manual handling.

## Requirements

- R1: Objection: a member whose status is `unverified` can file one objection (text up to 500 characters) before the confirmation window ends (24 hours after the meeting's scheduled end, a setting); the status becomes `objection_pending`. Verified attendees of the same meeting can each add one "함께 있었어요" confirmation to it. Confirmations are shown to the operator as evidence and never change the status by themselves (tested).
- R2: Operator ruling (demo control panel, standing in for an operator): approving an objection makes the member `verified` and returns their escrow with no penalty; rejecting it makes the member `no_show`. A ruling is recorded with time and note.
- R3: Window expiry: when the confirmation window ends, every member still `unverified` becomes `no_show`. A member in `objection_pending` waits for a ruling and is never confirmed by time alone. This runs as a clock-driven job and right after the demo clock is advanced.
- R4: Settlement: once no member of a meeting is `pending`, `unverified` or `objection_pending`, the meeting is settled exactly once. With at least one verified attendee: each no-show's escrow is forfeited into the meeting pool, the pool is split equally among the verified attendees as `reward` using integer division, and any remainder is recorded in the "미배분" account as `unallocated`. With no verified attendee: every member's escrow is released back to them. In both cases each no-show receives a penalty and the meeting becomes `settled`. Running settlement again, or twice at the same time, changes nothing (tested).
- R5: Penalty records, kept apart from peer ratings: user, meeting, reason `no_show`, points (0.5, a setting), status `active` or `reversed`, timestamps. A function returns a user's effective manner rating as the base rating (3.0 until ratings exist) minus the sum of active penalty points, clamped to 1.0–5.0; matching uses this function. The profile shows each penalty with its reason and status.
- R6: Correction after settlement: the operator can correct a settled `no_show` to `verified`. The penalty always becomes `reversed`. Tokens are restored with compensating `correction` entries — each attendee's share of that member's forfeited tokens and any "미배분" remainder are taken back and the member's escrow is returned — only when every affected balance can cover its part. Otherwise no token moves, the meeting shows "토큰 미반환 <n> — 수동 처리 필요" for that member, and the correction is never displayed as complete. In the all-no-show case, where tokens were already returned, only the penalty is reversed. A correction applies once (tested), and no balance is ever negative.
- R7: Cancellation: the operator can cancel a confirmed, unsettled meeting with a reason (기상 악화, 인증 장애, 장소 이용 불가, 기타). All escrow still held is released, no penalty is created, the meeting becomes `cancelled` and its room shows a notice. For 장소 이용 불가 the system first assigns the next feasible sample venue and announces the change in the room, and cancels only when none fits every member's consented travel range and cost cap.
- R8: Member cancellation: until 24 hours before start (a setting) a member can cancel their participation; their escrow is released, no penalty applies and they leave the room. If the remaining members fall below any remaining member's minimum group size, the meeting is cancelled as in R7. After the deadline the action is unavailable and the screen explains the no-show terms.
- R9: Notifications through the existing service: `no_show_confirmed`, `reward_paid`, `penalty_applied`, `ruling_corrected`, `meeting_cancelled` and `venue_changed`, each to the members it concerns. The wallet's refundable amount subtracts forfeited tokens as defined in the ledger rules.
- R10: Screens: the meeting screen shows each member's attendance status in Korean (출석 확인, 출석 미확인, 이의 접수, 노쇼 확정), the confirmation window countdown, the objection form and the confirmation button, the member cancel action with its deadline, and after settlement a summary of what each token did, including any 미배분 amount with the note "배분 정책 미정". The control panel adds 운영자 판정 (pending objections with their evidence; approve, reject, correct), 모임 취소 with the reason list, 노쇼 만들기 (leave chosen virtual members unverified and move the clock past the check-in window) and a clock shortcut past the confirmation window. All of it works at 360 px and on a PC.
- R11: Scenarios with fixture users who each start with 20 tokens and have 6 escrowed in one confirmed futsal meeting, each ending with a ledger check and `FACT ledger_consistent=true`:
  - `no-show` (A, B, C, D): A, B, C verify; D does not; the confirmation window passes with no objection. Forfeited 6, three attendees, 2 each. Prints `FACT before_window_end=unverified`, `FACT attendance=verified,verified,verified,no_show`, `FACT balances=22,22,22,14`, `FACT unallocated=0`, `FACT manner=3.0,3.0,3.0,2.5`, `FACT meeting_status=settled`, `FACT resettle=noop`.
  - `all-no-show` (A, B, C, D): nobody verifies; the window passes. Prints `FACT attendance=no_show,no_show,no_show,no_show`, `FACT balances=20,20,20,20`, `FACT unallocated=0`, `FACT manner=2.5,2.5,2.5,2.5`, `FACT meeting_status=settled`.
  - `verification-reversal` (A, B, C, D): A, B, C verify; D passes the location but not the code, the window passes, the meeting settles, then the operator corrects D to verified while the attendees still hold the reward. Prints `FACT after_settlement=22,22,22,14`, `FACT after_correction=20,20,20,20`, `FACT unallocated=0`, `FACT manner=3.0,3.0,3.0,3.0`, `FACT penalty_status=reversed`, `FACT attendance=verified,verified,verified,verified`, `FACT recorrect=noop`.
  - `meeting-cancelled` (A, B, C, D): the operator cancels the confirmed meeting for 기상 악화 before it starts. Prints `FACT meeting_status=cancelled`, `FACT balances=20,20,20,20`, `FACT escrow=0,0,0,0`, `FACT penalties=0`, `FACT manner=3.0,3.0,3.0,3.0`.
  - `objection-approved` (A, B, C, D): D is unverified, objects inside the window, A confirms, the operator approves. Prints `FACT after_confirmation_only=objection_pending`, `FACT attendance=verified,verified,verified,verified`, `FACT balances=20,20,20,20`, `FACT penalties=0`.
  - `uneven-split` (A, B, C, D, E in a five-member meeting): A, B, C, D verify; E is a confirmed no-show. Forfeited 6, four attendees, 1 each, remainder 2. Prints `FACT balances=21,21,21,21,14`, `FACT unallocated=2`, `FACT meeting_status=settled`.
  - `correction-after-spend` (A, B, C, D): as `no-show`, then A moves tokens out so that A's available balance is below A's 2-token share, and the operator corrects D. Prints `FACT penalty_status=reversed`, `FACT tokens_restored=false`, `FACT unreturned=6`, `FACT manual_handling=required`, `FACT negative_balances=0`.

## Scope and constraints

- Read `README.md` and `docs/architecture.md` first and follow their conventions. Move tokens only through the ledger primitives (`release`, `forfeit`, `reward`, `unallocated`, `correction`) with idempotency keys derived from meeting and member; never write balances directly. Document the settlement state machine and the settings in `docs/architecture.md`.
- Settlement of one meeting runs inside one database transaction.
- Do not add any rule that spends, redistributes or absorbs the "미배분" balance, and no account may go negative to cover a shortfall.
- All shared constraints apply, in particular token integrity, the attendance and meeting statuses, the demo clock and authorization (only the member may object or cancel for themselves; operator actions need demo mode).

## Out of scope

- Peer ratings and their effect on matching (a later task); this task only supplies the effective-manner function with penalties.
- One-tap scenario presets and the demo guide.
- Paying venue fees, deciding the final destination of 미배분 tokens, or resolving a manual-handling case.

## Prerequisite inputs

- The accepted product of `t05-attendance`: attendance statuses `pending`, `verified` and `unverified`, the closing job, immediate return on verification, check-in attempt records, the meeting screen and the control-panel attendance tools.
- From earlier tasks: ledger primitives including the all-or-nothing `correction` and `verifyLedger`; matching with venue alternatives and each member's consented ranges; chat rooms and the notification service; demo clock, job queue, scenario runner.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm run typecheck` and `npm run build` exit 0 (R10 compiles).
- `npm test` exits 0 with tests for objections and evidence-only confirmations (R1), both rulings (R2), expiry and the waiting objection (R3), both settlement branches, uneven remainders, the repeated and concurrent settlement (R4), penalties and the effective-manner function (R5), correction with tokens restored, correction refused for tokens with the manual-handling state, the all-no-show correction and the repeat (R6), operator cancellation and venue reassignment (R7), member cancellation before and after the deadline and the below-minimum case (R8) and notifications and the refundable amount (R9).
- `npm run scenario -- no-show`, `-- all-no-show`, `-- verification-reversal`, `-- meeting-cancelled`, `-- objection-approved`, `-- uneven-split` and `-- correction-after-spend` print the FACT lines above and their PASS line (R1–R7, R11).
- `npm run scenario -- all` prints `SCENARIOS ALL PASS` (R11).

Review:

- R10: the meeting screen and control-panel additions match the description, use the Korean status names, show the 미배분 note and the manual-handling state, and have no horizontal scroll or clipped control at 360 px.

## Deliverable and cleanup

Keep the settlement, objection, penalty and cancellation modules, the screens, tests, scenarios and architecture notes. Leave no database file or build output in the commit.
