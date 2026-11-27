import type { FrameDetector } from './qr-scanner.ts';

interface NativeDetectorConstructor<Source> {
  new (options: { formats: string[] }): { detect(source: Source): ReturnType<FrameDetector['detect']> };
  getSupportedFormats(): Promise<string[]>;
}

function isNativeDetector<Source>(value: unknown): value is NativeDetectorConstructor<Source> {
  return typeof value === 'function' && 'getSupportedFormats' in value && typeof value.getSupportedFormats === 'function';
}

/** Probe native support before loading the bundled decoder. A broken capability probe also falls back. */
export async function loadQrDetector<Source>(
  source: Source,
  candidate: unknown,
  fallback: () => Promise<FrameDetector>,
): Promise<FrameDetector> {
  if (isNativeDetector<Source>(candidate)) {
    try {
      if ((await candidate.getSupportedFormats()).includes('qr_code')) {
        const detector = new candidate({ formats: ['qr_code'] });
        return { detect: () => detector.detect(source) };
      }
    } catch {
      // Some platforms expose the constructor but cannot initialize it. No camera is open yet.
    }
  }
  return fallback();
}
