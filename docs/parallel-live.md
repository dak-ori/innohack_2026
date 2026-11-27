# 병렬 구현: HTTPS 모드 (t10 R3)

## 범위와 현재 상태

- 브랜치: `codex/parallel-live`
- 워크트리: `C:/github/.devlyn-worktrees/innohack_2026/parallel-live`
- 기준: 승인된 `t03-matching`(`d90e467`) + 병렬 기상(`7e07482`) + 병렬 카메라(`ecc4e43`).
- `t10-live`의 **R3(휴대폰용 HTTPS 모드)만** 선행 구현했다. R1·R2·R4–R8(실시간 기상 연결, 체크인 화면의 스캔 연결, 통합 상태 행, `check:live`, `live-data` 시나리오, `docs/demo-guide.md`, 조립 검증)은 남아 있다. **t10 완료가 아니다.**
- 로컬 전용이다. 푸시·병합·PR·배포·터널·외부 공개를 하지 않았다. 큐·스펙·다른 워크트리는 건드리지 않았다.
- 실제 휴대폰·브라우저에서의 접속, 인증서 경고 화면, 카메라·GPS 권한은 **확인하지 않았다.** 확인한 것은 아래 "검증 결과"뿐이다.

## 변경 사항

| 파일 | 내용 |
|---|---|
| `package.json` | `start:https` 스크립트(`node src/server/main.ts --https`), 의존성 `selfsigned` |
| `src/server/http/local-cert.ts` | 자체 서명 인증서 생성·재사용·갱신·오류 처리 |
| `src/server/http/server.ts` | `createAppServer(app, client?, tls?)`가 같은 처리기로 `node:http` 또는 `node:https` 서버(`AppServer`)를 반환. `listen()`, `staticClient()` 추출 |
| `src/server/config.ts` | `--https`(0.0.0.0 바인딩, `--dev`와 함께 쓰면 오류) |
| `src/server/main.ts` | 인증서 준비 → 클라이언트 → DB → 서버 순서. HTTPS 주소·인증서 상태·지문·경고 출력. 포트 충돌 안내 |
| `src/server/http/lan.ts` | `lanAddresses()`(인증서 SAN과 주소 출력에 공용), `lanUrls(port, protocol)` |
| `src/server/http/cookies.ts`, `routes/auth.ts`, `routes/demo.ts` | TLS로 들어온 요청에만 세션 쿠키 `Secure` |
| `test/https.test.ts` | TLS 실제 연결·정적 파일·세션·인증서 수명주기 16건 |
| `test/demo.test.ts`, `test/lan-manifest.test.ts`, `test/helpers.ts` | 설정 기본값에 `https: false`, `lanUrls` 프로토콜 인자, 공용 `listen()` |
| `README.md`, `.env.example`, `docs/architecture.md` | 실행 방법, 경고, 전송 계층 계약 |

## 실행 방법

```bash
npm ci
npm run build
npm run start:https          # 기본 포트 3000. 다른 포트: .env의 PORT
```

출력 예(주소와 지문은 PC마다 다름):

```
부울경 매칭 데모 서버 실행 중 (데모 모드: 켜짐)
HTTPS https://192.168.219.42:3000
이 PC에서: https://127.0.0.1:3000
로컬 시연 전용 자체 서명 인증서 (새로 만듦), data/https/, 만료 2026-12-27T10:53:12.000Z
SHA-256 지문 75:64:...:C6
신뢰된 인증서가 아니므로 브라우저가 보안 경고를 표시합니다. 이 PC의 주소가 맞는지 확인한 뒤에만 계속하세요.
```

- 인증서: `data/https/cert.pem`, 개인 키: `data/https/key.pem`(POSIX에서 0600, Windows에서는 폴더 ACL을 따름). `data/`는 Git 제외다. 외부 `openssl`, 컴파일러, 전역 설치가 필요 없다(`selfsigned` 5.5 → Node WebCrypto).
- 유효 기간은 **실제 시각** 기준 생성 1시간 전부터 30일. 데모 시계(시간 넘기기)는 인증서에 영향을 주지 않는다.
- 재사용: 키·인증서가 짝이 맞고, 만료까지 하루 넘게 남고, `localhost`·`127.0.0.1`·현재 LAN IPv4를 모두 포함하면 그대로 쓴다. 만료 임박·아직 유효하지 않음·주소 변경이면 이유를 출력하고 새로 만든다. IPv4 수신과 일치하도록 PC 접속 주소는 `127.0.0.1`로 안내한다.
- 손상·한쪽 누락·짝 불일치이면 HTTP로 바꾸지 않고, 지울 폴더를 알려 주는 한국어 안내를 출력하고 종료(코드 1)한다. 파일 내용은 출력하지 않는다.
- 포트가 사용 중이면 `EADDRINUSE`와 함께 다른 서버를 끄거나 `PORT`를 바꾸라는 안내를 출력하고 종료한다.
- `npm run dev -- --https`는 지원하지 않는다(빌드된 앱 전용, 설정 오류로 안내).

## 휴대폰 접속 방법과 한계

