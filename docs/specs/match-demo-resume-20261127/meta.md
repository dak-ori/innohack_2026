# match-demo-resume-20261127: AI 기반 부울경 온·오프라인 매칭 플랫폼 — 시연용 MVP

## Intent

Recovery authorized by the owner request "드레인 재개해줘" on 2026-11-27. Original immutable source: refs/devlyn/captures/match-demo-2. Tasks t01-foundation and t02-tokens already have accepted receipts and are retained in the exact baseline below; this loop executes only t03 through t10 without weakening any requirement or check. The old t03 was operationally failed as interrupted-unobservable on native Windows. Its code is retained as unaccepted recovery material.

Build a demo-ready MVP of an AI-based matching platform for the Busan–Ulsan–Gyeongnam (부울경) region: a user enters conditions, is grouped with compatible people, has tokens escrowed, talks in a members-only chat room, proves attendance, gets tokens settled, and rates the others. The owner presents it tomorrow morning (2026-11-28), on both a PC and a phone.

Two owner inputs define the product. Both are reproduced verbatim below and are authoritative; nothing in them may be dropped. Where this package deviates (mocked integrations, added fairness rules), the deviation was proposed to and confirmed by the owner and is listed under "Owner decisions".

### Original intent (owner, verbatim)

```text
AI기반 온/오프라인 동남권 매칭 플랫폼
사용자 맞춤형 조건 입력과 AI 매칭 알고리즘을 통한 온·오프라인 모임 연결 플랫폼
# 서비스 소개

* **부울경 청년·직장인의 사회적 고립 및 네트워킹 부족**\
수도권 대비 여가·커뮤니티 인프라가 분산된 동남권(부산·울산·경남)에서 대학생, 타지 출신 취업자, 교대근무 직장인이 취미·운동을 함께할 인원을 구하기 어려움
* **기존 소모임 앱의 단점(노쇼·실력 불균형·광고성 모임)**\
무료 오픈채팅이나 기존 모임 앱은 당일 무단 불참(노쇼)이 빈번하고, 연령·성별·실력(숙련도)이 맞지 않아 모임 만족도가 떨어지는 문제가 큼
* **동남권 특화 인프라 활용 수요**\
해운대·광안리·송정(서핑·해변 러닝·요트), 부산·울산·창원 산업단지 인근 야간 풋살·배드민턴, 낙동강·태화강 라이딩 등 부울경만의 지리적·생활권 특화 액티비티 수요를 즉시 연결할 플랫폼이 필요함

## 핵심 기능

* 기능 1 **다차원 조건 입력 및 AI 최적 그룹 매칭**
  * 사용자가 희망 종목(스포츠·해양레저·스터디·보드게임 등), 연령대, 성별 비율, 희망 인원, 활동 지역(구·군), 숙련도를 입력하면 AI 매칭 엔진이 성향과 실력이 가장 잘 맞는 최적의 인원 그룹을 자동 구성
  * 단순 선착순 배정이 아닌 과거 매너 점수, 활동 시간대, 부울경 권역 내 이동 거리(대중교통 접근성)를 반영한 정밀 매칭 제공
* 기능 2 **결제 기반 노쇼(No-Show) 방지 및 자동 정산 시스템**
  * 매칭 성사 직후 참가비(시설 대관료 분할 또는 노쇼 방지 보증금) 결제를 완료해야 최종 확정되는 구조로 무단 불참 원천 차단
  * 간편결제 및 신용·체크카드 결제를 지원하며, 오프라인 모임 출석 인증(GPS·QR 체크인) 완료 시 보증금을 즉시 자동 환급하고 무단 불참자의 보증금은 정상 참석자 혜택이나 시설비 보전으로 정산
* 기능 3 **매칭 전용 실시간 채팅방 자동 개설 & AI 아이스브레이킹**
  * 결제가 완료된 확정 인원만을 대상으로 독립된 실시간 채팅방이 자동 생성되어 개인 연락처 노출 없이 안전하게 소통 가능
  * 채팅방 내 AI 모임 매니저 봇이 참여자 성향에 맞춘 첫 인사 유도, 중간 지점 오프라인 장소(체육시설·카페) 추천, 날씨·해황(해양 종목 시) 알림을 자동으로 브리핑
* 기능 4 **온/오프라인 하이브리드 연결 및 매너 평가 시스템**
  * 온라인 사전 채팅으로 역할 분담 및 일정을 조율한 뒤, 오프라인 모임 현장에서 QR·위치 기반 출석 체크 진행
  * 모임 종료 후 상호 매너 및 실력 피드백을 수집하여 AI 매칭 가중치에 반영함으로써 신뢰도 높은 커뮤니티 생태계 유지


MVP로 만들고자 함.
```

