# v4 marine-weather pivot — 개발 단계 인계 (Claude → Codex)

작성 2026-11-28. 이 문서는 `fast/v4` 브랜치의 인계 메모이며, 이 시점에 개발 단계까지만 끝냈다.
병합 마무리, 흐름 연결, 테스트 작성, 독립 검증은 하지 않았다. 아래 "남은 순서"대로 이어서 진행한다.

## 1. 스펙과 소유자 결정

### 스펙 읽는 법

스펙은 작업 트리에 없고 devlyn capture ref에만 있다. 읽기만 하고 고치지 않는다.

```
git show refs/devlyn/captures/marine-weather-pivot-20261128-v4:docs/specs/marine-weather-pivot-20261128-v4/meta.md
git show refs/devlyn/captures/marine-weather-pivot-20261128-v4:docs/specs/marine-weather-pivot-20261128-v4/queue.md
git show refs/devlyn/captures/marine-weather-pivot-20261128-v4:docs/specs/marine-weather-pivot-20261128-v4/<tNN-이름>/spec.md
git show refs/devlyn/captures/marine-weather-pivot-20261128-v4:docs/specs/marine-weather-pivot-20261128-v4/<tNN-이름>/spec.expected.json
```

작업 이름: `t01-domain-profile-wallet`, `t02-weather-map-data`, `t03-conditional-engine`, `t04-intake-consent-chat`,
`t05-weather-cancellation`, `t06-baseball`, `t07-attendance-ratings`, `t08-settlement-policy`, `t09-demo-integration`.
`meta.md`의 수치(가입 100, 예치 10, 몰수액 50% 균등 보상·나머지 미배분, 매너 0.5 감점, 7일 제한, 출석 −30~+15분)는 확정값이며
`src/server/policy.ts`의 `CURRENT_POLICY`에 한곳으로 모여 있다. 모임은 확정 시 `meetingPolicy()` 스냅샷을 저장한다.

### 소유자 결정 (스펙보다 우선)

이 작업은 소유자 지시로 devlyn 드레인 없이 직접 구현했다(v4.t01의 끊긴 실행 기록 때문에 드레인은 쓰지 않음).

1. **합성 데이터 (10:10)**: 해양조사원·기상청·지도 공공 API, 야구 일정, 장소 좌표·이동시간은 전부 합성 데이터.
   어댑터 구조(`src/server/integrations/marine/provider.ts`의 `DataProvider`)는 남겨 나중에 실제 API로 바꿀 수 있게 했고
   기본 모드는 합성 데이터다. 화면과 응답에 "합성 데이터"를 표시한다. 실호출이 필요한 수용 기준은 보고에
   "소유자 결정으로 합성 데이터로 대체"라고 적는다. 수동 점검 스크립트는 만들지 않았다.
2. **1차 범위 축소**: 뺄 수 있는 기능은 전부 뺀다. OpenAI는 자연어 처리에 사용. 독립 검증은 마지막에 한 번만.
3. **2차 범위 축소 (로컬호스트 내부 시연 전용)**:
   - 매칭: 등록 직후 1회 실행 + 데모 패널 "매칭 다시 실행" 버튼. 자동 재평가 없음.
   - 제안: 전원 동의 시 확정, 한 명 거절 시 대기 복귀. 만료·보류 처리 생략.
   - 기상 취소: 데모 패널 "악천후로 전환" + "재판정" 버튼. 예약 점검(24h·3h)·보류 상태 생략.
   - 출석: 화면에 표시된 코드 입력만. 카메라·GPS 제외.
   - 정산: 시작+15분을 넘기면 자동 정산. 결과 표와 "7일 제한" 한 줄. 정정·개인 취소 화면 제외.
   - 야구 우천취소: 데모 패널 버튼.
   - 테스트: 필수 파일 5개에 흐름당 1건, 잔액 수치만 확인. 단계마다 타입검사+테스트, 빌드·독립 검증은 마지막 1회.
4. **추가 축소**: 서브에이전트는 구현만(테스트 없음, 타입검사만). 운영자 패널은 에이전트별로 만들지 않고
   데모 패널 버튼 4개를 통합 때 한 번에 추가.
