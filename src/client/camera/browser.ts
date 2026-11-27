// Browser implementation of QrScanEnvironment: getUserMedia + native BarcodeDetector.
import type { FrameDetector, QrScanEnvironment } from './qr-scanner.ts';

// BarcodeDetector (Shape Detection API) is not in TypeScript's DOM lib; only what is used here.
interface NativeBarcodeDetector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}

interface NativeBarcodeDetectorConstructor {
  new (options: { formats: string[] }): NativeBarcodeDetector;
  getSupportedFormats(): Promise<string[]>;
}

function isBarcodeDetectorConstructor(value: unknown): value is NativeBarcodeDetectorConstructor {
  return typeof value === 'function' && 'getSupportedFormats' in value && typeof value.getSupportedFormats === 'function';
}

export function createBrowserQrEnvironment(video: HTMLVideoElement): QrScanEnvironment<MediaStream> {
  // navigator.mediaDevices is undefined outside secure contexts even though the DOM lib types it as present.
  const mediaDevices: MediaDevices | undefined = navigator.mediaDevices;
  return {
    isSecureContext: window.isSecureContext,
    requestCamera:
      typeof mediaDevices?.getUserMedia === 'function' ? (constraints) => mediaDevices.getUserMedia(constraints) : null,
    async loadDetector(): Promise<FrameDetector | null> {
      const Detector: unknown = Reflect.get(globalThis, 'BarcodeDetector');
      if (!isBarcodeDetectorConstructor(Detector)) return null;
      // Per the spec, an empty list means detection is unavailable on this platform.
      const formats = await Detector.getSupportedFormats();
      if (!formats.includes('qr_code')) return null;
      const detector = new Detector({ formats: ['qr_code'] });
      return { detect: () => detector.detect(video) };
    },
    async showPreview(stream) {
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
    },
    clearPreview() {
      video.pause();
      video.srcObject = null;
    },
    // detect() rejects with InvalidStateError while readyState is HAVE_NOTHING or HAVE_METADATA.
    isPreviewReady: () => video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0,
    schedule(run, ms) {
      const id = window.setTimeout(run, ms);
      return () => window.clearTimeout(id);
    },
  };
}
