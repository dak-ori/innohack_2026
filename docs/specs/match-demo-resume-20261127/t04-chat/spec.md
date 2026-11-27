---
id: t04-chat
loop_id: match-demo-resume-20261127
title: Chat - members-only real-time room, in-app notifications, AI manager
kind: feature
review_requirements: [R8]
---
# Chat: members-only real-time room, in-app notifications, AI manager

## Context and goal

The product is a demo of a group-matching platform for the 부울경 region. When a group is confirmed (every member's tokens escrowed), a private chat room opens for exactly those members, so they can coordinate without exchanging contact details (owner requirements FR-06, FR-07, NFR-02, NFR-04). An AI manager bot greets the room, announces the venue and briefs the weather.

In this task the bot speaks prepared sentences built from computed facts, and weather comes from a sample dataset; both are labeled. A later task may back the same boundary with a generative model and live data. Push notifications are mocked as in-app notifications.

## Requirements

- R1: Room creation (FR-06): the flow that confirms a meeting also creates its chat room — exactly one room per `confirmed` meeting, with the confirmed members as its only members. A meeting that ends `escrow_failed` gets no room (tested for both outcomes).
- R2: Access control: only members can read the room, its messages or its member list, or connect to it over WebSocket. Other users get 403 over HTTP and a refused subscription over WebSocket; unauthenticated callers get 401. Room and member payloads contain 닉네임, skill, manner rating and age band only — no birth year and no contact field (tested by inspecting the payload keys).
- R3: Real-time messaging: a member's message reaches the other connected members without a reload, is stored, and appears in the history when the room is reopened; ordering follows a server-assigned sequence; a client that reconnects receives the messages it missed. Empty messages and messages over 1,000 characters are rejected with a Korean error.
- R4: Latency (NFR-02): an automated test connects four members over real WebSockets on localhost, exchanges 40 messages and asserts that the 95th percentile from server receipt to delivery at the other members is at most 500 ms, printing the measured value.
- R5: In-app notifications standing in for push (NFR-02): the events `match_formed` and `room_opened` create a notification for each member, delivered live to connected users and listed in an 알림함 with an unread count and read marking. The list is labeled "앱 안 알림(모의 푸시)". A user sees only their own notifications (403 otherwise). The notification service accepts further event types from later tasks without schema change.
- R6: AI manager with prepared sentences (FR-07): when a room opens the bot posts three messages. First, an icebreaker inviting first greetings, built from the members' facts (category, skill mix, districts). Second, for offline meetings the assigned venue with the alternatives considered and each member's travel time, labeled "샘플 시설" and "샘플 이동시간"; for online meetings the session time and how to join. Third, a weather briefing for the meeting date at the venue's district — temperature, precipitation chance and wind — and for the marine category `surfing` also wave height, taken from a seeded deterministic dataset and labeled "샘플 기상정보". Every bot message carries the visible source label "준비된 문장". Message text is produced behind one function boundary that receives only computed facts.
- R7: Asynchronous bot work (NFR-04): meeting confirmation and room creation never wait for bot message generation; generation runs as a job on the in-process queue. A test blocks the generator on a gate and proves the room exists and accepts member messages before any bot message arrives, then releases the gate and observes the three bot messages in order.
- R8: Chat screens: the 채팅 tab lists my rooms with the last message and unread count; the room screen has a header summary (종목, 일시, 장소 or 온라인, 인원, 예치 상태), messages with the sender's 닉네임 and time, visually distinct bot messages with their labels, and an input pinned to the bottom that stays usable at 360 px; long messages wrap. A notification bell with the unread count is reachable from every screen.
- R9: Scenario `chat-access`: A, B, C, D form a confirmed futsal group and X is an outsider. It prints `FACT room_created=true`, `FACT room_members=4`, `FACT outsider_http=403`, `FACT outsider_ws=denied`, `FACT bot_messages=3`, `FACT notifications_a=match_formed,room_opened`, `FACT message_delivered=true`, `FACT failed_group_room=none`, `FACT ledger_consistent=true` and `SCENARIO chat-access PASS`. `npm run scenario -- all` still passes.

## Scope and constraints

- Read `README.md` and `docs/architecture.md` first and follow their conventions. Attach the WebSocket endpoint to the existing HTTP server and reuse the session for its authentication. Document the socket protocol, the notification service and the bot boundary in `docs/architecture.md`.
- The bot calls no external service in this task. Its facts come from the meeting, venue, travel table and the sample weather dataset.
- The latency test measures in-process timing on localhost; do not assert tighter bounds than the requirement.
- All shared constraints apply, in particular mock labels, the demo clock for timestamps and authorization.

## Out of scope

- Generative text, live weather or sea data, and replies to mentions (later tasks).
- Attendance, settlement and their notifications.
- A real push service, read receipts, typing indicators, file or image messages.

## Prerequisite inputs

- The accepted product of `t03-matching`: meetings with status `confirmed` or `escrow_failed`, members, venue with coordinates and district, per-member 샘플 이동시간, meeting time, the in-process job queue that can be awaited to idle, and the 매칭 screen.
- From earlier tasks: sessions and authorization, demo clock, ledger and `verifyLedger`, scenario runner, responsive shell with a 채팅 placeholder.

<!-- devlyn:verification -->
## Verification

Commands (see `spec.expected.json`):

- `npm run typecheck` and `npm run build` exit 0 (R8 compiles).
- `npm test` exits 0 with tests for room creation in both outcomes (R1), HTTP and WebSocket access control and payload keys (R2), delivery, history, ordering, reconnection and message limits (R3), the latency measurement (R4), notification creation, delivery, read marking and authorization (R5), the three bot messages with their labels for offline, online and marine meetings (R6) and the gated generator (R7).
- `npm run scenario -- chat-access` prints the FACT lines above and `SCENARIO chat-access PASS` (R1, R2, R5, R6, R9).
- `npm run scenario -- all` prints `SCENARIOS ALL PASS` (R9).

Review:

- R8: the list and room screens match the description, the input stays visible and usable at 360 px, bot messages show their labels, and there is no horizontal scroll or clipped control.

## Deliverable and cleanup

Keep the chat, notification and bot modules, the sample weather dataset, the 채팅 screens, tests, the scenario and architecture notes. Remove the 채팅 placeholder state. Leave no database file or build output in the commit.
