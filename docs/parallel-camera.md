# 병렬 구현: 카메라 QR 스캔

## 범위와 현재 상태

- 브랜치: `codex/parallel-camera`
- 워크트리: `C:/github/.devlyn-worktrees/innohack_2026/parallel-camera`
- 기준: `39e543c` (병렬 기상 작업 완료 커밋, t02 승인 트리 위).
- `t10-live` R2(카메라 QR 스캔)를 위한 **독립 컴포넌트와 카메라 제어기**만 선행 구현했다. 화면·라우트·API에 연결하지 않았고 **t10 R2 완료가 아니다**.
- 기존 추적 파일, `package.json`, 잠금 파일, 스타일, 라우트, 큐·스펙 파일은 수정하지 않았다. 새 의존성은 없다. `main`에 병합하거나 푸시하지 않았다.
- t05의 체크인 화면이 아직 없으므로 백엔드 API를 만들거나 추측하지 않았다.

## 추가한 파일

| 파일 | 역할 |
|---|---|
| `src/client/camera/qr-scanner.ts` | DOM 없는 스캔 수명주기 제어기. 브라우저 기능은 주입된 환경으로 받는다. |
| `src/client/camera/browser.ts` | 실제 브라우저 환경: `getUserMedia`, 네이티브 `BarcodeDetector`, `<video>` 미리보기, 타이머. |
| `src/client/components/CameraQrScanner.tsx` | "현장 QR 코드 입력" 입력란 + "QR 스캔" 버튼 + 미리보기 + 상태 안내. |
| `src/client/components/CameraQrScanner.css` | 미리보기 영역 스타일(기존 토큰만 사용). |
| `test/camera-qr.test.ts` | 가짜 환경으로 제어기 수명주기·실패·경쟁 상태 검사 30건. |
| `docs/parallel-camera.md` | 이 문서. |

## 컴포넌트 계약

```tsx
import { CameraQrScanner } from '../components/CameraQrScanner.tsx';

<CameraQrScanner
  value={code}                 // 현재 코드(제어 컴포넌트)
  onChange={setCode}           // 직접 입력과 스캔 결과 모두 이 함수로 전달
  onStatusChange={setScan}     // 선택: 스캔 상태 변화(통합 상태 행 등)
  error={fieldErrors.code}     // 선택: 서버 검증 오류(한국어)
/>
```

`onStatusChange`가 받는 `QrScanState`(`src/client/camera/qr-scanner.ts`):

| status | 의미 |
|---|---|
| `idle` | 대기(처음, 중지, 페이지 숨김 후) |
| `starting` | 디코더 확인·카메라 권한 대기·미리보기 시작 중. 이 상태에서도 "스캔 중지" 가능 |
| `scanning` | 미리보기 표시, 프레임 인식 중 |
| `detected` (`code`) | 코드 인식. 카메라는 이미 해제됨. `onChange(code)`가 한 번 호출됨 |
| `failed` (`reason`, `detail?`) | 실패. `detail`은 DOMException 이름(예: `NotReadableError`) |

`reason`과 화면 문구:

| reason | 조건 | 화면 |
|---|---|---|
| `insecure-context` | `window.isSecureContext`가 거짓(LAN의 `http://` 주소) | HTTPS 주소로 접속 안내 |
| `camera-unsupported` | 보안 연결이지만 `navigator.mediaDevices.getUserMedia` 없음 | 카메라 미지원 |
| `decoder-unsupported` | `BarcodeDetector` 없음 또는 `getSupportedFormats()`에 `qr_code` 없음 | QR 인식 미지원 |
| `permission-denied` | `NotAllowedError`, `SecurityError` | 권한 거부, 설정 안내 |
| `no-camera` | `NotFoundError`, `OverconstrainedError` | 카메라 없음 |
| `camera-busy` | `NotReadableError` | 다른 앱 사용 중 확인 |
| `camera-ended` | 스캔 중 모든 트랙이 `ended` | 연결 끊김 |
| `camera-failed` | 그 밖의 `getUserMedia`·`play()` 오류 | 시작 실패 + 오류 이름 |
| `decoder-failed` | 디코더 로드 또는 `detect()` 오류 | 인식 오류 + 오류 이름 |

모든 실패 문구 뒤에 "현장 QR 코드는 입력란에 직접 입력할 수 있습니다."가 붙는다. 입력란은 카메라 상태와 관계없이 항상 표시되고 비활성화되지 않는다.

## 동작 규칙

- 마운트할 때 카메라나 디코더를 요청하지 않는다. "QR 스캔"을 눌러야 시작한다.
- 확인 순서: 보안 연결 → 카메라 API → QR 디코더 → 카메라 권한. 디코더가 없으면 카메라 권한을 묻지 않는다.
- 제약 조건: `{ audio: false, video: { facingMode: { ideal: 'environment' } } }`. 후면 카메라를 선호하지만 강제하지 않으므로 전면 카메라만 있는 기기도 동작한다.
- 미리보기 `<video>`는 `muted`, `playsInline`. 프레임 준비(`readyState >= HAVE_CURRENT_DATA`, 폭 > 0) 전에는 `detect()`를 호출하지 않는다.
- 프레임 인식은 한 번에 하나만 실행하고, 끝난 뒤 250ms(`SCAN_INTERVAL_MS`) 후 다음 인식을 예약한다. 빈 결과·공백 값이면 계속 스캔한다.
- 첫 비어 있지 않은 값을 앞뒤 공백만 제거해 문자열로 넘긴다. URL이어도 열지 않고 HTML로 해석하지 않는다(React 텍스트 렌더링).
- 인식 성공, 중지, 실패, 재시작, 언마운트, `pagehide`, `visibilitychange`(hidden)에서 모든 트랙을 `stop()`하고 미리보기를 비운다. 정리는 여러 번 호출해도 안전하다.
- 세션 번호로 비동기 경쟁을 막는다: 권한 대기 중 취소 후 늦게 도착한 스트림은 즉시 해제되고 미리보기·상태 변경이 없다. 이전 세션의 `play()`·`detect()` 결과나 오류는 새 상태를 덮어쓰지 않는다. 재시작해도 인식 루프가 겹치지 않는다.
- **스캔은 코드만 채운다.** 출석 처리, 거래 전송, 위치 조회, "모의 출석 기록"/실제 기록 표시를 하지 않는다. 코드·참가자·위치 검증은 백엔드 출석 API가 맡는다.