5. **제외된 기능**: 평점(상호 평가), GPS 출석, 카메라 QR 스캔, 데모 프리셋, 신규 데모 계정 가입(계정은 시드에서만).
6. **OpenAI는 자연어 조건 파싱에만** 쓴다. 매칭 이유 문장과 채팅 브리핑은 저장된 값으로 만든 고정 문장이다.
   점수·판정·정산 계산은 코드가 한다. 키는 서버 `process.env`의 `OPENAI_API_KEY`에서만 읽는다.

## 2. 브랜치

### 통합 브랜치

- `fast/v4` — worktree `C:/github/.devlyn-worktrees/innohack_2026/v4-fast`, main(`c939d57`)에서 분기.
- 병합되어 있는 것: 기반 커밋, 1단계(t01) 4개, t02 데이터, t03 엔진, t06 야구 데이터, 그리고 아래 6개 중 완료된 4개
  (`w-baseball`, `w-weather`, `w-settlement`, `w-attendance`). 이 4개는 "병합하지 말 것" 지시가 오기 직전에 이미 병합됐다.
- 그 시점 검증(`10a5020`): `npm run typecheck` 통과, `npm test` 376/376 통과. 빌드·시나리오는 이 시점에 돌리지 않았다.
  새로 붙은 기능에는 아직 테스트가 없다(아래 남은 순서 참고).
- 병합 전 개별 브랜치(참고): `fast/v4-s1-retire`, `fast/v4-s1-profile`, `fast/v4-s1-legacy-tests`, `fast/v4-s1-client`,
  `fast/v4-t02-data`, `fast/v4-t03-engine`, `fast/v4-t06-baseball-data` — 모두 `fast/v4`에 병합 완료.

### 마지막 라운드 브랜치 6개 (base `724a43b`)

| 브랜치 | sha | 상태 | 병합 | 만든 함수·경로 |
|---|---|---|---|---|
| `fast/v4-w-intake` | `bc32cc8` | 완료 (typecheck, npm test 376/376) | 안 됨 | `validateConditions`, `matchOptions` (`services/match-conditions.ts`); `registerRequest` (`services/match-requests.ts`, `confirmed: true` 필요, 토큰 예치 없음); `scheduleMatching`, `runMatching` (`services/matching.ts`, **async**, 만든 제안 id 배열 반환); 자연어 파싱 `parse()` (`integrations/ai/provider.ts`, `integrations/ai/parse.ts`, 검증 `services/match-parse.ts`); `GET /api/match/options` → `MatchOptions`; `POST /api/match/parse` → `ParseResponse`; `POST /api/users/:id/match-requests` → `{request}`; `POST /api/operator/matching/run` → `{created, proposalIds}`; 매칭 화면 입력 폼 (`MatchScreen.tsx`에 `ProposalsSection` 자리 주석). `test/legacy-requests.test.ts` 2곳 수정. 근무 형태는 문장이 아니라 프로필에서 읽음 |
| `fast/v4-w-consent` | `ea9d84b` | 완료 (typecheck, npm test 376/376) | 안 됨 | `answerProposal` (`services/consent.ts`), 모임 개요 (`services/meeting-view.ts`, `cancel_detail`의 `operatorId` 제거); `GET /api/users/:id/proposals` → `ProposalsResponse`; `POST /api/users/:id/proposals/:proposalId/answer {answer}` → `ProposalAnswerResponse`; `GET /api/meetings/:id/overview` → `MeetingOverview` (타입은 `src/shared/consent.ts`); 새 모임 채팅 브리핑 고정 문장 (`chat-bot.ts`, `bot-sentences.ts`); `MeetingScreen` → `LegacyMeetingScreen` / `MarineMeetingScreen`; `ProposalsSection` (`MatchScreen`에 `<ProposalsSection onChanged={reload} />`로 연결). `test/legacy-requests.test.ts` 1건을 새 모임 브리핑 1건 기대로 바꿈 |
| `fast/v4-w-weather` | `4eb9d99` | 완료 (타입검사만) | 됨 | `recheckWeather(app, operatorId?)` (`services/weather-watch.ts`); `POST /api/operator/data-mode {scenario}` → `DataModeResponse`; `POST /api/operator/weather/recheck` → `RecheckResponse`; `GET /api/meetings/:id/weather` → `MeetingWeatherView`; `WeatherWatchSection` |
| `fast/v4-w-baseball` | `216e807` | 완료 (타입검사만) | 됨 | `declareRainout(app, operatorId, gameId, {source})`, `gamesResponse(app)` (`services/baseball.ts`); `POST /api/operator/baseball/games/:gameId/rainout` → `RainoutResult`; `GET /api/baseball/games` → `BaseballGamesResponse` |
| `fast/v4-w-attendance` | `91addb7` | 완료 (타입검사만) | 됨 | `codeCheckin`, `getQrAttendance`, `checkinCode` (`services/qr-attendance.ts`); `POST /api/meetings/:id/checkin {code}`; `GET /api/meetings/:id/qr-attendance` → `QrAttendanceView`; `GET /api/operator/meetings/:id/checkin-code`; `QrAttendanceSection` |
| `fast/v4-w-settlement` | `56b7a29` | 완료 (타입검사만) | 됨 | `settleDueMeetings(app)`, `settleCurrentMeeting`, `isCurrentMeeting`, `noShowSettlementView` (`services/noshow-settlement.ts`, 시계 단계는 `meeting-clock.ts`에 연결됨); `GET /api/meetings/:id/settlement` → 새 모임은 `NoShowSettlementView`; `SettlementSection` |

