// Loaded only after a scan is requested and native QR detection is unavailable.
import {
  BinaryBitmap,
  ChecksumException,
  FormatException,
  HybridBinarizer,
  NotFoundException,
  QRCodeReader,
  RGBLuminanceSource,
} from '@zxing/library';

export const MAX_QR_FRAME_EDGE = 640;

export interface QrPixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** Bound decoding work without upscaling a small camera preview. */
export function qrFrameSize(width: number, height: number): { width: number; height: number } {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('Invalid QR frame dimensions');
  }
  const scale = Math.min(1, MAX_QR_FRAME_EDGE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Decode local RGBA pixels; frames never leave the device. Unreadable QR frames are normal. */
export function decodeQrPixels(frame: QrPixels): readonly { rawValue: string }[] {
  const { width, height, data } = frame;
  qrFrameSize(width, height);
  if (width > MAX_QR_FRAME_EDGE || height > MAX_QR_FRAME_EDGE || data.length !== width * height * 4) {
    throw new RangeError('Invalid QR frame buffer');
  }
  const luminance = new Uint8ClampedArray(width * height);
  for (let pixel = 0; pixel < luminance.length; pixel += 1) {
    const offset = pixel * 4;
    const gray = (data[offset]! + 2 * data[offset + 1]! + data[offset + 2]!) / 4;
    const alpha = data[offset + 3]! / 255;
    luminance[pixel] = gray * alpha + 255 * (1 - alpha);
  }
  const reader = new QRCodeReader();
  try {
    const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(luminance, width, height)));
    return [{ rawValue: reader.decode(bitmap).getText() }];
  } catch (error) {
    if (error instanceof NotFoundException || error instanceof ChecksumException || error instanceof FormatException) {
      return [];
    }
    throw error;
  } finally {
    reader.reset();
  }
}