### Requirements definition document (owner, verbatim)

```text
# [요구사항 정의서] AI 기반 부울경 온·오프라인 매칭 플랫폼

## 1. 기능적 요구사항 (Functional Requirements)

1. **[FR-01] 소셜 로그인 및 프로필 관리 (우선순위: 상)**
    - 간편 로그인(카카오, 네이버, 구글) 연동 및 인증 처리
    - 사용자 기본 정보(연령, 성별, 주 활동 권역: 부산·울산·경남) 등록 및 수정
2. **[FR-02] 토큰 충전(결제) 시스템 (우선순위: 상)**
    - 간편결제 및 신용·체크카드 결제 API 연동을 통한 매칭 토큰 구매
    - 실시간 보유 토큰 잔액 조회 및 충전·사용 내역 관리
3. **[FR-03] 토큰 에스크로(예치) 처리 (우선순위: 상)**
    - AI 매칭 성사 즉시 참여자 계정의 토큰을 자동 차감하여 시스템 안전 금고(에스크로) 상태로 임시 보관
4. **[FR-04] 다차원 매칭 조건 입력 (우선순위: 상)**
    - 희망 종목, 연령대, 성별 비율, 희망 인원, 활동 구·군, 숙련도, 온·오프라인 여부를 입력하여 매칭 대기열에 등록
5. **[FR-05] AI 기반 그룹·밸런스 매칭 (우선순위: 상)**
    - 입력된 희망 조건, 과거 매너 평점, 숙련도, 부울경 대중교통 이동 거리를 종합 분석하여 최적의 그룹 및 팀 밸런스 편성
6. **[FR-06] 전용 실시간 채팅방 자동 개설 (우선순위: 상)**
    - 매칭 성사 및 토큰 예치 완료 트리거 발생 시 확정 인원만을 위한 독립된 양방향 실시간 채팅방 자동 생성
7. **[FR-07] 채팅방 내 AI 매니저 봇 (우선순위: 중)**
    - 채팅방 개설 시 참여자 성향 기반 첫 인사 유도(아이스브레이킹)
    - 참여자 출발지를 계산한 부울경 중간 거점 오프라인 장소 추천 및 당일 날씨·해황 자동 브리핑
8. **[FR-08] 온·오프라인 출석 인증 (우선순위: 상)**
    - 오프라인 모임: 약속 장소 반경 내 GPS 및 현장 QR 코드 체크인 인증
    - 온라인 모임: 화상·음성 세션 접속 로그 검증을 통한 참여 인증
9. **[FR-09] 노쇼(No-Show) 판별 및 토큰 환불·정산 (우선순위: 상)**
    - 약속 시간 경과 후 미출석자 자동 판별
    - 정상 참석자에게 예치 토큰 100% 즉시 환불 및 노쇼 위약금 기반 추가 보상 토큰 지급
    - 무단 불참자(노쇼 유발자)의 예치 토큰 전액 몰수 및 매너 평점 차감
10. **[FR-10] 모임 종료 후 상호 평점 시스템 (우선순위: 중)**
    - 만남 종료 후 참여자 간 매너 점수, 시간 엄수, 실력 적합도 평가 입력
    - 누적된 평점 데이터를 다음 AI 매칭 알고리즘 가중치에 자동 반영

---

## 2. 비기능적 요구사항 (Non-Functional Requirements)

1. **[NFR-01] 결제·토큰 트랜잭션 데이터 무결성 보장**
    - 토큰 충전, 매칭 성사 시 에스크로 차감, 노쇼 환불 과정에서 잔액 불일치나 중복 차감이 발생하지 않도록 데이터베이스 트랜잭션(ACID) 보장
2. **[NFR-02] 실시간 채팅 및 알림 지연 최소화**
    - 실시간 채팅 메시지 송수신 지연 시간 500ms 이내 유지
    - 매칭 성사, 채팅방 개설, 노쇼 환불 처리 시 즉각적인 푸시 알림 발송
3. **[NFR-03] 위치 정보 및 결제 인증 보안**
    - GPS 출석 인증 좌표, 결제 토큰, 사용자 개인정보 전송 구간 암호화(HTTPS/TLS) 및 최소 권한 접근 통제 적용
4. **[NFR-04] 동시 접속 및 AI 연산 비동기 처리**
    - 다수 사용자의 동시 매칭 요청 및 AI 매니저 봇 추론 작업이 메인 서버 응답을 지연시키지 않도록 비동기 큐 구조 적용
5. **[NFR-05] 직관적인 모바일 사용성(UX)**
    - 모바일 환경에서 조건 입력부터 토큰 충전, 현장 QR·GPS 체크인까지 최소 단계로 완료할 수 있는 직관적인 화면 동선 제공

---

## 3. 외부 API 및 데이터 연동 요구사항 (Interface Requirements)

1. **결제 게이트웨이(PG) API 연동**
    - 카드 및 간편결제 승인, 토큰 충전, 노쇼 발생 시 결제 취소·환불 처리를 위한 결제 인터페이스
2. **지도 및 공간 데이터 API 연동**
    - 부울경 권역(부산·울산·경남) 내 참여자 간 중간 지점 산출, 추천 시설 검색, 오프라인 현장 GPS 반경 인증
3. **기상·해황 공공데이터 API 연동**
    - 광안리·해운대·송정 등 동남권 해양 액티비티 및 야외 스포츠 매칭 시 당일 날씨·풍속·파고 정보 조회
```

