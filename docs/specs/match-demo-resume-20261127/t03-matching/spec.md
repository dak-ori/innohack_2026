---
id: t03-matching
loop_id: match-demo-resume-20261127
title: Matching - condition input with consent, grouping engine, all-or-nothing escrow
kind: feature
review_requirements: [R11]
---
# Matching: condition input with consent, grouping engine, all-or-nothing escrow

## Context and goal

The product is a demo of a group-matching platform for the 부울경 region. A user states what they want to do, when, where and with whom; the engine groups compatible waiting users, and the moment a group forms each member's tokens are escrowed (owner requirements FR-03, FR-04, FR-05).

The owner confirmed three fairness rules on top of the written requirements: the user consents to the terms when joining the queue, a group is confirmed only if every member's escrow succeeds, and conditions are never relaxed silently — when no group is possible the user is told why and offered explicit changes.

"AI matching" here is a deterministic, explainable score computation. A generative model is added by a later task only to phrase the computed reasons.

## Requirements

- R1: Condition form (FR-04) on the 매칭 screen. Fields: 방식 (온라인/오프라인), 종목 (one of `futsal`, `running`, `surfing`, `boardgame`, `online-study`, filtered by 방식), one or more availability windows (date, start, end), 연령대 (acceptable age range of the others), 성별 구성 (무관 / 동성만 / 혼성 균형), 희망 인원 (minimum and maximum), own 숙련도 for the category (1–4), and for offline requests the departure 구·군 (default from the profile), 이동 범위 (maximum travel minutes) and 추가 비용 한도 (per-person cap in 원). 연령대, 성별 구성 and 숙련도 each carry a 필수/선호 toggle, default 선호. Invalid input shows Korean errors.
- R2: Consent at registration: before submitting, the form shows a summary of the date and time range, the travel range, the escrow amount (the setting, 6 tokens), the extra-cost cap, the cancellation and no-show terms, and the sentence that tokens are escrowed automatically the moment a match forms. Submission requires ticking the consent; the consent snapshot is stored with the request. Registration is refused, with a prompt to top up, when the available balance is below the escrow amount. A waiting request can be withdrawn (`withdrawn`), which moves no tokens.
- R3: Hard conditions are never violated. Always hard: category and format, a common time window long enough for the category's meeting duration (a setting per category), group size inside every member's minimum–maximum, and for offline groups every member's travel time to the venue within their limit and the venue's per-person cost within their cap. Hard when toggled 필수: age range (every other member's age inside it), 동성만 (all members share the user's gender), 숙련도 (every other member's effective skill within one level). A property test over random pools asserts that no formed group violates any member's hard condition.
- R4: Scoring and choice (FR-05): a group score from skill closeness, effective manner rating (3.0 for a user with no ratings), travel time (offline), age closeness and time overlap, with the weights kept in one settings object. Other things equal, closer skill, higher manner and shorter worst-case travel each score higher (tested). The engine processes waiting requests in registration order; for each it forms the highest-scoring feasible group containing that request, breaking ties by larger group and then earlier registration. The same pool always produces the same groups (tested by running twice).
- R5: Travel and venue: a seeded symmetric table of 샘플 이동시간 (minutes) between all seeded districts, and at least 24 seeded 샘플 시설 across the offline categories with district, coordinates and per-person cost. For an offline group the venue is the feasible sample venue with the smallest worst-case member travel time (ties: lower cost, then name); a group with no feasible venue is not formed. Online groups have no venue.
- R6: Meeting time and teams: the meeting starts at the latest window start inside the members' common overlap and lasts the category's duration. For the team sport `futsal` the group is split into two teams with the smallest possible difference in summed effective skill, and the split is stored and shown.
- R7: Reasons: every formed group stores the computed reasons it was chosen (common time, each member's travel time, skill spread, average manner, team balance), built only from computed values, and the 매칭 screen shows them as 매칭 이유.
- R8: Escrow at formation (FR-03): when a group forms, the engine holds the escrow amount from every member with the ledger's all-or-nothing group hold, using idempotency keys derived from the meeting. On success the meeting is `confirmed` and the requests `matched`. If any member lacks balance, nobody is debited, the meeting record is `escrow_failed`, the failing member's request becomes `needs_charge`, and the other members' requests return to `waiting` with their original registration order.
- R9: No silent relaxation: a request that cannot be grouped stays `waiting` with one reason code (`not_enough_people`, `no_common_time`, `out_of_travel_range`, `hard_condition_mismatch`, `no_venue_in_range`), the counts behind it (for example compatible 2 of 4 needed), and suggestions — single-condition changes that would form a group with the current pool. A suggestion changes the request only after the user confirms it.
- R10: Asynchronous matching (NFR-04): registering a request returns immediately with the request in `waiting`, and the matching run executes as a job on an in-process queue. A test blocks the job on a gate and proves the API response arrived while the job was still pending, then releases the gate and observes the match. The queue can be awaited to idle so tests and scenarios stay deterministic.
- R11: 매칭 screen: the form in as few steps as practical on a phone; a list of my requests with status, waiting reason, counts and suggestions; for a matched request the group view with members (닉네임, 숙련도, 매너 평점, age band — never birth year or contact details), teams, meeting time, venue labeled "샘플 시설", each member's travel time labeled "샘플 이동시간", 매칭 이유 and the escrow state. The view updates without a manual reload when the job finishes, and works at 360 px and on a PC.
- R12: Seeded waiting pool: virtual users have pre-registered waiting requests so that a featured persona who submits the form's default values is matched in each of the five categories, and at least one documented category and time combination yields `not_enough_people`. Reset restores the pool.
- R13: Scenarios, each ending with a ledger check and `FACT ledger_consistent=true`:
  - `match-basic`: A, B, C, D (futsal, same district and window, skills 2, 2, 3, 3, size 4–4, 20 tokens each) form one group. Prints `FACT group_status=confirmed`, `FACT members=4`, `FACT balances=14,14,14,14`, `FACT escrow=6,6,6,6`, `FACT teams_skill_diff=0`, `FACT hard_violations=0`, `FACT venue_within_range=true`.
  - `insufficient-people`: A and B (futsal, size 4–4, same window), C with a non-overlapping window, and D whose 필수 age range excludes A and B. Nobody is matched. For A it prints `FACT request_status=waiting`, `FACT reason=not_enough_people`, `FACT compatible=2`, `FACT needed=4`, `FACT has_suggestions=true`, `FACT escrow_total=0`, `FACT hard_violations=0`.
  - `escrow-failure`: D holds 6 tokens and registers for both boardgame (with E, F, G) and futsal (with A, B, C; 20 tokens each). The boardgame group confirms first and escrows D's 6 tokens; the futsal group then fails. Prints `FACT first_group=confirmed`, `FACT second_group=escrow_failed`, `FACT balances_abc=20,20,20`, `FACT escrow_abc=0,0,0`, `FACT d_request=needs_charge`, `FACT abc_requests=waiting,waiting,waiting`.

## Scope and constraints

- Read `README.md` and `docs/architecture.md` first and follow their conventions. Use the ledger primitives from the token task as they are; do not write balances directly. Document the matching settings and the job queue in `docs/architecture.md`.
- Keep the candidate search bounded (for example the best dozen compatible candidates per request) so a run over the seed finishes in well under a second.
- Reasons and suggestions are computed text; no generative model is called in this task.
- All shared constraints apply, in particular the vocabulary of statuses and reason codes, mock labels, the demo clock and authorization (a user sees only their own requests and the groups they belong to).

## Out of scope

- The chat room, notifications and the AI manager (next task).
- Check-in, settlement and ratings.
- Real map, routing or transit APIs.

## Prerequisite inputs

Recovery baseline is the accepted t02-tokens source 311afb75c607d10e777629f504613d358db878b6. Reuse after inspection the unaccepted matching implementation patch C:/github/innohack_2026/.devlyn/resume-matching.patch and the subsequent uncommitted fix C:/github/innohack_2026/.devlyn/resume-matching-fix.patch. These patches contain product code only, not queue or package edits. Inspect the previous worker evidence at C:/github/.devlyn-worktrees/innohack_2026/match-demo-2/t03-matching/.devlyn/loop for outstanding review findings. Apply in your OWN worktree only, complete the work and re-run all checks and independent review. Never write to the retained old worktree.

- The accepted product of `t02-tokens`: ledger primitives including the all-or-nothing group hold, `verifyLedger`, the wallet and mock top-up.
- From `t01-foundation`: seeded users with categories, districts, birth years, genders and skill levels; sessions and authorization; demo clock; transaction helper; scenario runner; responsive shell with a 매칭 placeholder.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm run typecheck` and `npm run build` exit 0 (R1, R2, R11 compile).
- `npm test` exits 0 with tests for form validation, consent, the balance precondition and withdrawal (R1, R2), the hard-condition property test (R3), score monotonicity, ordering and determinism (R4), venue choice and the no-venue case (R5), meeting time and team split (R6), reasons built from computed values (R7), both escrow outcomes (R8), reason codes, counts and confirmed suggestions (R9), the gated asynchronous job (R10) and the seeded pool (R12).
- `npm run scenario -- match-basic`, `-- insufficient-people` and `-- escrow-failure` print the FACT lines above and their PASS line (R3, R6, R8, R9, R13).
- `npm run scenario -- all` prints `SCENARIOS ALL PASS` (R13).

Review:

- R11: the screen matches the description, shows no birth year or contact detail, labels sample data, updates when the job finishes, and has no horizontal scroll or clipped control at 360 px.

## Deliverable and cleanup

Keep the request, matching, venue and travel modules, the job queue, the 매칭 screen, seeds, tests, scenarios and architecture notes. Remove the 매칭 placeholder state. Leave no database file or build output in the commit.
