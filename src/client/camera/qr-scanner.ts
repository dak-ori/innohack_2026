// Camera QR scan lifecycle, independent of the DOM so it can be tested under Node.
// A scan only produces a code string. It never checks in, submits or reads location:
// the check-in API validates the code, membership and position.

/** Rear camera preferred (not required, so a front-only device still works); never audio. */
export const CAMERA_CONSTRAINTS = {
  audio: false,
  video: { facingMode: { ideal: 'environment' } },
} as const;

/** Delay between the end of one detection and the start of the next. */
export const SCAN_INTERVAL_MS = 250;

export type CameraConstraints = typeof CAMERA_CONSTRAINTS;

export interface CameraTrack {
  readonly readyState: 'live' | 'ended';
  stop(): void;
}

export interface CameraStream {
  getTracks(): CameraTrack[];
}

export interface FrameDetector {
  /** Detects QR codes in the preview's current frame. */
  detect(): Promise<readonly { rawValue: string }[]>;
}

export interface QrScanEnvironment<S extends CameraStream> {
  isSecureContext: boolean;
  /** null when the browser exposes no camera API. */
  requestCamera: ((constraints: CameraConstraints) => Promise<S>) | null;
  /** Resolves null when QR decoding is unsupported. */
  loadDetector(): Promise<FrameDetector | null>;
  /** Attaches the stream to the preview and starts playback. */
  showPreview(stream: S): Promise<void>;
  clearPreview(): void;
  /** True once the preview has a decodable frame. */
  isPreviewReady(): boolean;
  /** Runs `run` once after `ms`; returns a cancel function. */
  schedule(run: () => void, ms: number): () => void;
}

export type QrScanFailure =
  | 'insecure-context'
  | 'camera-unsupported'
  | 'decoder-unsupported'
  | 'permission-denied'
  | 'no-camera'
  | 'camera-busy'
  | 'camera-ended'
  | 'camera-failed'
  | 'decoder-failed';

export type QrScanState =
  | { status: 'idle' }
  | { status: 'starting' }
  | { status: 'scanning' }
  | { status: 'detected'; code: string }
  | { status: 'failed'; reason: QrScanFailure; detail?: string };

export interface QrScanner {
  /** Starts a scan, first releasing any scan in progress. */
  start(): void;
  /** Cancels a scan in progress (state becomes idle). Safe to call at any time. */
  stop(): void;
  /** Releases the camera and silences all further state changes. */
  dispose(): void;
}

export function createQrScanner<S extends CameraStream>(
  env: QrScanEnvironment<S>,
  onState: (state: QrScanState) => void,
): QrScanner {
  let status: QrScanState['status'] = 'idle';
  // Every async continuation compares its session with `session` and stops if it changed.
  let session = 0;
  let stream: S | null = null;
  let cancelTimer: (() => void) | null = null;
  let disposed = false;

  function emit(state: QrScanState): void {
    status = state.status;
    if (!disposed) onState(state);
  }

  function release(): void {
    session += 1;
    cancelTimer?.();
    cancelTimer = null;
    if (stream) {
      stopTracks(stream);
      stream = null;
      env.clearPreview();
    }
  }

  function fail(reason: QrScanFailure, detail?: string): void {
    release();
    emit(detail === undefined ? { status: 'failed', reason } : { status: 'failed', reason, detail });
  }

  async function begin(
    own: number,
    requestCamera: (constraints: CameraConstraints) => Promise<S>,
  ): Promise<void> {
    let detector: FrameDetector | null;
    try {
      detector = await env.loadDetector();
    } catch (error) {
      if (own === session) fail('decoder-failed', errorName(error));
      return;
    }
    if (own !== session) return;
    if (!detector) return fail('decoder-unsupported');

    let granted: S;
    try {
      granted = await requestCamera(CAMERA_CONSTRAINTS);
    } catch (error) {
      if (own === session) fail(cameraFailure(error), errorName(error));
      return;
    }
    if (own !== session) {
      // Cancelled while the permission prompt was open: release the late stream at once.
      stopTracks(granted);
      return;
    }
    stream = granted;

    try {
      await env.showPreview(granted);
    } catch (error) {
      if (own === session) fail('camera-failed', errorName(error));
      return;
    }
    if (own !== session) return;
    emit({ status: 'scanning' });
    scheduleScan(own, detector, granted);
  }

  function scheduleScan(own: number, detector: FrameDetector, active: S): void {
    cancelTimer = env.schedule(() => {
      cancelTimer = null;
      void scan(own, detector, active);
    }, SCAN_INTERVAL_MS);
  }

  async function scan(own: number, detector: FrameDetector, active: S): Promise<void> {
    if (own !== session) return;
    if (active.getTracks().every((track) => track.readyState === 'ended')) return fail('camera-ended');
    if (!env.isPreviewReady()) return scheduleScan(own, detector, active);

    let found: readonly { rawValue: string }[];
    try {
      found = await detector.detect();
    } catch (error) {
      if (own === session) fail('decoder-failed', errorName(error));
      return;
    }
    if (own !== session) return;

    const code = found.map((barcode) => barcode.rawValue.trim()).find((value) => value.length > 0);
    if (code === undefined) return scheduleScan(own, detector, active);
    release();
    emit({ status: 'detected', code });
  }

  return {
    start() {
      if (disposed) return;
      release();
      if (!env.isSecureContext) return fail('insecure-context');
      const requestCamera = env.requestCamera;
      if (!requestCamera) return fail('camera-unsupported');
      emit({ status: 'starting' });
      void begin(session, requestCamera);
    },
    stop() {
      const active = status === 'starting' || status === 'scanning';
      release();
      if (active) emit({ status: 'idle' });
    },
    dispose() {
      release();
      disposed = true;
    },
  };
}

function stopTracks(stream: CameraStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function errorName(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string') {
    return error.name;
  }
  return 'unknown';
}

/** Maps getUserMedia rejections (MDN: MediaDevices.getUserMedia, Exceptions). */
function cameraFailure(error: unknown): QrScanFailure {
  switch (errorName(error)) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'permission-denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'no-camera';
    case 'NotReadableError':
      return 'camera-busy';
    default:
      return 'camera-failed';
  }
}
