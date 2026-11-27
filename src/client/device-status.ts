type DeviceKind = 'location' | 'camera';
const latest: Partial<Record<DeviceKind, { mode: '실제' | '모의'; detail: string; inProgress: boolean }>> = {};
export function recordDeviceStatus(
  kind: DeviceKind,
  label: string,
  mode: '실제' | '모의' = '실제',
  inProgress = false,
) {
  latest[kind] = { mode, detail: label, inProgress };
  window.dispatchEvent(new Event('device-status-changed'));
}
export function cameraIdle() {
  if (latest.camera?.inProgress) recordDeviceStatus('camera', 'QR 스캔 중지 · 인식 결과 없음');
}
export function deviceStatus() {
  return { ...latest };
}
