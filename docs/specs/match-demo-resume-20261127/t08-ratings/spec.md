---
id: t08-ratings
loop_id: match-demo-resume-20261127
title: Ratings - mutual evaluation, rating-derived matching inputs, attendance history
kind: feature
review_requirements: [R6]
---
# Ratings: mutual evaluation, rating-derived matching inputs, attendance history

## Context and goal

The product is a demo of a group-matching platform for the 부울경 region. After a meeting, attendees rate each other, and the accumulated ratings change who is grouped with whom next time (owner requirement FR-10). This closes the loop the demo tells: meet, rate, and get better matches.

Attendance facts and no-show penalties already exist and stay separate from peer ratings; this task adds the ratings and feeds both into matching.

## Requirements

- R1: Rating input (FR-10): after a meeting is `settled`, each verified attendee can rate each other verified attendee once, within 7 days of the meeting's scheduled end (a setting): 매너 (1–5), 시간 엄수 (1–5) and 실력 적합도 (신청 수준보다 낮음 / 적절 / 높음, stored as −1, 0, +1). A member who was a no-show, a non-member, a rating of oneself, a second rating of the same person for the same meeting, and a rating after the window are each rejected with a specific Korean message (403 or 409 as appropriate, tested).
- R2: Aggregates per user: average 매너, average 시간 엄수, average 실력 적합도 and the number of ratings received. The base manner rating is the 매너 average, or 3.0 while no rating exists. The effective manner rating is the base minus active no-show penalty points, clamped to 1.0–5.0 (the existing penalty function now uses the real base). The effective skill is the declared level plus the 실력 적합도 average clamped to −1…+1.
- R3: Matching uses the ratings automatically: the matching score's manner term uses the effective manner rating, a punctuality term uses the 시간 엄수 average (3.0 until rated), and skill closeness and the 숙련도 hard condition use the effective skill. The weights stay in the single settings object. No manual step is needed between a rating and its effect on the next matching run (tested).
- R4: Behavior change is observable: with fixture users competing for the last seat of a group and otherwise identical, the one with the higher effective manner rating is chosen even when registered later; after new ratings reverse their order, the next identical matching run chooses the other (tested and shown by the scenario).
- R5: Attendance history, separate from ratings: each user's counts of 참석 and 노쇼, and the list of penalties with reason and status (적용 / 복구). Only the user sees their own penalty list; other members see the 매너 평점, 시간 엄수 average and attendance counts.
- R6: Screens: after settlement the meeting screen offers "평가 남기기" with one compact form per co-attendee, usable in a few taps at 360 px; an `rating_requested` notification points to it. The profile shows 매너 평점, 시간 엄수, 받은 평가 수, 참석·노쇼 counts and the penalty list. The group view in 매칭 shows each member's 매너 평점 and attendance counts.
- R7: Scenario `rating-feedback`: fixture users A, B, C seek a fourth futsal member (size 4–4); P and Q are identical candidates except that P holds higher ratings from an earlier fixture meeting and registers after Q. Round one picks P. The meeting completes and A, B, C give P low manner ratings; the scenario also shows that a duplicate rating and a rating submitted by a no-show member of another fixture meeting are rejected. Round two, with the same requests registered again, picks Q. Prints `FACT first_pick=P`, `FACT second_pick=Q`, `FACT duplicate_rating=rejected`, `FACT noshow_rating=rejected`, `FACT ledger_consistent=true` and `SCENARIO rating-feedback PASS`. `npm run scenario -- all` still passes, including every earlier scenario with its original FACT values.

## Scope and constraints

- Read `README.md` and `docs/architecture.md` first and follow their conventions. Extend the existing matching settings and effective-manner function instead of adding parallel ones. Document the rating terms in `docs/architecture.md`.
- Earlier scenarios use users without ratings, so their expected numbers (for example manner 3.0 and 2.5) must remain exactly as they were.
- A generative-AI task runs before this one but is not a prerequisite: its code may or may not be present in your starting tree. Do not depend on it and do not remove it.
- Ratings never move tokens.
- All shared constraints apply, in particular authorization and the demo clock for the rating window.

## Out of scope

- Free-text reviews, reporting or blocking users, public rankings.
- Self-tuning of the matching weights.
- One-tap scenario presets and the demo guide (a later task).

## Prerequisite inputs

- The accepted product of `t06-settlement`: `settled` meetings with final attendance statuses, penalty records with `active` and `reversed` status, the effective-manner function used by matching, the notification service and the meeting screen.
- From earlier tasks: the matching engine with its settings object and deterministic ordering, seeded users, scenario runner.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm run typecheck` and `npm run build` exit 0 (R6 compiles).
- `npm test` exits 0 with tests for every accepted and rejected rating case (R1), the aggregates and both effective values including clamping and penalties (R2), the matching terms reading them with no manual step (R3), the reversed choice (R4) and the history and its visibility rules (R5).
- `npm run scenario -- rating-feedback` prints the FACT lines above and `SCENARIO rating-feedback PASS` (R1, R3, R4, R7).
- `npm run scenario -- all` prints `SCENARIOS ALL PASS` (R7).

Review:

- R6: the rating form, profile and group view match the description, need few taps on a phone, and have no horizontal scroll or clipped control at 360 px.

## Deliverable and cleanup

Keep the rating module, the updated matching inputs, the screens, tests, the scenario and architecture notes. Leave no database file or build output in the commit.
