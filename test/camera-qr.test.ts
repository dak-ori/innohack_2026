// Lifecycle and failure tests for the camera QR controller with fake browser seams.
// They prove ordering, cleanup and error mapping only; real-device scanning is tested manually.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CAMERA_CONSTRAINTS,
  SCAN_INTERVAL_MS,
  createQrScanner,
  type CameraConstraints,
  type FrameDetector,
  type QrScanEnvironment,
  type QrScanState,
} from '../src/client/camera/qr-scanner.ts';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets every pending promise continuation run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

class FakeTrack {
  readyState: 'live' | 'ended' = 'live';
  stops = 0;
  stop(): void {
    this.stops += 1;
    this.readyState = 'ended';
  }
}

class FakeStream {
  readonly tracks = [new FakeTrack()];
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
  get stopped(): boolean {
    return this.tracks.every((track) => track.stops > 0);
  }
}

class FakeDetector implements FrameDetector {
  calls: Deferred<readonly { rawValue: string }[]>[] = [];
  detect(): Promise<readonly { rawValue: string }[]> {
    const call = deferred<readonly { rawValue: string }[]>();
    this.calls.push(call);
    return call.promise;
  }
}

interface Timer {
  run: () => void;
  ms: number;
  cancelled: boolean;
}

function setup(options: { secure?: boolean; cameraApi?: boolean } = {}) {
  const states: QrScanState[] = [];
  const detector = new FakeDetector();
  const cameraRequests: { constraints: CameraConstraints; result: Deferred<FakeStream> }[] = [];
  const detectorLoads: Deferred<FrameDetector | null>[] = [];
  const previews: { stream: FakeStream; result: Deferred<void> }[] = [];
  const timers: Timer[] = [];
  let previewReady = true;
  let clears = 0;

  const env: QrScanEnvironment<FakeStream> = {
    isSecureContext: options.secure ?? true,
    requestCamera:
      options.cameraApi === false
        ? null
        : (constraints) => {
            const result = deferred<FakeStream>();
            cameraRequests.push({ constraints, result });
            return result.promise;
          },
    loadDetector() {
      const result = deferred<FrameDetector | null>();
      detectorLoads.push(result);
      return result.promise;
    },
    showPreview(stream) {
      const result = deferred<void>();
      previews.push({ stream, result });
      return result.promise;
    },
    clearPreview() {
      clears += 1;
    },
    isPreviewReady: () => previewReady,
    schedule(run, ms) {
      const timer: Timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };

  const scanner = createQrScanner(env, (state) => states.push(state));
  const pendingTimers = () => timers.filter((timer) => !timer.cancelled);

  return {
    scanner,
    states,
    detector,
    cameraRequests,
    detectorLoads,
    previews,
    pendingTimers,
    clears: () => clears,
    setPreviewReady(ready: boolean) {
      previewReady = ready;
    },
    /** Fires the single pending scan timer, as the browser would after SCAN_INTERVAL_MS. */
    tick() {
      const pending = pendingTimers();
      assert.equal(pending.length, 1, 'exactly one scan timer is pending');
      const [timer] = pending;
      assert.ok(timer);
      timer.cancelled = true;
      timer.run();
    },
    /** Drives start() up to the scanning state and returns the granted stream. */
    async startScanning(): Promise<FakeStream> {
      scanner.start();
      detectorLoads.at(-1)?.resolve(detector);
      await settle();
      const stream = new FakeStream();
      cameraRequests.at(-1)?.result.resolve(stream);
      await settle();
      previews.at(-1)?.result.resolve();
      await settle();
      return stream;
    },
  };
}

test('creating the scanner requests nothing and emits nothing', () => {
  const t = setup();
  assert.equal(t.cameraRequests.length, 0);
  assert.equal(t.detectorLoads.length, 0);
  assert.deepEqual(t.states, []);
});

test('insecure context fails before touching the decoder or camera', () => {
  const t = setup({ secure: false });
  t.scanner.start();
  assert.deepEqual(t.states, [{ status: 'failed', reason: 'insecure-context' }]);
  assert.equal(t.detectorLoads.length, 0);
  assert.equal(t.cameraRequests.length, 0);
});

test('missing camera API is reported as camera-unsupported', () => {
  const t = setup({ cameraApi: false });
  t.scanner.start();
  assert.deepEqual(t.states, [{ status: 'failed', reason: 'camera-unsupported' }]);
  assert.equal(t.detectorLoads.length, 0);
});

test('unsupported QR decoder fails without asking for the camera', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.resolve(null);
  await settle();
  assert.deepEqual(t.states, [{ status: 'starting' }, { status: 'failed', reason: 'decoder-unsupported' }]);
  assert.equal(t.cameraRequests.length, 0);
});