### Owner decisions (confirmed 2026-11-27)

1. Purpose is a live demonstration, not a pilot. Deadline: the morning of 2026-11-28.
2. Scenarios must be varied, not one happy path.
3. The UI must be responsive and usable from both a PC and a phone ("웹 / 앱 동시 사용이 가능하게 무조건 반응형").
4. No-show handling: an ordinary no-show forfeits the escrowed tokens, which reward the attendees, and is penalized (FR-09 as written). Only when every member is a no-show are tokens returned, with the penalty still applied.
5. The owner confirmed the demo configuration below ("확인했고 API 키도 넣어뒀다"):
   - In-app behavior is real: token ledger, grouping and team balance, members-only real-time chat, attendance judgment, no-show confirmation, settlement, rating feedback.
   - External services are mocked and labeled on screen: social login (demo account switch), payment ("모의 충전"), transit distance ("샘플 이동시간"), online session (in-app session room join/leave log), push (in-app notifications).
   - Attempted for real with a labeled fallback: GPS and QR attendance ("모의 출석 기록"), weather and sea state ("샘플 기상정보"), AI manager (generative AI when a key exists, prepared sentences otherwise).
   - Eight demo scenarios: offline attendance, online attendance, no-show, all no-show, condition mismatch or too few people, insufficient balance or escrow failure, verification failure then corrected ruling, meeting cancelled.
   - A demo control panel from the first working flow: user switch, time travel, location override, reset.
   - Added rules: consent at queue registration (date and time range, travel range, escrow amount, extra-cost cap, cancellation and no-show terms); a group is confirmed only when every member's escrow succeeds; a missing check-in is "출석 미확인" until a confirmation window ends; the attendee's principal returns immediately and the reward is paid after the no-show is confirmed; a reversed ruling restores the penalty, and restores tokens automatically only while the attendees still hold the reward.
   - Defaults: offline attendance needs both GPS and QR; online attendance needs presence for at least half the meeting; free cancellation until 24 hours before start; forfeited tokens are split equally among attendees; cancellation, verification outage and venue failure return everything with no penalty; only unspent purchased tokens are refundable and reward tokens can only be used for meetings; grouping is computed from conditions and scores while generative AI explains the computed reasons and runs the chat manager.
   - If time runs short, real integrations are dropped in this order: live weather and sea data, real device GPS and camera, generative AI's extra conversation. Matching, token flow and the online scenario stay.
