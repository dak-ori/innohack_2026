/**
 * Idempotency key for one user intent: create it once, send it with the request and reuse it when
 * the same request is retried, so the server processes the intent once.
 * `getRandomValues` works on plain-HTTP LAN pages (`randomUUID` does not).
 */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