test('a decoder that fails to load is reported with its error name', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.reject(new DOMException('boom', 'NotSupportedError'));
  await settle();
  assert.deepEqual(t.states.at(-1), { status: 'failed', reason: 'decoder-failed', detail: 'NotSupportedError' });
  assert.equal(t.cameraRequests.length, 0);
});

test('the camera is requested with rear preference and no audio', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.resolve(t.detector);
  await settle();
  assert.equal(t.cameraRequests.length, 1);
  assert.deepEqual(t.cameraRequests[0]?.constraints, {
    audio: false,
    video: { facingMode: { ideal: 'environment' } },
  });
  assert.equal(t.cameraRequests[0]?.constraints, CAMERA_CONSTRAINTS);
});

for (const [name, reason] of [
  ['NotAllowedError', 'permission-denied'],
  ['SecurityError', 'permission-denied'],
  ['NotFoundError', 'no-camera'],
  ['OverconstrainedError', 'no-camera'],
  ['NotReadableError', 'camera-busy'],
  ['AbortError', 'camera-failed'],
  ['TypeError', 'camera-failed'],
] as const) {
  test(`getUserMedia ${name} is reported as ${reason}`, async () => {
    const t = setup();
    t.scanner.start();
    t.detectorLoads[0]?.resolve(t.detector);
    await settle();
    t.cameraRequests[0]?.result.reject(name === 'TypeError' ? new TypeError('bad') : new DOMException('x', name));
    await settle();
    assert.deepEqual(t.states, [{ status: 'starting' }, { status: 'failed', reason, detail: name }]);
    assert.equal(t.previews.length, 0);
  });
}

test('a rejection that is not an error object still fails visibly', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.resolve(t.detector);
  await settle();
  t.cameraRequests[0]?.result.reject('weird');
  await settle();
  assert.deepEqual(t.states.at(-1), { status: 'failed', reason: 'camera-failed', detail: 'unknown' });
});

test('scan: empty frames keep scanning, the first code is emitted once and the camera is released', async () => {
  const t = setup();
  const stream = await t.startScanning();
  assert.deepEqual(t.states, [{ status: 'starting' }, { status: 'scanning' }]);
  assert.equal(t.previews[0]?.stream, stream);
  assert.equal(t.pendingTimers()[0]?.ms, SCAN_INTERVAL_MS);

  // Preview not ready: no detect call, poll again.
  t.setPreviewReady(false);
  t.tick();
  await settle();
  assert.equal(t.detector.calls.length, 0);
  t.setPreviewReady(true);

  // Empty and blank results continue normally.
  t.tick();
  assert.equal(t.pendingTimers().length, 0, 'no timer while a detection is in flight');
  t.detector.calls[0]?.resolve([]);
  await settle();
  t.tick();
  t.detector.calls[1]?.resolve([{ rawValue: '   ' }]);
  await settle();
  assert.equal(t.states.length, 2);
  assert.equal(stream.stopped, false);

  t.tick();
  t.detector.calls[2]?.resolve([{ rawValue: '' }, { rawValue: '  VENUE-0423 \n' }, { rawValue: 'OTHER' }]);
  await settle();
  assert.deepEqual(t.states.at(-1), { status: 'detected', code: 'VENUE-0423' });
  assert.equal(t.states.filter((state) => state.status === 'detected').length, 1);
  assert.equal(stream.tracks[0]?.stops, 1);
  assert.equal(t.clears(), 1);
  assert.equal(t.pendingTimers().length, 0);

  // Cleanup after success is idempotent and silent.
  t.scanner.stop();
  t.scanner.dispose();
  assert.equal(stream.tracks[0]?.stops, 1);
  assert.equal(t.clears(), 1);
  assert.equal(t.states.length, 3);
});

