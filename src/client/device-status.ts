type DeviceKind = 'location' | 'camera';
const latest: Partial<Record<DeviceKind, { mode: '실제' | '모의'; detail: string }>> = {};
export function recordDeviceStatus(kind: DeviceKind, label: string, mode: '실제' | '모의' = '실제') {
  latest[kind] = { mode, detail: label };
  window.dispatchEvent(new Event('device-status-changed'));
}
export function deviceStatus() {
  return { ...latest };
}