1. PC와 휴대폰을 같은 Wi-Fi에 연결하고, PC 방화벽에서 Node.js의 사설 네트워크 접근을 허용한다.
2. 출력된 `HTTPS https://<ip>:<port>` 중 Wi-Fi 대역 주소를 `https://`까지 입력한다. `http://`로 열면 연결이 끊긴다(HTTP로 대신 제공하지 않음).
3. 브라우저가 인증서 경고를 표시한다. 자체 서명 인증서라 **정상적인 결과**이며, 신뢰된 인증 기관이 발급한 것이 아니다. 주소가 이 PC인지 확인한 뒤 브라우저의 고급/세부사항 메뉴에서 계속 진행한다. 메뉴 이름과 진행 허용 여부는 브라우저·OS·기기 관리 정책마다 다르며, 모든 휴대폰에서 진행할 수 있다고 보장하지 않는다. 필요하면 브라우저의 인증서 보기에서 SHA-256 지문을 실행 화면과 비교한다.
4. 인증서가 새로 만들어지면(30일 경과, IP 변경, 폴더 삭제) 경고를 다시 넘겨야 한다.

알려진 한계:

- 인증서를 휴대폰·PC에 신뢰 인증서로 설치하지 않으며, 그렇게 하라고 안내하지도 않는다. 앱은 OS·브라우저 신뢰 저장소나 권한을 바꾸지 않는다.
- 경고를 넘긴 `https://` 페이지는 일반적으로 보안 컨텍스트로 취급되지만, 카메라·GPS 권한 요청과 홈 화면 앱(standalone)·서비스 워커 동작은 브라우저마다 다를 수 있고 **실기기로 확인하지 않았다.**
- HSTS를 보내지 않는다. 같은 주소에서 나중에 `npm run start:lan`(HTTP)을 써도 막히지 않게 하기 위해서다.
- 개인 키는 이 PC의 로컬 시연에만 쓴다. 공유·커밋하지 않는다. 공개 배포나 신뢰된 인증서는 범위 밖이다.

## 병합 인계

이 브랜치는 t03 승인 트리 위에 있다. 드레인 브랜치·승인 상태는 수동으로 바꾸지 않고, 해당 작업의 전용 워크트리에서 cherry-pick한다.

```bash
git log --oneline -3 codex/parallel-live
git cherry-pick <HTTPS 커밋>
```

충돌 가능 지점: `src/server/main.ts`(서버 생성·출력), `src/server/http/server.ts`, `package.json`·`package-lock.json`(의존성 추가), README의 실행 표·휴대폰 절, `docs/architecture.md`의 Stack 표와 Runtime 절, `test/demo.test.ts`의 설정 기본값.

### t04(채팅·WebSocket)

- `createAppServer()`가 반환하는 `AppServer`(HTTP 또는 HTTPS)의 `upgrade` 이벤트에 붙인다. 두 서버 모두 같은 인자로 `upgrade`를 내보낸다. 별도 서버·포트·프록시를 만들지 않는다. `main.ts`에서 `createAppServer` 직후, `listen` 전에 연결하고 테스트도 같은 함수를 쓴다.
- 클라이언트는 `location.protocol === 'https:' ? 'wss:' : 'ws:'`와 `location.host`로 주소를 만든다. HTTPS 페이지에서 `ws://`는 혼합 콘텐츠로 차단된다.
- 세션은 기존 `readCookie(req, SESSION_COOKIE)`로 읽는다. HTTPS에서는 쿠키가 `Secure`이며 `wss://`에 함께 전송된다. 업그레이드 시 `Origin` 검사를 한다면 스킴까지 비교한다(`https://<host>`).
- `test/https.test.ts`의 TLS 서버 구성(임시 인증서 + `createAppServer(app, client, cert)` + `listen`)을 재사용해 `wss://` 연결 테스트를 추가할 수 있다. 인증서 검증은 `ca: cert.cert`로 켠 채로 둔다.

### t05(출석 화면)·t10 R2

- 카메라 QR 스캔과 기기 위치(GPS)는 휴대폰에서 이 HTTPS 모드에서만 시도할 수 있다. LAN HTTP에서는 기존 카메라 컴포넌트가 `insecure-context`를 안내하고 직접 입력이 남는다. 위치 출처 라벨은 서버가 기록한 출처로 정한다.
- 서버 쪽 출석 API에는 HTTPS 전용 분기가 필요 없다. 같은 라우터가 두 모드를 처리한다.

### t09(데모 가이드)에 넣을 t10 절

`docs/demo-guide.md`는 t09가 소유한다. 이 브랜치는 만들지 않았다. 다음 내용을 가이드에 옮긴다(README "휴대폰에서 HTTPS로 접속하기"와 위 "휴대폰 접속 방법과 한계"가 원문).