## 브라우저 지원과 한계

- QR 인식은 네이티브 [Shape Detection API `BarcodeDetector`](https://wicg.github.io/shape-detection-api/)만 사용한다(새 의존성 없음). 보안 컨텍스트 전용이다. [MDN 호환성 데이터](https://github.com/mdn/browser-compat-data/blob/main/api/BarcodeDetector.json)(2026-11-27 확인): Android Chrome 83 이상 지원, 데스크톱 Chrome·Edge는 macOS·ChromeOS에서만 지원(Windows·Linux 미지원), Firefox 미지원, Safari 17 이상은 "Shape Detection API" 설정을 켰을 때만 지원(iOS 포함 기본값으로는 미지원). 미지원 브라우저에서는 `decoder-unsupported`로 안내하고 직접 입력을 쓴다. 시연 휴대폰에서 실제 동작을 확인해야 한다.
- `getUserMedia`는 [보안 컨텍스트에서만 노출](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)된다. 현재 `npm run start:lan`의 `http://192.168.x.x` 주소에서는 항상 `insecure-context`가 된다. 휴대폰 카메라에는 t10의 `npm run start:https`가 필요하다. `localhost`는 보안 컨텍스트다.
- 사양상 `detect()`는 영상이 `HAVE_NOTHING`/`HAVE_METADATA`이면 `InvalidStateError`로 거부되므로 준비 여부를 먼저 확인한다.
- 순수 JS 디코더(예: jsQR)를 추가하면 iOS도 지원할 수 있지만 의존성 추가가 필요해 이 작업 범위에서 제외했다. 필요하면 t10에서 `loadDetector()`만 교체하면 된다(스펙 허용: 순수 JS 또는 브라우저 API).

## t05·t10 통합 절차

해당 작업의 전용 워크트리에서 이 브랜치의 구현 커밋을 cherry-pick한다. 드레인 브랜치나 승인 상태는 수동으로 바꾸지 않는다.

```bash
git log -1 codex/parallel-camera
git cherry-pick codex/parallel-camera
```

**t05(출석)**: 체크인 화면의 직접 입력란 자리에 이 컴포넌트를 둔다.

1. 화면 상태 `const [code, setCode] = useState('')`를 `value`/`onChange`에 연결한다. 제출 버튼과 위치 출처(기기 위치·데모 위치) 선택은 화면이 따로 가진다. 스캔으로 자동 제출하지 않는다.
2. 제출은 기존 규칙대로 `api('POST', ...)`로 보내고 `ApiError.fields`의 코드 오류를 `error`로 넘긴다. 코드·참가자·위치 검증은 서버 서비스가 한다.
3. 컴포넌트는 출석 라벨을 표시하지 않는다. "모의 출석 기록"/"기기 위치" 라벨은 서버 응답의 위치 출처에 따라 화면이 표시한다.

**t10(R2·R4)**:

1. HTTPS 모드(R3)로 열었을 때 휴대폰에서 스캔이 되는지 실기기로 확인한다.
2. R2 "기기 위치와 함께 스캔한 코드는 모의 기록으로 표시하지 않는다": 라벨은 서버가 기록한 위치 출처로 결정한다. 스캔 여부만으로 실제 기록이라고 표시하지 않는다.
3. R4 카메라 상태 행: `onStatusChange`의 마지막 상태를 사용한다. 예를 들어 `scanning`/`detected`는 "실제", `failed`는 `reason`과 문구를 전환 사유로 표시한다. 상태를 서버로 보낼지는 t10에서 정한다. 이 브랜치에는 서버 상태 API가 없다.
4. `docs/demo-guide.md`(t09)와 README의 실제·모의 표에 카메라 QR 지원 브라우저와 HTTPS 필요 조건을 반영한다.

## 검증 결과

예측(실행 전): 타입 검사 통과, 대상 테스트 30/30, 전체 테스트는 기준 91 + 30 = 121/121, 빌드 성공.

이 브랜치(`39e543c` 기준)에서 실제 실행 결과:

- `npm ci --no-audit --no-fund`: 성공(34개 패키지).
- `npm run typecheck`: 성공(서버·테스트 설정은 DOM 없는 제어기를, 클라이언트 설정은 컴포넌트·브라우저 환경을 검사).
- `node --test test/camera-qr.test.ts`: 30/30 성공.
- 변이 확인: 늦게 도착한 스트림 해제 코드를 지우면 2건, `detect()` 이후 세션 검사를 지우면 1건 실패. 원복 후 30/30.
- `npm test`: 121/121 성공.
- `npm run build`: 성공. 컴포넌트가 아직 어떤 화면에도 연결되지 않아 번들에는 포함되지 않는다.

테스트는 가짜 스트림·디코더·타이머로 순서, 정리, 오류 분류만 증명한다. **실제 기기에서 카메라 권한, 후면 카메라 선택, QR 인식, HTTPS 접속, GPS는 아직 검증하지 않았다.** 이것들은 t10에서 실기기로 확인해야 한다.