test('a scanned URL or markup is returned as plain text, unchanged', async () => {
  const t = setup();
  await t.startScanning();
  t.tick();
  t.detector.calls[0]?.resolve([{ rawValue: 'https://example.com/<b>x</b>' }]);
  await settle();
  assert.deepEqual(t.states.at(-1), { status: 'detected', code: 'https://example.com/<b>x</b>' });
});

test('stop while awaiting permission: a late stream is released and never previewed', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.resolve(t.detector);
  await settle();
  t.scanner.stop();
  assert.deepEqual(t.states, [{ status: 'starting' }, { status: 'idle' }]);

  const late = new FakeStream();
  t.cameraRequests[0]?.result.resolve(late);
  await settle();
  assert.equal(late.tracks[0]?.stops, 1);
  assert.equal(t.previews.length, 0);
  assert.equal(t.pendingTimers().length, 0);
  assert.deepEqual(t.states, [{ status: 'starting' }, { status: 'idle' }]);
});

test('stop while awaiting permission: a late denial is ignored', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.resolve(t.detector);
  await settle();
  t.scanner.stop();
  t.cameraRequests[0]?.result.reject(new DOMException('x', 'NotAllowedError'));
  await settle();
  assert.deepEqual(t.states, [{ status: 'starting' }, { status: 'idle' }]);
});

test('stop while loading the decoder: the camera is never requested', async () => {
  const t = setup();
  t.scanner.start();
  t.scanner.stop();
  t.detectorLoads[0]?.resolve(t.detector);
  await settle();
  assert.equal(t.cameraRequests.length, 0);
  assert.deepEqual(t.states, [{ status: 'starting' }, { status: 'idle' }]);
});

test('a stale play() rejection after stop does not overwrite the state', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.resolve(t.detector);
  await settle();
  const stream = new FakeStream();
  t.cameraRequests[0]?.result.resolve(stream);
  await settle();
  t.scanner.stop();
  assert.equal(stream.tracks[0]?.stops, 1);
  assert.equal(t.clears(), 1);
  t.previews[0]?.result.reject(new DOMException('interrupted', 'AbortError'));
  await settle();
  assert.deepEqual(t.states, [{ status: 'starting' }, { status: 'idle' }]);
  assert.equal(t.pendingTimers().length, 0);
});

test('a current play() failure is reported and releases the camera', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.resolve(t.detector);
  await settle();
  const stream = new FakeStream();
  t.cameraRequests[0]?.result.resolve(stream);
  await settle();
  t.previews[0]?.result.reject(new DOMException('blocked', 'NotAllowedError'));
  await settle();
  assert.deepEqual(t.states.at(-1), { status: 'failed', reason: 'camera-failed', detail: 'NotAllowedError' });
  assert.equal(stream.stopped, true);
  assert.equal(t.clears(), 1);
});

test('restart during detection: old session results and errors are ignored, loops never overlap', async () => {
  const t = setup();
  const first = await t.startScanning();
  t.tick();
  assert.equal(t.detector.calls.length, 1);

  const second = await t.startScanning();
  assert.equal(first.tracks[0]?.stops, 1, 'restart releases the old stream');
  assert.equal(second.stopped, false);
  assert.equal(t.pendingTimers().length, 1, 'only the new session polls');

  t.detector.calls[0]?.resolve([{ rawValue: 'OLD-CODE' }]);
  await settle();
  assert.equal(t.states.some((state) => state.status === 'detected'), false);
  assert.equal(t.pendingTimers().length, 1);
  assert.equal(second.stopped, false);

  t.tick();
  t.detector.calls[1]?.resolve([{ rawValue: 'NEW-CODE' }]);
  await settle();
  assert.deepEqual(t.states.at(-1), { status: 'detected', code: 'NEW-CODE' });
});