6. The owner placed `OPENAI_API_KEY` in the local, untracked `.env`.
7. The owner approved replacing the first queued plan (`match-demo`, withdrawn before any task started) with this revision ("응 교체하자"). The revision moves the generative-AI connection ahead of ratings and the demo kit and verifies one real call with the owner's key, makes phone access available from the first task, sets the escrow default to 6 tokens so that four-member demo meetings always split forfeited tokens equally, records any indivisible remainder as "미배분" without deciding where it goes, and never lets an account go negative to cover a correction.
8. Delivery is local only ("일단 로컬에서만 돌아가면 돼"): nothing is pushed, no pull request is opened.

### Intended user outcome

Tomorrow morning the presenter opens the app on a laptop and a phone, switches between demo users from the control panel, and walks any of the eight scenarios from login to rating. Token balances always agree with the history, mock parts say they are mock, and the state can be reset and replayed.

## Constraints and exclusions

These bind every task.

**Product**

- This is a demo build. No real money, no real personal data, no real third-party accounts. Users are seeded virtual users.
- All user-facing text is Korean. Times are shown in Asia/Seoul.
- Responsive: every screen works from 360 px to 1440 px wide with no horizontal scrolling and no clipped or overlapping control; the same flows are available on phone and PC. Touch targets are at least 44 px.
- Honesty about mocks: a "데모 모드" badge is always visible, and each mocked result carries its specific label where it is shown: "모의 로그인", "모의 충전", "모의 환불", "샘플 이동시간", "샘플 시설", "모의 출석 기록", "모의 세션", "샘플 기상정보", "준비된 문장", "앱 안 알림(모의 푸시)". Real sources are labeled too: "AI 생성", "실시간 기상정보", "기기 위치". Never describe a mock as a real integration in the UI or the docs. A fallback is never silent: the screen shows which source produced the result.

**Vocabulary (use these exact identifiers in code, API and scenario output)**

- Categories: `futsal` (풋살, offline, team sport), `running` (러닝, offline), `surfing` (서핑, offline, marine), `boardgame` (보드게임, offline), `online-study` (온라인 스터디, online).
- Request status: `waiting`, `matched`, `needs_charge`, `withdrawn`. Waiting reasons: `not_enough_people`, `no_common_time`, `out_of_travel_range`, `hard_condition_mismatch`, `no_venue_in_range`.
- Meeting status: `confirmed`, `escrow_failed`, `settled`, `cancelled`.
- Attendance status: `pending`, `verified`, `unverified` (출석 미확인), `objection_pending`, `no_show`.
- Ledger entry types: `topup`, `refund`, `hold`, `release`, `forfeit`, `reward`, `unallocated`, `correction`.

**Policy defaults (settings with these default values, never hard-coded at call sites)**

- Escrow per meeting: 6 tokens. Tokens are integers; 1 token is displayed as 1,000원.
- Offline check-in window: from 30 minutes before start to 15 minutes after start. GPS radius: 200 m. Both GPS and QR must succeed.
- Online attendance: cumulative presence of at least 50% of the scheduled duration.
- Confirmation window for "출석 미확인": 24 hours after the meeting's scheduled end.
- Free cancellation: until 24 hours before start.
- No-show penalty: 0.5 manner points per confirmed no-show. New users start at a 3.0 rating.

**Engineering**

