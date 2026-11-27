# Project execution instructions

## Authorized queue work

The owner has authorized autonomous implementation, validation, fixes and in-scope follow-up work through completion of the registered `marine-weather-pivot-20261128-v4` package. Do not ask for confirmation at each step or between eligible queue tasks. Apply the captured requirements, acceptance criteria, dependencies, data-preservation constraints and autonomous policy unchanged. Resolve ordinary reversible implementation details using project conventions and record the choice once. Material ambiguity, unavailable capabilities and genuine blockers must be reported truthfully under the existing executor protocol; this authorization does not waive acceptance or expand scope.

This is execution guidance, not permission to start a drain from a preparation session. The central `queue_drain` owner starts the single official drain. Never start a competing/nested drain, bypass `drain.lock`, or manually edit queue rows, receipts, packets, captures or installed harness files. The official drain owns task sequencing, acceptance and delivery.

## Two Codex implementation workers per task

For each authorized queue task, its Codex executor must delegate concrete implementation to exactly two Codex development workers. Keep the executor responsible for planning ownership, integration, validation, the committed candidate and the submission; do not transfer the executor role. Both workers must implement part of the requested product. Do not replace either with a review-only, research-only or test-only worker. Required independent review is separate and retains the existing reviewer pins and completion rules.

Before starting the workers, read the task packet, `workerPrompt`, `methodology.projectInstructions`, contract, expected acceptance, dependencies and verified defaults. Partition the implementation into two bounded areas with explicit owned files and shared interfaces. Run both workers concurrently wherever independent work exists. Settle a shared interface or prerequisite first when needed, and serialize only dependent changes or edits to the same file. Never weaken a contract or invent unrelated implementation just to create parallel work; report an actual inability to partition the task.

Use the executor's native Codex subagent tools with inherited context and existing model/reasoning settings. Do not choose a different model, effort or engine for either worker, and do not rewrite host settings. Pass both workers the task packet path, owned worktree, file ownership, interfaces, applicable contract/acceptance requirements, this authorization and the literal verified `DEVLYN_SKILL_DIR` / `DEVLYN_SHARED_DIR` bindings. Tell each worker to implement and verify its assigned area, preserve the other worker's changes, avoid additional delegation, and return changed files, checks and unresolved issues. If native delegation is unavailable, report that limitation; do not claim two-worker execution or silently substitute a single worker.

Workers must stay within the packet-owned worktree and their assigned files. The executor owns shared-file integration, Git staging/commits and submission so workers do not race the index. Wait for both workers, integrate their implementations, resolve conflicts, run the unchanged task runner on the committed candidate, and obtain the required independent review. Fix in-scope failures without routine reconfirmation. Stop/close both workers after their work is integrated and verified, before submission. Record both worker identifiers, implementation assignments, actual contributions and validation results in ordinary task evidence under `packet.evidence_dir`; never fabricate parallelism or success.

## Preservation and delivery

Preserve existing user data, ledger balances, saved meeting policies and the interrupted v3 worktree exactly as the registered contracts require. Preserve unrelated user changes, including `docs/ideas-01.md`, `docs/weather-matching-policy.md` and `test/http-boundaries.test.ts`. Do not read, print or commit `.env` or secrets. Keep these project instructions in subsequent task source commits so every fresh executor receives them.

Delivery remains local-only. Do not push, open external PRs, deploy, publish tunnels or perform real payments. The official drain handles completion and delivery; report its actual result and remaining blockers without claiming unperformed checks. These instructions do not change package requirements, acceptance criteria, existing review settings or completion policy.
