// HTTPS mode (t10 R3): the same app server over TLS with the local self-signed certificate.
// Fixtures (certificate, client build) live in a temporary directory; no .env, no development DB.
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../src/server/config.ts';
import { createIsolatedContext } from '../src/server/context.ts';
import {
  CERT_VALIDITY_DAYS,
  CertificateError,
  loadOrCreateCertificate,
  type CertificateRequest,
  type LocalCertificate,
} from '../src/server/http/local-cert.ts';
import { createAppServer, listen, staticClient, type AppServer } from '../src/server/http/server.ts';
import { startTestServer } from './helpers.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const tmp = mkdtempSync(join(tmpdir(), 'bu-https-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** One HTTPS request. Verification stays on unless a test passes `rejectUnauthorized: false` itself. */
function fetchTls(port: number, path: string, options: RequestOptions & { body?: string } = {}): Promise<Reply> {
  const { body, ...rest } = options;
  return new Promise((resolve, reject) => {
    const req = httpsRequest({ host: '127.0.0.1', port, path, ...rest }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const request = (name: string, ips: string[] = ['127.0.0.1']): CertificateRequest => ({
  dir: join(tmp, name),
  dnsNames: ['localhost'],
  ips: [...ips],
  now: new Date(),
});

describe('npm run start:https configuration', () => {
  test('--https binds all interfaces regardless of HOST', () => {
    const config = readConfig({ HOST: 'localhost', PORT: '3443' }, ['--https']);
    assert.equal(config.https, true);
    assert.equal(config.host, '0.0.0.0');
    assert.equal(config.port, 3443);
  });

  test('--https with --dev is refused with the command to run instead', () => {
    assert.throws(() => readConfig({}, ['--dev', '--https']), /npm run start:https/);
  });
});

describe('app over TLS', () => {
  let cert: LocalCertificate;
  let server: AppServer;
  let port: number;
  const app = createIsolatedContext();

  before(async () => {
    cert = await loadOrCreateCertificate(request('served'));
    const distDir = join(tmp, 'dist');
    mkdirSync(distDir);
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><title>fixture-client</title>');
    server = createAppServer(app, staticClient(distDir), cert);
    await listen(server, 0, '0.0.0.0');
    port = (server.address() as AddressInfo).port;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await app.jobs.idle();
    app.db.close();
  });

  test('R3: /api/health answers 200 with certificate verification disabled for this request only', async () => {
    const res = await fetchTls(port, '/api/health', { rejectUnauthorized: false });
    assert.equal(res.status, 200);
    assert.equal((JSON.parse(res.body) as { ok: boolean }).ok, true);
  });

  test('the certificate verifies against itself for 127.0.0.1; default verification still rejects it', async () => {
    assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
    const verified = await fetchTls(port, '/api/health', { ca: cert.cert });
    assert.equal(verified.status, 200);
    await assert.rejects(fetchTls(port, '/api/health'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  });

  test('the built client and its client-side routes are served', async () => {
    for (const path of ['/', '/match']) {
      const res = await fetchTls(port, path, { ca: cert.cert });
      assert.equal(res.status, 200, path);
      assert.match(String(res.headers['content-type']), /text\/html/);
      assert.match(res.body, /fixture-client/);
    }
  });

  test('sessions: 401 without a cookie, Secure session cookie after login, JSON-only writes, no CORS grant', async () => {
    const ca = cert.cert;
    assert.equal((await fetchTls(port, '/api/me', { ca })).status, 401);

    const formPost = await fetchTls(port, '/api/auth/mock-login', {
      ca,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' },
      body: 'provider=kakao&userId=u01',
    });
    assert.equal(formPost.status, 415);
    assert.equal(formPost.headers['access-control-allow-origin'], undefined);

    const login = await fetchTls(port, '/api/auth/mock-login', {
      ca,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'kakao', userId: 'u01' }),
    });
    assert.equal(login.status, 200);
    const setCookie = String(login.headers['set-cookie']);
    assert.match(setCookie, /^sid=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);

    const me = await fetchTls(port, '/api/me', { ca, headers: { cookie: setCookie.split(';')[0] ?? '' } });
    assert.equal(me.status, 200);
    assert.equal((JSON.parse(me.body) as { user: { id: string } }).user.id, 'u01');

    const logout = await fetchTls(port, '/api/auth/logout', {
      ca,
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: setCookie.split(';')[0] ?? '' },
    });
    assert.match(String(logout.headers['set-cookie']), /^sid=; .*Max-Age=0; Secure$/);
  });

  test('plain HTTP to the HTTPS port is not served (no downgrade)', async () => {
    await assert.rejects(
      new Promise((resolve, reject) => {
        const req = httpRequest({ host: '127.0.0.1', port, path: '/api/health' }, resolve);
        req.on('error', reject);
        req.end();
      }),
    );
  });

  test('a second server on the same port fails to bind with EADDRINUSE', async () => {
    const other = createAppServer(app, undefined, cert);
    await assert.rejects(listen(other, port, '0.0.0.0'), { code: 'EADDRINUSE' });
    assert.equal((await fetchTls(port, '/api/health', { ca: cert.cert })).status, 200);
  });
});

test('the LAN HTTP server keeps a session cookie without Secure', async () => {
  const server = await startTestServer();
  try {
    const res = await server.client().post('/api/auth/mock-login', { provider: 'kakao', userId: 'u01' });
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.headers.get('set-cookie') ?? '', /Secure/);
  } finally {
    await server.close();
  }
});

describe('local certificate files', () => {
  for (const file of ['key.pem', 'cert.pem']) {
    test(`${file} cannot be read: actionable error without changing existing material`, async () => {
      const req = request(`unreadable-${file}`);
      const good = await loadOrCreateCertificate(req);
      const path = join(req.dir, file);
      rmSync(path);
      mkdirSync(path);
      await assert.rejects(loadOrCreateCertificate(req), (error: unknown) => {
        assert.ok(error instanceof CertificateError);
        assert.ok(error.message.includes(path));
        assert.match(error.message, /읽기 권한/);
        assert.doesNotMatch(error.message, /BEGIN|PRIVATE/);
        return true;
      });
      assert.ok(statSync(path).isDirectory());
      const other = file === 'key.pem' ? 'cert.pem' : 'key.pem';
      assert.equal(readFileSync(join(req.dir, other), 'utf8'), file === 'key.pem' ? good.cert : good.key);
    });
  }

  test('created once with local names, finite validity and an owner-only key, then reused', async () => {
    const req = request('reuse', ['127.0.0.1', '::1', '192.0.2.10']);
    const first = await loadOrCreateCertificate(req);
    assert.equal(first.outcome, 'created');
    const x509 = new X509Certificate(first.cert);
    assert.equal(x509.checkHost('localhost'), 'localhost');
    for (const ip of ['127.0.0.1', '::1', '192.0.2.10']) assert.ok(x509.checkIP(ip), ip);
    assert.equal(x509.checkIP('192.0.2.11'), undefined);
    assert.equal(x509.ca, false);
    const lifetime = x509.validToDate.getTime() - req.now.getTime();
    assert.ok(lifetime > (CERT_VALIDITY_DAYS - 1) * DAY_MS && lifetime <= CERT_VALIDITY_DAYS * DAY_MS);
    assert.ok(x509.validFromDate.getTime() <= req.now.getTime());
    if (process.platform !== 'win32') assert.equal(statSync(join(req.dir, 'key.pem')).mode & 0o777, 0o600);

    const second = await loadOrCreateCertificate({ ...req, now: new Date(req.now.getTime() + DAY_MS) });
    assert.equal(second.outcome, 'reused');
    assert.equal(second.cert, first.cert);
    assert.equal(second.key, first.key);
  });

  test('renewed when it expires within a day or no longer names a current address', async () => {
    const req = request('renew');
    const first = await loadOrCreateCertificate(req);

    const later = new Date(first.validTo.getTime() - 60_000);
    const nearExpiry = await loadOrCreateCertificate({ ...req, now: later });
    assert.equal(nearExpiry.outcome, 'renewed');
    assert.match(nearExpiry.renewReason ?? '', /만료/);
    assert.notEqual(nearExpiry.cert, first.cert);
    assert.notEqual(new X509Certificate(nearExpiry.cert).serialNumber, new X509Certificate(first.cert).serialNumber);
    assert.ok(nearExpiry.validTo > first.validTo);

    const moved = await loadOrCreateCertificate({ ...req, now: later, ips: ['127.0.0.1', '192.0.2.20'] });
    assert.equal(moved.outcome, 'renewed');
    assert.match(moved.renewReason ?? '', /192\.0\.2\.20/);
    assert.ok(new X509Certificate(readFileSync(join(req.dir, 'cert.pem'))).checkIP('192.0.2.20'));
  });

  const broken: [string, (dir: string, good: LocalCertificate, other: LocalCertificate) => void, RegExp][] = [
    ['corrupted certificate', (dir) => writeFileSync(join(dir, 'cert.pem'), 'not a certificate'), /cert\.pem/],
    ['corrupted key', (dir) => writeFileSync(join(dir, 'key.pem'), 'not a key'), /key\.pem/],
    ['missing certificate', (dir) => rmSync(join(dir, 'cert.pem')), /cert\.pem이 없습니다/],
    ['missing key', (dir) => rmSync(join(dir, 'key.pem')), /key\.pem이 없습니다/],
    ['key of another certificate', (dir, _good, other) => writeFileSync(join(dir, 'key.pem'), other.key), /맞지 않습니다/],
  ];
  for (const [name, breakIt, message] of broken) {
    test(`${name}: refused with an actionable error, files left as they are`, async () => {
      const req = request(`broken-${name.replaceAll(' ', '-')}`);
      const good = await loadOrCreateCertificate(req);
      const other = await loadOrCreateCertificate(request(`other-${name.replaceAll(' ', '-')}`));
      breakIt(req.dir, good, other);
      const before = snapshot(req.dir);

      const error = await loadOrCreateCertificate(req).then(
        () => assert.fail('expected a CertificateError'),
        (caught: unknown) => caught,
      );
      assert.ok(error instanceof CertificateError);
      assert.match(error.message, message);
      assert.ok(error.message.includes(req.dir), 'names the folder to delete');
      assert.doesNotMatch(error.message, /BEGIN|PRIVATE/);
      for (const pem of [good.key, other.key]) {
        const body = pem.split('\n')[1] ?? '';
        assert.ok(body.length > 0 && !error.message.includes(body), 'no key material in the message');
      }
      assert.deepEqual(snapshot(req.dir), before);
    });
  }
});

function snapshot(dir: string): Record<string, string | null> {
  const read = (file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : null);
  return { key: read('key.pem'), cert: read('cert.pem') };
}
