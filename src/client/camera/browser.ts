// Browser implementation: getUserMedia + native QR detection or a lazy, local JS decoder.
import { loadQrDetector } from './decoder-choice.ts';
import type { FrameDetector, QrScanEnvironment } from './qr-scanner.ts';

async function canvasDetector(video: HTMLVideoElement): Promise<FrameDetector> {
  const { decodeQrPixels, qrFrameSize } = await import('./pixel-decoder.ts');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('CanvasUnavailable');
  return {
    async detect() {
      const { width, height } = qrFrameSize(video.videoWidth, video.videoHeight);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.drawImage(video, 0, 0, width, height);
      return decodeQrPixels(context.getImageData(0, 0, width, height));
    },
  };
}

export function createBrowserQrEnvironment(video: HTMLVideoElement): QrScanEnvironment<MediaStream> {
  // navigator.mediaDevices is undefined outside secure contexts even though the DOM lib types it as present.
  const mediaDevices: MediaDevices | undefined = navigator.mediaDevices;
  return {
    isSecureContext: window.isSecureContext,
    requestCamera:
      typeof mediaDevices?.getUserMedia === 'function' ? (constraints) => mediaDevices.getUserMedia(constraints) : null,
    loadDetector: () => loadQrDetector(video, Reflect.get(globalThis, 'BarcodeDetector'), () => canvasDetector(video)),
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
    isPreviewReady: () => video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0,
    schedule(run, ms) {
      const id = window.setTimeout(run, ms);
      return () => window.clearTimeout(id);
    },
  };
}