- One npm package at the repository root (single `package.json`, no workspaces). Node.js 24 or newer. TypeScript. A React single-page client built with Vite; a Node HTTP server with WebSocket for the API; SQLite through Node's built-in `node:sqlite`. Task t01-foundation establishes the concrete libraries and layout and documents them in `docs/architecture.md`; later tasks follow that document and extend it, and do not replace the stack.
- No dependency that needs a compiler or build tools at install time: `npm ci` must work on Windows and POSIX with only Node installed. npm scripts are cross-platform (no bash-only syntax).
- Stable commands: `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, `npm run scenario -- <id|all|list>`, `npm run dev`, `npm start`. Each finishes in under five minutes.
- Tests and scenarios are offline and deterministic: no network, no API key, an isolated in-memory or temporary database, a fixed demo clock, and no file left outside git-ignored paths. They never touch the development database.
- Scenario runner contract: `npm run scenario -- <id>` runs one scenario on a fresh isolated database through the same service layer the HTTP API uses (rules are never re-implemented inside a scenario). It prints `FACT <key>=<value>` lines, then exactly `SCENARIO <id> PASS` and exits 0 when every assertion holds; otherwise `SCENARIO <id> FAIL: <reason>` and exit 1. `all` runs every registered scenario and ends with `SCENARIOS ALL PASS (<n>/<n>)` (exit 0) or `SCENARIOS FAILED (<passed>/<n>)` (exit 1). `list` prints one id per line. Scenarios create their own fixture users (A, B, C, ...) so balances are predictable.
- All time-dependent logic reads the demo clock, never the system clock directly.
- Token integrity: every balance change is a ledger entry written in one database transaction with an idempotency key; a repeated key applies once; no balance of any account goes negative; user available balances plus user escrow plus meeting pools plus the "미배분" account always equal top-ups minus refunds. The final destination of "미배분" tokens is undecided: record them, show them with the note "배분 정책 미정", and add no rule that spends, redistributes or absorbs them.
- Authorization on every API: a user reads and changes only their own profile, wallet, requests and notifications; a chat room and its meeting are visible only to confirmed members; operator and control-panel endpoints work only when demo mode is on.
- Secrets: never commit `.env`; never open, copy or print any existing `.env` file or its values; `OPENAI_API_KEY` is read only from the process environment (the app loads `.env` at startup when present), never logged and never sent to the client. The single exception is task `t07-ai`, which passes the path of the owner's `.env` to the app's own live-check command once; the key value never appears in a command line, a log, a submission or a commit. No automated check may require a real key.

**Exclusions**

- No deployment, publishing, tunnelling or upload to any external host by a worker.
- No real payment gateway, real social OAuth, push service, real video or voice service, native mobile app, analytics or telemetry.
- Do not edit `docs/specs/**`.

## Tasks

Eight remaining tasks, executed one at a time in the original order below. Tasks 1 and 2 are already accepted baseline inputs and are not rerun. Each is a vertical slice that leaves the app runnable and demonstrable, so an interrupted run still yields a usable product. The core flow comes first; the generative-AI connection follows settlement so the owner's key is used and verified early; what may be dropped under time pressure (live weather, camera) comes last. The demo control panel and phone access start in the first task.

1. `t01-foundation` — project skeleton, database and demo clock, seeded virtual users, mock social login and profile, responsive shell, control panel v1, scenario runner, LAN start for phones, `.env` protection.
2. `t02-tokens` — token ledger with idempotency, mock top-up and refund, wallet.
3. `t03-matching` — condition input with consent, grouping engine with reasons and team balance, venue choice, all-or-nothing escrow.
4. `t04-chat` — members-only real-time chat room opened on confirmation, in-app notifications, AI manager with prepared sentences.
5. `t05-attendance` — offline GPS and QR check-in, online session presence, immediate return of the principal.
6. `t06-settlement` — "출석 미확인", confirmation window, objections and operator rulings, no-show settlement, corrections, cancellations.
7. `t07-ai` — generative AI for manager messages, match summary and mention replies, with one real call verified. Depends on `t06-settlement`.
8. `t08-ratings` — mutual ratings, rating-derived matching inputs, attendance history. Depends on `t06-settlement`, not on `t07-ai`.
9. `t09-demo-kit` — one-tap scenario presets, full scenario suite, demo guide. Depends on `t08-ratings`.
10. `t10-live` — live weather and sea data, camera QR scan, HTTPS mode, and the assembled-product check (integration task). Depends on `t07-ai` and `t09-demo-kit`.

Remaining tasks 3 to 6 form a chain; tasks 1 and 2 are accepted baseline inputs. `t07-ai` is kept out of the prerequisites of `t08-ratings` and `t09-demo-kit` on purpose: if the AI task fails, ratings and the demo kit still run from the settlement frontier. Only `t10-live`, which as the integration task must depend on every task, is blocked by an AI failure.

```json
{
  "schema_version": 1,
  "loop_id": "match-demo-resume-20261127",
  "base_ref": "devlyn/resume-match-demo-20261127",
  "base_sha": "311afb75c607d10e777629f504613d358db878b6",
  "delivery": "local-only",
  "tasks": [
    {
      "id": "t03-matching",
      "spec": "t03-matching/spec.md",
      "depends_on": []
    },
    {
      "id": "t04-chat",
      "spec": "t04-chat/spec.md",
      "depends_on": [
        "t03-matching"
      ]
    },
    {
      "id": "t05-attendance",
      "spec": "t05-attendance/spec.md",
      "depends_on": [
        "t04-chat"
      ]
    },
    {
      "id": "t06-settlement",
      "spec": "t06-settlement/spec.md",
      "depends_on": [
        "t05-attendance"
      ]
    },
    {
      "id": "t07-ai",
      "spec": "t07-ai/spec.md",
      "depends_on": [
        "t06-settlement"
      ]
    },
    {
      "id": "t08-ratings",
      "spec": "t08-ratings/spec.md",
      "depends_on": [
        "t06-settlement"
      ]
    },
    {
      "id": "t09-demo-kit",
      "spec": "t09-demo-kit/spec.md",
      "depends_on": [
        "t08-ratings"
      ]
    },
    {
      "id": "t10-live",
      "spec": "t10-live/spec.md",
      "depends_on": [
        "t07-ai",
        "t09-demo-kit"
      ]
    }
  ],
  "integration_task_id": "t10-live"
}
```

## Overall acceptance

Every owner requirement is assigned to a task; cross-task behavior is checked on the assembled product by `t10-live`.

| Requirement | Task(s) |
|---|---|
| FR-01 social login and profile (mock login) | t01-foundation |
| FR-02 token top-up, balance, history (mock payment) | t02-tokens |
| FR-03 escrow at match | t02-tokens (primitives), t03-matching (trigger) |
| FR-04 condition input and queue | t03-matching |
| FR-05 grouping, balance, transit distance (sample travel times) | t03-matching, t08-ratings (rating inputs) |
| FR-06 members-only real-time chat room | t04-chat |
| FR-07 AI manager: icebreaking, venue, weather and sea | t04-chat (prepared), t07-ai (generative), t10-live (live data) |
| FR-08 offline GPS and QR, online session log | t05-attendance, t10-live (camera scan) |
| FR-09 no-show judgment and settlement | t05-attendance (immediate return), t06-settlement |
| FR-10 mutual ratings feeding matching | t08-ratings |
| NFR-01 ledger integrity | t02-tokens, t03-matching, t06-settlement |
| NFR-02 chat latency and notifications | t04-chat, t06-settlement (settlement notices) |
| NFR-03 transport security and least privilege | every task (authorization), t01-foundation (`.env` protection), t10-live (HTTPS mode) |
| NFR-04 asynchronous matching and AI work | t03-matching, t04-chat |
| NFR-05 mobile usability | t01-foundation (shell, phone access), t09-demo-kit (audit) |
| Interface: payment gateway (mock) | t02-tokens |
| Interface: map and spatial data (sample) | t03-matching, t05-attendance |
| Interface: weather and sea data | t04-chat (sample), t10-live (live) |
| Owner: responsive on PC and phone | every task, phone access from t01-foundation, audited in t09-demo-kit |
| Owner: eight scenarios, replayable | t03, t05, t06 (scenarios), t09-demo-kit (presets and suite) |
| Owner: mocks labeled | every task, audited in t09-demo-kit |
| Owner: control panel from the first flow | t01-foundation onward |
| Owner: API key used and one real call verified | t07-ai |
| Assembled product: clean install, typecheck, tests, build and every scenario pass on the final tree | t10-live |

## Execution policy

- Baseline: branch `devlyn/resume-match-demo-20261127` at `311afb75c607d10e777629f504613d358db878b6`, the receipt-backed accepted source of match-demo-2.t02-tokens, including accepted foundation and token functionality.
- Each task runs under the installed methodology and its defaults; the project has no `CLAUDE.md` or `AGENTS.md`.
- Autonomous question policy: "For ordinary details the intent leaves open within authorized scope, follow established project conventions, otherwise the narrowest literal or conventional reading consistent with the request; these defaults may be user-visible but must be low-consequence and reversible. Record each choice and reason once. Material ambiguity means competing readings with materially different intended outcomes, unresolved persistent data or state semantics, or public surface beyond the request; stop affected work as needs-review with a concrete question. Independent authorized work may continue. Never omit requested work or weaken acceptance to obtain completion."
- Delivery: `local-only`, by the owner's explicit restriction. Nothing is pushed and no pull request is opened. The remote repository is public, so no secret may enter any commit that could later be pushed.
- Stop conditions: a task stops as needs-review on material ambiguity; a failed or blocked task blocks its dependents. A worker never deploys, publishes or weakens a check to finish.

## Decisions and assumptions

- Recovery changes queue identity only: preserve the original failed receipt and workspace, retain the two accepted tasks as the baseline, and revalidate all remaining original acceptance contracts. No delivery or product scope change.
- The unfinished matching code and weather adapter may be reused after inspection, but never accepted without the original checks and required independent review.

- Stack (Node 24, TypeScript, React with Vite, Node HTTP and WebSocket server, built-in `node:sqlite`, one root package): chosen because the repository is empty, Node 24.14 and npm are installed on the owner's machine, and a single process with an embedded database needs no external service the night before a demo. `node:sqlite` was verified to work on that machine; it avoids native compilation on Windows.
- Mocked integrations and their labels follow the configuration the owner confirmed. Each mock is the narrowest stand-in that keeps the in-app flow real.
- "가중치에 자동 반영" (FR-10) is read as: accumulated ratings automatically change the rating-derived terms of the matching score (manner, punctuality, effective skill), so later groupings change. Self-tuning of the weight constants is not built. Reason: narrowest reading that is observable in a demo.
- Equal split of forfeited tokens uses integer division. The escrow default of 6 tokens makes every four-member case divide evenly (one, two or three attendees), and all fixed-number demo scenarios except `uneven-split` use four members. A remainder in other group sizes is recorded in the "미배분" account and shown as undecided; its final destination is an open owner decision, not settled by this package.
- A corrected ruling after settlement always reverses the penalty. Tokens are restored with compensating ledger entries only when every affected balance can cover its part; otherwise no token moves and the case is shown as "수동 처리 필요" with the unreturned amount. Who pays in that case is an open owner decision; no account ever goes negative.
- Refundable tokens = min(available, top-ups − refunds − forfeits). Reason: the owner's default that only unspent purchased tokens are refundable.
- The meeting venue is chosen when the group forms, inside every member's consented travel range and extra-cost cap, so tokens are never escrowed for a meeting without a feasible venue. The AI manager then announces it with alternatives (FR-07). If the venue later becomes unavailable and no alternative fits, the meeting is cancelled with full return and no penalty.
- The venue QR code is issued from the control panel (standing in for a code posted at the venue).
- The app is a responsive web app with a web app manifest so it can be added to a phone's home screen. A store-distributed native app is not part of this loop; the owner did not request one and did not rule one out.
- Phone access is by LAN address from the first task, with a local self-signed HTTPS mode for device GPS and camera in the last task. Public deployment is not part of this loop.
- Task worktrees are created from committed state, so the owner's untracked `.env` is not in them. The AI task therefore verifies one real call by passing the path of the owner's `.env` to the app's live-check command, without opening or printing the file; automated checks use fakes. If that call cannot succeed (missing key, rejected key, no network), the task records it truthfully instead of claiming verification.
- Numeric policy defaults not fixed by the owner (check-in window, GPS radius, penalty size, new-user rating, escrow amount of 6 tokens) are settings with the defaults listed under Constraints. Reason: conventional, low-consequence and reversible.