각 브랜치의 worktree는 `C:/github/.devlyn-worktrees/innohack_2026/v4-<slug>`이며 지우지 않았다.

### 이미 병합된 주요 공용 조각 (fast/v4)

- `services/meetings.ts` `confirmMeeting(app, plan)`: 정책 스냅샷·전원 예치(전부 아니면 전무)·채팅방·출석 행을 한 트랜잭션에.
- `services/meeting-cancel.ts` `cancelMeetingForCause(app, id, {cause, detail, notice})`: 새 모임 취소의 유일한 경로, 전액 반환.
- `services/meeting-clock.ts` `processMeetingClock(app)`: 이전 모임 시계 + `settleDueMeetings`.
- `services/conditional-engine.ts` (순수 엔진 `runEngine`, `diagnose`), `services/proposals.ts` (`createProposal`, `recordAnswer`,
  `releaseProposal`, `markConfirmed`, `meetingPlanOf`, `listUserProposals`), `services/eligibility.ts` (`matchingRestriction`).
- `services/marine-data.ts` (합성 데이터 배치 `collectMarineData`, `assessActivity`, `travelEstimate`, `setDataMode`).
- `services/wallet.ts` (가입 지급 1회 `grantSignupTokens`, 관리자 재지급 `grantTokensByOperator`), `operatorRoute`.
- `test/marine-fixtures.ts`: `marineUser`, `insertMarineRequest`, `confirmedMarineMeeting`, `confirmedGameMeeting`.

## 3. 통합 때 챙길 점

- **우천취소된 경기의 대기 요청 재매칭 방지**: `declareRainout`은 그 경기의 대기 제안을 `invalidated`로 풀고 요청을 `waiting`으로
  돌린다. 매칭 실행이 `status`가 `scheduled`가 아니거나 이미 시작한 경기를 건너뛰는지 확인한다. 해제된 제안의 참여자에게는 알림이 없다.
- **`cancel_detail`의 `operatorId` 노출**: 우천취소·재판정 근거(`cancel_detail`)에 운영자 id가 들어 있다. 참여자에게 보내는
  모임 개요·기상 응답에서는 이 필드를 빼야 한다(`GET /api/meetings/:id/weather`의 `evidence`도 확인).
- **새 모임에도 동작하는 이전 방식 데모 경로**: 이전 모임용 경로가 새(policy version 2) 모임을 막지 않는다. 새 모임이면 거부하도록
  가드한다.
  - 정정 `/api/demo/meetings/:id/corrections/:userId`, 취소 `/api/demo/meetings/:id/cancel`, 노쇼 만들기 `/api/demo/meetings/:id/no-show`
    (`routes/settlement.ts`)
  - 출석 코드 조회 `GET /api/demo/meetings/:id/attendance` (`routes/attendance.ts`, demoRoute라 운영자 세션 없이 코드가 보인다)
  - 개인 취소 `POST /api/meetings/:id/cancel`도 이전 규칙으로 동작한다(범위 축소로 새 모임용 화면은 없음).