test('a stale detect() rejection after restart does not fail the new session', async () => {
  const t = setup();
  await t.startScanning();
  t.tick();
  const second = await t.startScanning();
  t.detector.calls[0]?.reject(new DOMException('x', 'InvalidStateError'));
  await settle();
  assert.equal(t.states.at(-1)?.status, 'scanning');
  assert.equal(second.stopped, false);
});

test('a current detect() failure is reported and releases the camera', async () => {
  const t = setup();
  const stream = await t.startScanning();
  t.tick();
  t.detector.calls[0]?.reject(new DOMException('x', 'OperationError'));
  await settle();
  assert.deepEqual(t.states.at(-1), { status: 'failed', reason: 'decoder-failed', detail: 'OperationError' });
  assert.equal(stream.stopped, true);
  assert.equal(t.pendingTimers().length, 0);
});

test('a camera that ends during scanning is reported', async () => {
  const t = setup();
  const stream = await t.startScanning();
  const track = stream.tracks[0];
  assert.ok(track);
  track.readyState = 'ended';
  t.tick();
  await settle();
  assert.deepEqual(t.states.at(-1), { status: 'failed', reason: 'camera-ended' });
  assert.equal(t.detector.calls.length, 0);
  assert.equal(t.clears(), 1);
});

test('stop during scanning releases everything once; repeated stop is a no-op', async () => {
  const t = setup();
  const stream = await t.startScanning();
  t.scanner.stop();
  t.scanner.stop();
  assert.deepEqual(t.states.slice(-1), [{ status: 'idle' }]);
  assert.equal(t.states.filter((state) => state.status === 'idle').length, 1);
  assert.equal(stream.tracks[0]?.stops, 1);
  assert.equal(t.clears(), 1);
  assert.equal(t.pendingTimers().length, 0);
});

test('stop on an idle or failed scanner emits nothing', () => {
  const t = setup({ secure: false });
  t.scanner.stop();
  assert.deepEqual(t.states, []);
  t.scanner.start();
  t.scanner.stop();
  assert.deepEqual(t.states, [{ status: 'failed', reason: 'insecure-context' }]);
});

test('dispose (unmount) releases the camera, silences late results and blocks restart', async () => {
  const t = setup();
  const stream = await t.startScanning();
  t.tick();
  t.scanner.dispose();
  t.scanner.dispose();
  assert.equal(stream.tracks[0]?.stops, 1);
  assert.equal(t.clears(), 1);
  t.detector.calls[0]?.resolve([{ rawValue: 'LATE' }]);
  await settle();
  t.scanner.start();
  t.scanner.stop();
  assert.deepEqual(t.states, [{ status: 'starting' }, { status: 'scanning' }]);
  assert.equal(t.cameraRequests.length, 1);
});

test('dispose while awaiting permission releases the late stream', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.resolve(t.detector);
  await settle();
  t.scanner.dispose();
  const late = new FakeStream();
  t.cameraRequests[0]?.result.resolve(late);
  await settle();
  assert.equal(late.tracks[0]?.stops, 1);
  assert.equal(t.previews.length, 0);
  assert.deepEqual(t.states, [{ status: 'starting' }]);
});

test('a new scan after a failure works normally', async () => {
  const t = setup();
  t.scanner.start();
  t.detectorLoads[0]?.resolve(t.detector);
  await settle();
  t.cameraRequests[0]?.result.reject(new DOMException('x', 'NotReadableError'));
  await settle();
  await t.startScanning();
  assert.equal(t.states.at(-1)?.status, 'scanning');
});
