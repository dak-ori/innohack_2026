# 병렬 구현: 카메라 QR 스캔

## 범위와 현재 상태

- 현재 브랜치: `codex/parallel-live`, 워크트리: `C:/github/.devlyn-worktrees/innohack_2026/parallel-live`.
- 최초 카메라 구현: `codex/parallel-camera`의 `9c2617e`(t02 + 기상 기준). 현재 트리는 t03 + 기상 + 카메라 + HTTPS 위에서 순수 JS 디코더를 추가했다.
- `t10-live` R2(카메라 QR 스캔)를 위한 **독립 컴포넌트와 카메라 제어기**만 선행 구현했다. 화면·라우트·API에 연결하지 않았고 **t10 R2 완료가 아니다**.
- 순수 JS 의존성 `@zxing/library`를 추가했다. 큐·스펙 파일은 수정하지 않았으며 `main`에 병합하거나 푸시하지 않았다.
- t05의 체크인 화면이 아직 없으므로 백엔드 API를 만들거나 추측하지 않았다.

## 추가한 파일

| 파일 | 역할 |
|---|---|
| `src/client/camera/qr-scanner.ts` | DOM 없는 스캔 수명주기 제어기. 브라우저 기능은 주입된 환경으로 받는다. |
| `src/client/camera/browser.ts` | 실제 브라우저 환경: `getUserMedia`, 네이티브 또는 Canvas 프레임 인식, `<video>` 미리보기, 타이머. |
| `src/client/camera/decoder-choice.ts` | 네이티브 QR 지원 확인 후 필요할 때 JS 디코더 로드. |
| `src/client/camera/pixel-decoder.ts` | RGBA → 밝기 변환, ZXing QR 인식, 프레임 크기 제한. |
| `src/client/components/CameraQrScanner.tsx` | "현장 QR 코드 입력" 입력란 + "QR 스캔" 버튼 + 미리보기 + 상태 안내. |
| `src/client/components/CameraQrScanner.css` | 미리보기 영역 스타일(기존 토큰만 사용). |
| `test/camera-qr.test.ts` | 가짜 환경으로 제어기 수명주기·실패·경쟁 상태 검사 30건. |
| `test/qr-pixels.test.ts` | 실제 QR 픽셀 인식·회전·빈 프레임·디코더 선택 검사 8건. |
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
| `decoder-unsupported` | 주입된 환경이 디코더 없음(`null`)을 반환. 현재 브라우저 구현은 네이티브 미지원 시 JS 인식을 사용 | QR 인식 미지원 |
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
- 미리보기 `<video>`는 `muted`, `playsInline`. 프레임 준비(`readyState >= HAVE_CURRENT_DATA`, 폭·높이 > 0) 전에는 `detect()`를 호출하지 않는다.
- 프레임 인식은 한 번에 하나만 실행하고, 끝난 뒤 250ms(`SCAN_INTERVAL_MS`) 후 다음 인식을 예약한다. 빈 결과·공백 값이면 계속 스캔한다.
- 첫 비어 있지 않은 값을 앞뒤 공백만 제거해 문자열로 넘긴다. URL이어도 열지 않고 HTML로 해석하지 않는다(React 텍스트 렌더링).
- 인식 성공, 중지, 실패, 재시작, 언마운트, `pagehide`, `visibilitychange`(hidden)에서 모든 트랙을 `stop()`하고 미리보기를 비운다. 정리는 여러 번 호출해도 안전하다.
- 세션 번호로 비동기 경쟁을 막는다: 권한 대기 중 취소 후 늦게 도착한 스트림은 즉시 해제되고 미리보기·상태 변경이 없다. 이전 세션의 `play()`·`detect()` 결과나 오류는 새 상태를 덮어쓰지 않는다. 재시작해도 인식 루프가 겹치지 않는다.
- **스캔은 코드만 채운다.** 출석 처리, 거래 전송, 위치 조회, "모의 출석 기록"/실제 기록 표시를 하지 않는다. 코드·참가자·위치 검증은 백엔드 출석 API가 맡는다.

## 브라우저 지원과 한계