- **비어 있는 `BaseballSection`**: `src/client/screens/meeting/BaseballSection.tsx`는 아직 `return null` 틀이다. 경기·구역·합성 데이터 표시,
  우천 위험(`RainRiskBadge`), 우천취소 한 줄, 좌석 안내(`SeatGuide`)를 넣는다.
- **`RatingsSection` 스캐폴드 삭제**: 평점은 제외됐다. `src/client/screens/meeting/RatingsSection.tsx`를 지우고 참조가 없게 한다.
- 정산 단계는 `weather_state` 보류를 보지 않는다(범위 축소). 체크인은 `confirmed`가 아닌 모임을 거부한다.
- `docs/architecture.md`, `docs/demo-guide.md`, `README.md`는 아직 이전 제품 설명이 섞여 있다. 시연 문서는 한 장으로 새로 쓴다.

## 4. 남은 순서

1. 병합: `fast/v4-w-intake`, `fast/v4-w-consent`를 `fast/v4`에 병합한다. `routes/index.ts`, `src/shared/api.ts`, `MeetingScreen.tsx`에서
   충돌이 날 수 있다. 병합 후 `npm run typecheck` + `npm test`.
2. 데모 패널 버튼 4개(`src/client/screens/DemoPanel.tsx`): 매칭 다시 실행(`POST /api/operator/matching/run`),
   악천후로 전환·재판정(`POST /api/operator/data-mode` `{scenario:'storm-week'}` → `POST /api/operator/weather/recheck`),
   야구 우천취소(`POST /api/operator/baseball/games/:gameId/rainout`), 출석 코드 보기(`GET /api/operator/meetings/:id/checkin-code`).
   운영자 세션(`POST /api/demo/operator-session {enabled:true}`)이 필요하다.
3. 매칭 화면에 `ProposalsSection`(`src/client/screens/match/ProposalsSection.tsx`) 연결.
4. 테스트 5개, 흐름당 1건, 잔액 수치만 확인:
   - `test/marine-intake.test.ts` — 자연어(가짜 AI) → 확인 → 3명 등록 → 제안 → 전원 동의 → 각 90/10.
   - `test/marine-weather-cancel.test.ts` — 확정 모임 90/10 → 악천후 전환·재판정 → 각 100/0, 재실행해도 동일.
   - `test/marine-attendance.test.ts` — 2명 코드 입력 → 100/0, 1명은 90/10, 재입력해도 동일.
   - `test/marine-settlement.test.ts` — 1명 노쇼 → 102/102/90, 미배분 6, 예치 0, 재실행해도 동일.
   - `test/marine-demo.test.ts` — 야구 우천취소 → 각 100/0, 다른 경기는 90/10 유지 (+ 위 흐름의 연결 확인).
   (`test/marine-foundation.test.ts`, `marine-data`, `marine-matching`, `baseball-matching`은 이미 있다.)
5. 시연 순서 한 장(`docs/demo-guide.md`를 교체하거나 새 파일).
6. `npm run typecheck`, `npm test`, `npm run build`, `npm run scenario -- all`.
7. 독립 검증 1회(작성자 맥락을 모르는 검토자).
8. 끝나면 main 병합 명령만 보고: `git -C C:/github/innohack_2026 merge --no-ff fast/v4` (실행은 소유자가 한다).

## 5. 금지 사항

- devlyn 드레인 실행, `drain.lock` 우회, 큐 행·receipt·packet·capture·`refs/devlyn/*`·설치된 하네스 수정 금지.
- 메인 체크아웃 `C:/github/innohack_2026`과 그 미커밋 파일 3개(`docs/ideas-01.md`, `docs/weather-matching-policy.md`,
  `test/http-boundaries.test.ts`) 수정·스테이징·커밋 금지. 기존 devlyn worktree(특히 v3·v4의 t01) 금지.
- `.env`와 비밀값 읽기·출력·커밋 금지.
- push, PR, 배포, 터널 공개, 실제 결제 금지. 개발 서버는 기본이 아닌 포트로.
- `main`에 병합 금지(명령만 보고).
- 기존 사용자 데이터·장부 잔액·저장된 모임 정책 보존. 마이그레이션은 추가형만.
