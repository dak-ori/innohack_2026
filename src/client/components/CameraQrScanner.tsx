// Venue code entry: typed "현장 QR 코드 입력" that always works, plus an optional camera "QR 스캔".
// A scan only fills the code. It does not check in, submit anything or read the location.
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { createBrowserQrEnvironment } from '../camera/browser.ts';
import { createQrScanner, type QrScanFailure, type QrScanner, type QrScanState } from '../camera/qr-scanner.ts';
import { Button, Field, Notice } from './ui.tsx';
import './CameraQrScanner.css';

export const FAILURE_MESSAGES: Record<QrScanFailure, string> = {
  'insecure-context':
    '보안 연결(HTTPS)이 아닌 주소에서는 브라우저가 카메라를 허용하지 않습니다. HTTPS 주소로 접속해 주세요.',
  'camera-unsupported': '이 브라우저는 카메라 사용을 지원하지 않습니다.',
  'decoder-unsupported': '이 브라우저는 QR 코드 인식을 지원하지 않습니다.',
  'permission-denied':
    '카메라 권한이 거부되었습니다. 브라우저 설정에서 이 사이트의 카메라를 허용한 뒤 다시 시도해 주세요.',
  'no-camera': '사용할 수 있는 카메라를 찾지 못했습니다.',
  'camera-busy': '카메라를 켤 수 없습니다. 다른 앱이 카메라를 사용 중인지 확인해 주세요.',
  'camera-ended': '카메라 연결이 끊어졌습니다.',
  'camera-failed': '카메라를 시작하지 못했습니다.',
  'decoder-failed': 'QR 코드를 인식하는 중 오류가 발생했습니다.',
};

export interface CameraQrScannerProps {
  /** Current venue code. */
  value: string;
  /** Called with typed text and with a scanned code. */
  onChange: (code: string, source?: 'camera' | 'typed') => void;
  /** Optional: every scan state change, for an integration status row. */
  onStatusChange?: (state: QrScanState) => void;
  /** Korean validation message for the code (for example from the check-in API). */
  error?: string;
}

export function CameraQrScanner({ value, onChange, onStatusChange, error }: CameraQrScannerProps) {
  const inputId = useId();
  const videoRef = useRef<HTMLVideoElement>(null);
  const scannerRef = useRef<QrScanner | null>(null);
  const [scan, setScan] = useState<QrScanState>({ status: 'idle' });

  const handleState = useEffectEvent((next: QrScanState) => {
    setScan(next);
    onStatusChange?.(next);
    if (next.status === 'detected') onChange(next.code, 'camera');
  });

  useEffect(() => {
    const video = videoRef.current;
    if (!video) throw new Error('CameraQrScanner: preview video is not mounted');
    const scanner = createQrScanner(createBrowserQrEnvironment(video), handleState);
    scannerRef.current = scanner;
    const stop = () => scanner.stop();
    const stopWhenHidden = () => {
      if (document.visibilityState === 'hidden') scanner.stop();
    };
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', stopWhenHidden);
    return () => {
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', stopWhenHidden);
      scanner.dispose();
      scannerRef.current = null;
    };
  }, []);

  const active = scan.status === 'starting' || scan.status === 'scanning';

  return (
    <div className="qr-entry stack">
      <Field label="현장 QR 코드 입력" htmlFor={inputId} error={error}>
        <input
          id={inputId}
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value, 'typed')}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${inputId}-error` : undefined}
        />
      </Field>
      <div className="button-row">
        {active ? (
          <Button variant="secondary" onClick={() => scannerRef.current?.stop()}>
            스캔 중지
          </Button>
        ) : (
          <Button variant="secondary" onClick={() => scannerRef.current?.start()}>
            QR 스캔
          </Button>
        )}
      </div>
      <div className="qr-entry-preview" hidden={!active}>
        <video ref={videoRef} muted playsInline aria-label="QR 스캔 카메라 미리보기" />
      </div>
      <ScanNotice scan={scan} />
    </div>
  );
}

function ScanNotice({ scan }: { scan: QrScanState }) {
  switch (scan.status) {
    case 'idle':
      return null;
    case 'starting':
      return <Notice>카메라를 준비하고 있습니다. 권한 요청이 보이면 허용해 주세요.</Notice>;
    case 'scanning':
      return <Notice>카메라에 현장 QR 코드를 비춰 주세요.</Notice>;
    case 'detected':
      return (
        <Notice tone="success">
          QR 코드를 읽어 입력란에 넣었습니다. 출석은 아직 처리되지 않았으니 코드를 확인한 뒤 진행해 주세요.
        </Notice>
      );
    case 'failed':
      return (
        <Notice tone="error">
          <span>{FAILURE_MESSAGES[scan.reason]} 현장 QR 코드는 입력란에 직접 입력할 수 있습니다.</span>
          {scan.detail && <span className="small">오류 이름: {scan.detail}</span>}
        </Notice>
      );
  }
}