- 네이티브 [Shape Detection API `BarcodeDetector`](https://wicg.github.io/shape-detection-api/)가 `qr_code`를 지원하면 우선 사용한다. API 없음·QR 미지원·기능 확인 또는 생성 실패 시 앱에 포함된 [`@zxing/library`](https://github.com/zxing-js/library) 순수 JS QR 디코더를 동적으로 불러온다. `BarcodeDetector`의 부재만으로 스캔을 포기하지 않는다. 기기·브라우저별 실제 동작은 아직 확인하지 않았다.
- JS 경로는 Canvas로 현재 비디오 프레임을 읽고 긴 변 최대 640px로 비례 축소한다(작은 프레임 확대 없음). RGBA를 밝기로 변환한 뒤 QR만 인식한다. 픽셀·영상은 전송하지 않고 CDN도 사용하지 않는다. 첫 스캔 때 같은 앱의 디코더 번들만 불러온다.
- 빈 프레임·읽을 수 없는 QR(`NotFoundException`, `FormatException`, `ChecksumException`)은 다음 프레임을 기다린다. 다른 오류, Canvas 실패, 번들 로드 실패, 네이티브 실행 오류는 `decoder-failed`로 표시하며 카메라를 해제한다. 크기·버퍼 오류도 숨기지 않는다.
- `getUserMedia`는 [보안 컨텍스트에서만 노출](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)된다. 현재 `npm run start:lan`의 `http://192.168.x.x` 주소에서는 항상 `insecure-context`가 된다. 휴대폰 카메라에는 t10의 `npm run start:https`가 필요하다. `localhost`는 보안 컨텍스트다.
- 사양상 `detect()`는 영상이 `HAVE_NOTHING`/`HAVE_METADATA`이면 `InvalidStateError`로 거부되므로 준비 여부를 먼저 확인한다.

## t05·t10 통합 절차

해당 작업의 전용 워크트리에서 이 브랜치의 구현 커밋을 cherry-pick한다. 드레인 브랜치나 승인 상태는 수동으로 바꾸지 않는다.

```bash
git cherry-pick 9c2617e
# 이어서 codex/parallel-live의 QR 호환성 커밋 적용(.devlyn/parallel-live.md 인계 참조)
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

## 최초 네이티브 구현 검증 결과

예측(실행 전): 타입 검사 통과, 대상 테스트 30/30, 전체 테스트는 기준 91 + 30 = 121/121, 빌드 성공.

이 브랜치(`39e543c` 기준)에서 실제 실행 결과:

- `npm ci --no-audit --no-fund`: 성공(34개 패키지).
- `npm run typecheck`: 성공(서버·테스트 설정은 DOM 없는 제어기를, 클라이언트 설정은 컴포넌트·브라우저 환경을 검사).
- `node --test test/camera-qr.test.ts`: 30/30 성공.
- 변이 확인: 늦게 도착한 스트림 해제 코드를 지우면 2건, `detect()` 이후 세션 검사를 지우면 1건 실패. 원복 후 30/30.
- `npm test`: 121/121 성공.
- `npm run build`: 성공. 컴포넌트가 아직 어떤 화면에도 연결되지 않아 번들에는 포함되지 않는다.

테스트는 가짜 스트림·디코더·타이머로 순서, 정리, 오류 분류만 증명한다. **실제 기기에서 카메라 권한, 후면 카메라 선택, QR 인식, HTTPS 접속, GPS는 아직 검증하지 않았다.** 이것들은 t10에서 실기기로 확인해야 한다.

## 순수 JS 디코더 추가 후 검증

- `npm ci --no-audit --no-fund`: 성공, 잠금 파일 기준 60개 패키지 설치, 컴파일 단계 없음.
- `npm run typecheck`, `npm run build`: 성공.
- `test/qr-pixels.test.ts`: 8/8 통과. 실제 인코더가 만든 컬러 RGBA 프레임의 코드·회전·URL, 빈/투명/잘린 프레임, 크기 제한, 네이티브 선택·전환·오류 전파를 검사한다.
- `npm test`: 175/175 통과(기존 카메라 수명주기 30건 포함). `npm run scenario -- all`: 5/5 통과.
- 일반 앱은 아직 카메라 화면을 사용하지 않으므로 별도 Vite 라이브러리 진입점에서 `CameraQrScanner`와 브라우저 어댑터를 빌드했다. 생성된 앱 번들을 Node에서 실행하고 Canvas 경계만 픽셀 fixture로 제공했을 때 네이티브 API 없이 `BUNDLED-QR-OK`를 읽었다. 동적 디코더 청크는 gzip 약 134kB(해당 라이브러리 빌드 기준)였다. 재현 스크립트는 이 워크트리의 Git 제외 경로 `.devlyn/check-qr-bundle.mjs`에 남겼다.
- 이 확인은 실제 브라우저 실행이나 카메라 촬영 검증이 아니다. 실기기 HTTPS 권한·인식과 t05 화면 연결은 통합 단계에 남아 있다.