1. HTTPS로 휴대폰 열기: `npm run build` → `npm run start:https` → `HTTPS https://<ip>:<port>` 주소 입력(`https://` 포함).
2. 인증서 경고: 로컬 시연 전용 자체 서명 인증서라 경고가 나오는 것이 정상, 주소 확인 후 진행, 브라우저마다 다름, 지문 비교, 신뢰 저장소에 설치하지 않음.
3. 인증서 수명: 실제 시각 30일, 주소 변경 시 재생성, 손상 시 `data/https` 삭제 후 재실행.
4. 카메라·GPS: HTTPS(또는 PC의 localhost)에서만 시도, LAN HTTP에서는 직접 입력·데모 위치로 진행. 실기기 확인 결과는 t10에서 확인한 사실만 기록한다.

### t10에 남은 일

- R2: 체크인 화면에 카메라 컴포넌트 연결, 실기기 HTTPS 스캔 확인.
- R4: 통합 상태 행(기상·해황, 위치, 카메라), `check:live`.
- R7: README 실제·모의 표, `.env.example`, 데모 가이드 최종 반영.
- R8: 조립된 트리에서 전체 명령과 모든 시나리오 재검증.

## 최초 HTTPS 커밋 검증 결과

실행 전 예측: 타입 검사 통과, `npm test` = 기존 + HTTPS 16건 전부 통과, 빌드 성공, 시나리오 전부 통과.

실제 결과(이 브랜치, Windows 10, Node 24):

- `npm ci --no-audit --no-fund`: 성공, 컴파일 단계 없음.
- `npm run typecheck`: 성공.
- `node --test test/https.test.ts test/lan-manifest.test.ts`: 19/19 성공(첫 실행에서 테스트 자체의 시각 설정 오류 1건을 고침: 미래 시각으로 갱신한 뒤 실제 현재 시각으로 다시 불러 "아직 유효하지 않음" 분기가 정상 동작한 것).
- 변이 확인: `Secure` 플래그 제거 → 세션 테스트 실패, 주소 포함 검사 제거 → 갱신 테스트 실패. 원복 후 통과.
- `npm test`: 첫 실행 164/165 — 기존 `test/demo.test.ts`가 설정 객체 전체를 비교해 새 `https: false` 필드로 실패(예측 누락). 기대값을 새 계약으로 고친 뒤 165/165 성공.
- `npm run build`: 성공.
- `npm run scenario -- all`: `SCENARIOS ALL PASS (5/5)`.
- 수동 실행: `PORT=3943 npm run start:https`가 `HTTPS https://<ip>:3943` 3줄, `이 PC에서: https://localhost:3943`, 인증서 생성·지문·경고를 출력. 생성된 인증서를 CA로 지정해 **검증을 켠 채** `localhost`, `127.0.0.1`, LAN IPv4 3개 모두에서 `/api/health` 200, `/`에서 빌드된 `index.html` 200. 재실행 시 "기존 인증서 사용"과 같은 지문. 종료 후 포트 해제 확인. 이 수동 실행에서 생긴 `data/`·`dist/`는 지웠다.
- 테스트 임시 폴더(`bu-https-*`)는 남지 않았다.

실기기(휴대폰) 접속·경고 화면·카메라·GPS는 확인하지 않았다.

## HTTPS 검토 후 보완

- IPv4 수신 주소와 일치하도록 PC 접속 안내를 `https://127.0.0.1:<port>`로 변경했다. 인증서의 필수 주소에서도 사용하지 않는 `::1`을 제외했다.
- 키·인증서 읽기 I/O 실패도 안전한 `CertificateError`로 변환한다. 읽을 수 없는 경로·권한 확인 방법을 안내하고 기존 파일은 보존한다.
- `start:lan`의 기존 `LAN http://...` 출력은 유지된다(최초 커밋에도 이미 이 접두사가 반영되어 있음).
- `node --test test/https.test.ts test/lan-manifest.test.ts`: 21/21 통과. 읽을 수 없는 키·인증서 경로를 각각 디렉터리로 만들어 실패 처리와 나머지 파일 보존을 검증했다.
- `.env` 없이 소스·빌드만 복사한 임시 프로젝트에서 실제 진입점을 실행했다. `--https`의 IPv4 접속 안내, 생성한 인증서를 CA로 지정한 API·클라이언트 200, `--lan`의 `LAN http://...` 접두사와 API 200을 확인했다. 자식 서버를 종료하고 임시 프로젝트를 삭제했다. 재현 스크립트: 이 워크트리의 Git 제외 경로 `.devlyn/check-launch.mjs`.

## QR 호환성 후속 작업

`docs/parallel-camera.md`에 순수 JS 디코더와 통합 절차를 정리했다. 네이티브 QR API가 없을 때 로컬 ZXing 디코더를 동적으로 불러오며 프레임은 긴 변 640px, 인식 종료 후 250ms 간격으로 제한한다. 서버 API·위치 조회·출석 제출은 추가하지 않았다. 화면 연결·통합 상태 표시는 여전히 t05·t10에서 조립해야 한다.

최종 트리의 검증: `npm ci`, 타입 검사, 전체 테스트 175/175, 빌드, 시나리오 5/5 성공. QR 컴포넌트의 별도 번들 생성과 픽셀 fixture 실행도 성공했다. 휴대폰·실제 브라우저 검증은 하지 않았다.
