// NFR-02 latency: four members on real WebSockets over localhost exchange 40 messages; the 95th
// percentile delivery time to the other members must be at most 500 ms. Each sample is measured
// from the moment the sender starts its request — before the server receives it — to the frame's
// arrival at another member, so it is an upper bound of "server receipt to delivery".
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { performance } from 'node:perf_hooks';
import { WebSocket } from 'ws';
import type { ServerFrame } from '../src/shared/api.ts';
import { WEBSOCKET_PATH } from '../src/server/http/websocket.ts';
import { formGroup } from './chat-helpers.ts';
import { startTestServer } from './helpers.ts';

const MESSAGES = 40;
const P95_LIMIT_MS = 500;

/** Nearest-rank percentile. */
function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] as number;
}

test(`chat delivery p95 over ${MESSAGES} messages between 4 members is at most ${P95_LIMIT_MS} ms`, async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());
  const group = await formGroup(server.app, 'futsal', ['A', 'B', 'C', 'D']);
  const roomId = group.meetingId;
  const clients = await Promise.all(
    group.users.map(async (u) => {
      const client = server.client();
      await client.switchUser(u.id);
      return client;
    }),
  );

  /** Arrival time of each message body at each member. */
  const arrivals = new Map<string, number[]>();
  const sockets = await Promise.all(
    clients.map(
      (client, index) =>
        new Promise<WebSocket>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${server.port}${WEBSOCKET_PATH}`, { headers: { cookie: client.cookieHeader ?? '' } });
          ws.on('message', (data) => {
            const at = performance.now();
            const frame = JSON.parse(data.toString()) as ServerFrame;
            if (frame.type === 'subscribed') resolve(ws);
            if (frame.type === 'message' && !frame.message.mine) {
              const list = arrivals.get(frame.message.body) ?? [];
              list[index] = at;
              arrivals.set(frame.message.body, list);
            }
          });
          ws.once('open', () => ws.send(JSON.stringify({ type: 'subscribe', roomId, afterSeq: 1_000_000 })));
          ws.once('error', reject);
        }),
    ),
  );
  t.after(() => sockets.forEach((ws) => ws.close()));

  const samples: number[] = [];
  for (let i = 0; i < MESSAGES; i += 1) {
    const senderIndex = i % clients.length;
    const body = `지연 측정 ${i}`;
    const sentAt = performance.now();
    const response = await clients[senderIndex]?.post(`/api/chat/rooms/${roomId}/messages`, { body });
    assert.equal(response?.status, 200);
    // Wait until the three other members have it.
    for (let turn = 0; (arrivals.get(body) ?? []).filter((v) => v !== undefined).length < clients.length - 1; turn += 1) {
      assert.ok(turn < 2000, `message ${i} was not delivered to every other member`);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const atMembers = arrivals.get(body) ?? [];
    clients.forEach((_, index) => {
      if (index === senderIndex) return;
      const at = atMembers[index];
      assert.ok(at !== undefined);
      samples.push(at - sentAt);
    });
  }

  assert.equal(samples.length, MESSAGES * (clients.length - 1));
  const p95 = percentile(samples, 95);
  const max = Math.max(...samples);
  console.log(`채팅 전달 지연 p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms (표본 ${samples.length}개, 기준 ${P95_LIMIT_MS}ms 이하)`);
  t.diagnostic(`chat delivery p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms over ${samples.length} samples`);
  assert.ok(p95 <= P95_LIMIT_MS, `p95 ${p95.toFixed(2)} ms exceeds ${P95_LIMIT_MS} ms`);
});
