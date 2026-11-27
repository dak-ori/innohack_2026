type DeviceKind = 'location' | 'camera';
const latest: Partial<Record<DeviceKind, string>> = {};
export function recordDeviceStatus(kind: DeviceKind, label: string) {
  latest[kind] = label;
  window.dispatchEvent(new Event('device-status-changed'));
}
export function deviceStatus() {
  return { ...latest };
}
