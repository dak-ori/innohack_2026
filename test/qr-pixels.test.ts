import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BarcodeFormat, QRCodeWriter } from '@zxing/library';
import { loadQrDetector } from '../src/client/camera/decoder-choice.ts';
import { decodeQrPixels, qrFrameSize, type QrPixels } from '../src/client/camera/pixel-decoder.ts';
import type { FrameDetector } from '../src/client/camera/qr-scanner.ts';

// The encoder supplies actual QR modules; decoding uses the production RGBA conversion and reader.
function qrPixels(text: string, rotate = false): QrPixels {
  const matrix = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 232, 232, new Map());
  const width = matrix.getWidth();
  const height = matrix.getHeight();
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dark = rotate ? matrix.get(y, width - 1 - x) : matrix.get(x, y);
      const offset = (y * width + x) * 4;
      // Unequal RGB channels exercise luminance conversion, not just black/white handling.
      data.set(dark ? [12, 20, 36, 255] : [250, 248, 252, 255], offset);
    }
  }
  return { width, height, data };
}

test('pure JS decoder reads a check-in code from RGBA pixels without a native detector', () => {
  assert.deepEqual(decodeQrPixels(qrPixels('MATCH-20261127')), [{ rawValue: 'MATCH-20261127' }]);
});

test('rotated QR and a URL are returned as text', () => {
  const text = 'https://example.invalid/check-in?code=QR-27';
  assert.deepEqual(decodeQrPixels(qrPixels(text, true)), [{ rawValue: text }]);
});

test('blank, transparent and cropped unreadable frames keep scanning', () => {
  for (const fill of [0, 255]) {
    assert.deepEqual(decodeQrPixels({ width: 80, height: 80, data: new Uint8ClampedArray(80 * 80 * 4).fill(fill) }), []);
  }
  const frame = qrPixels('MATCH-20261127');
  const cropHeight = 40;
  assert.deepEqual(decodeQrPixels({ ...frame, height: cropHeight, data: frame.data.slice(0, frame.width * cropHeight * 4) }), []);
});

test('camera frame scaling is bounded, proportional and never upscales', () => {
  assert.deepEqual(qrFrameSize(1920, 1080), { width: 640, height: 360 });
  assert.deepEqual(qrFrameSize(1080, 1920), { width: 360, height: 640 });
  assert.deepEqual(qrFrameSize(320, 240), { width: 320, height: 240 });
  assert.deepEqual(qrFrameSize(1, 4000), { width: 1, height: 640 });
});

test('invalid or oversized pixels are programming errors rather than empty decode results', () => {
  for (const width of [0, -1, 1.5, Infinity, NaN, 641]) {
    assert.throws(() => decodeQrPixels({ width, height: 10, data: new Uint8ClampedArray(40) }), RangeError);
  }
  assert.throws(() => decodeQrPixels({ width: 10, height: 10, data: new Uint8ClampedArray(399) }), RangeError);
});

test('supported native QR detector receives the preview and skips the JS import', async () => {
  const preview = {};
  class Native {
    static async getSupportedFormats() { return ['qr_code']; }
    constructor(options: { formats: string[] }) { assert.deepEqual(options.formats, ['qr_code']); }
    async detect(source: object) {
      assert.equal(source, preview);
      return [{ rawValue: 'native-code' }];
    }
  }
  const detector = await loadQrDetector(preview, Native, async () => assert.fail('must remain lazy'));
  assert.deepEqual(await detector.detect(), [{ rawValue: 'native-code' }]);
});

test('missing QR support or failed native initialization selects the real JS decoder', async () => {
  class NoQr { static async getSupportedFormats() { return ['ean_13']; } }
  class FailedProbe { static async getSupportedFormats(): Promise<string[]> { throw new Error('unavailable'); } }
  class FailedConstructor {
    static async getSupportedFormats() { return ['qr_code']; }
    constructor() { throw new Error('unavailable'); }
  }
  for (const candidate of [undefined, {}, NoQr, FailedProbe, FailedConstructor]) {
    let loads = 0;
    const detector = await loadQrDetector({}, candidate, async () => {
      loads += 1;
      return { detect: async () => decodeQrPixels(qrPixels('FALLBACK-OK')) };
    });
    assert.deepEqual(await detector.detect(), [{ rawValue: 'FALLBACK-OK' }]);
    assert.equal(loads, 1);
  }
});

test('decoder load and native runtime failures remain visible to the camera lifecycle', async () => {
  const failure = new Error('decoder unavailable');
  await assert.rejects(loadQrDetector({}, undefined, async () => { throw failure; }), failure);
  class Native {
    static async getSupportedFormats() { return ['qr_code']; }
    async detect(): ReturnType<FrameDetector['detect']> { throw failure; }
  }
  const detector = await loadQrDetector({}, Native, async () => assert.fail('not a capability failure'));
  await assert.rejects(detector.detect(), failure);
});
