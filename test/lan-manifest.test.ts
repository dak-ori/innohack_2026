import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { lanUrls } from '../src/server/http/lan.ts';
import { startTestServer } from './helpers.ts';

const root = resolve(import.meta.dirname, '..');

test('the server bound to all interfaces answers /api/health with 200', async () => {
  const server = await startTestServer({ host: '0.0.0.0' });
  try {
    const res = await server.client().get<{ ok: boolean }>('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
  } finally {
    await server.close();
  }
});

test('LAN URLs are non-internal IPv4 addresses with the protocol and port', () => {
  for (const protocol of ['http', 'https'] as const) {
    for (const url of lanUrls(4321, protocol)) {
      assert.match(url, /^https?:\/\/\d{1,3}(\.\d{1,3}){3}:4321$/);
      assert.ok(url.startsWith(`${protocol}://`));
      assert.ok(!url.startsWith(`${protocol}://127.`));
    }
  }
});

test('the web app manifest is linked from index.html and valid', () => {
  const html = readFileSync(resolve(root, 'index.html'), 'utf8');
  const link = /<link\s+rel="manifest"\s+href="([^"]+)"/.exec(html);
  assert.ok(link, 'index.html links a manifest');
  const href = link[1] ?? '';
  assert.match(html, /<meta name="theme-color" content="#[0-9a-f]{6}"/i);

  const manifestPath = resolve(root, 'public', `.${href}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    name?: string;
    short_name?: string;
    display?: string;
    theme_color?: string;
    start_url?: string;
    icons?: { src: string; sizes: string; type: string }[];
  };
  assert.ok(manifest.name && manifest.name.length > 0);
  assert.equal(manifest.display, 'standalone');
  assert.match(manifest.theme_color ?? '', /^#[0-9a-f]{6}$/i);
  assert.equal(manifest.start_url, '/');
  const sizes = new Set(manifest.icons?.map((i) => i.sizes));
  assert.ok(sizes.has('192x192') && sizes.has('512x512'), 'installable icon sizes present');
  for (const icon of manifest.icons ?? []) {
    assert.ok(existsSync(resolve(root, 'public', `.${icon.src}`)), `icon file ${icon.src} exists`);
  }
});
