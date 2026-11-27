import { networkInterfaces } from 'node:os';

/** Non-internal IPv4 addresses of this machine (what a phone on the same network can reach). */
export function lanAddresses(): string[] {
  const found: string[] = [];
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) found.push(address.address);
    }
  }
  return found;
}

/** The LAN addresses as URLs a phone on the same network can open. */
export function lanUrls(port: number, protocol: 'http' | 'https'): string[] {
  return lanAddresses().map((address) => `${protocol}://${address}:${port}`);
}
