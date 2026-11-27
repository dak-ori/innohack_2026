---
id: t07-ai
loop_id: match-demo-resume-20261127
title: Generative AI - manager messages, match summary, mention replies, real-call check
kind: feature
review_requirements: [R1, R6, R7, R8]
---
# Generative AI: manager messages, match summary, mention replies, real-call check

## Context and goal

The product is a demo of an "AI-based" group-matching platform for the 부울경 region, presented tomorrow morning. Grouping is a deterministic score computation; the AI manager in each chat room currently speaks prepared sentences. The owner has supplied an OpenAI API key so that the manager and the explanation of each match are produced by a real generative model.

This task connects the model behind the existing text boundary, keeps the prepared sentences as a visible fallback so the demo never breaks, and proves once, with the owner's key, that a real call works — so a wrong model id or request shape is found tonight and not in front of the audience.

This task is deliberately not a prerequisite of the ratings and demo-kit tasks: if it fails, they still run.

## Requirements

- R1: Generated manager messages and match summary: when `OPENAI_API_KEY` is set, the three room-opening manager messages and a short natural-language summary of 매칭 이유 are generated through OpenAI's API from the computed facts only, and shown with the label "AI 생성". The computed reasons list stays visible next to the summary. The prompt tells the model to use only the supplied facts and to answer in Korean. Only meeting facts are sent: nicknames, category, skills, districts, venue, times, sample travel times and the weather briefing values — never a session token, a person's coordinates or anything from the environment. The model id comes from `OPENAI_MODEL`, with a default chosen from OpenAI's current official documentation for a low-latency general chat model and recorded in the docs.
- R2: Key handling: the key is read only on the server from the process environment (the app loads `.env` at startup when present), is never written to a log, an error message, a test fixture or a result file, and is never present in any payload sent to the client (tested by scanning API responses and WebSocket frames in the tests for the configured key value).
- R3: Fallback, never silent: with no key, on an error, or after an 8-second timeout (a setting), the prepared sentences are used and labeled "준비된 문장", and the reason (키 없음, 시간 초과, 오류) is recorded and shown in the integration status. Generation stays on the asynchronous queue and never delays room creation or API responses (tested with a gated fake).
- R4: Manager replies: a room message that mentions "@매니저" gets one manager reply, generated from the meeting facts and the recent messages when the key is set, or a prepared reply otherwise, with the same labels. At most one generation runs per room at a time; further mentions queue (tested).
- R5: Offline tests: the OpenAI client is injected; tests and scenarios use fakes and make no network call. The scenario `ai-integration` prints `FACT ai_no_key=prepared`, `FACT ai_success=generated`, `FACT ai_timeout=prepared`, `FACT ai_error=prepared`, `FACT key_in_client_payload=false`, `FACT room_blocked_by_ai=false`, `FACT mention_reply=1`, `FACT ledger_consistent=true` and `SCENARIO ai-integration PASS`. `npm run scenario -- all` still passes with every earlier scenario's FACT values unchanged.
- R6: Integration status and live check: the control panel shows one row each for 로그인, 결제, 이동시간, 온라인 세션, 푸시, 기상·해황 (모의 or 샘플) and 생성형 AI (실제 when a key is configured, with the last result and any fallback reason). `npm run check:live` makes one real call to each configured live integration and prints one line per integration with the model id, the outcome and the latency, and no secret; without a key it exits non-zero with a clear Korean message. It accepts the path of an env file to load.
- R7: Real-call verification with the owner's key: run `npm run check:live` once against the real API, giving it only the path of the owner's `.env` in the main checkout (the first entry of `git worktree list`). Do not open, print, copy or log that file or the key; the value must not appear in a command line, a log, the submission or any committed file. Record the truthful outcome in `docs/live-check.md` (date, model id, success or the error class, latency). If the call fails because of something in this task's code or configuration (for example an unknown model id), fix it and run again. If the file or key is missing, the key is rejected, or the service cannot be reached, record exactly that and do not describe the integration as verified.
- R8: Documents: `README.md`, `.env.example` and `docs/architecture.md` explain how the key is loaded, how to change the model, what "AI 생성" and "준비된 문장" mean, and how to run `npm run check:live`.

## Scope and constraints

- Read `README.md` and `docs/architecture.md` first and follow their conventions. Back the existing manager-text boundary from the chat task with the generative implementation; the prepared implementation stays as the fallback and is not forked.
- The generative model never decides or alters group membership, scores, attendance or settlement. It only phrases computed facts and answers in chat.
- Use OpenAI's official SDK or plain HTTPS calls; no install-time compilation.
- Apart from R7's single use of the owner's env file by path, do not read, copy or print any `.env` file. No automated check may need a key or the network.
- All shared constraints apply, in particular mock and source labels, the asynchronous queue and the secret rules.

## Out of scope

- Live weather or sea data, camera QR scanning and HTTPS mode (the last task).
- Streaming responses, fine-tuning, embeddings, or any model-driven matching.
- Other providers.

## Prerequisite inputs

- The accepted product of `t06-settlement` and everything before it. From `t04-chat`: the single function boundary that produces manager messages from computed facts, the sample weather briefing, the in-process job queue and the chat room. From `t03-matching`: the stored computed reasons shown as 매칭 이유.
- The owner's untracked `.env` in the main checkout contains `OPENAI_API_KEY`; it is not in your worktree.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm run typecheck` and `npm run build` exit 0 (R1, R6 compile).
- `npm test` exits 0 with tests for the generated path and its label and facts-only prompt input (R1), the key never reaching logs or client payloads (R2), each fallback reason and the gated queue (R3), mention replies and the one-at-a-time rule (R4), the injected client (R5) and `check:live` refusing clearly without a key (R6).
- `npm run scenario -- ai-integration` prints the FACT lines above and `SCENARIO ai-integration PASS` (R2, R3, R4, R5).
- `npm run scenario -- all` prints `SCENARIOS ALL PASS` (R5).

Review:

- R1: the prompt is grounded in supplied facts only, the label and the computed reasons are shown together, and nothing beyond meeting facts is sent.
- R6: the status rows match the running configuration and `npm run check:live` prints no secret.
- R7: `docs/live-check.md` states a truthful outcome of one real call, the diff and the submission contain no key material, and the integration is called verified only if that call succeeded.
- R8: the documents match the product and every command they give works.

## Deliverable and cleanup

Keep the generative client with its fallback, mention replies, the integration status, `npm run check:live`, `docs/live-check.md`, tests, the scenario and the updated documents. Leave no `.env`, key material, database file or build output in the commit.
