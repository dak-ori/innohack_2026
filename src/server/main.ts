// Entry point for `npm start`, `npm run start:lan`, `npm run start:https` and `npm run dev`.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { readConfig } from './config.ts';
import { createAppContext } from './context.ts';
import { DEFAULT_DB_PATH } from './db.ts';
import { processMeetingClock } from './services/meeting-clock.ts';
import { configureIntegrations } from './services/integrations.ts';
import { collectionDue, scheduleCollection } from './services/marine-data.ts';
import { lanAddresses, lanUrls } from './http/lan.ts';
import { CertificateError, DEFAULT_CERT_DIR, loadOrCreateCertificate, type LocalCertificate } from './http/local-cert.ts';
import { createAppServer, listen, staticClient, type ClientMiddleware } from './http/server.ts';

const root = resolve(import.meta.dirname, '../..');

// .env is optional. Its values are loaded into process.env and never printed.
const envFile = resolve(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = readConfig(process.env, process.argv.slice(2));

async function clientMiddleware(): Promise<ClientMiddleware> {
  if (config.dev) {
    const { createServer } = await import('vite');
    const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'spa' });
    return vite.middlewares;
  }
  const distDir = resolve(root, 'dist/client');
  if (!existsSync(resolve(distDir, 'index.html'))) {
    console.error('빌드된 클라이언트가 없습니다. 먼저 `npm run build`를 실행하세요. (dist/client/index.html 없음)');
    process.exit(1);
  }
  return staticClient(distDir);
}

/** HTTPS mode only. Certificate validity is real wall-clock time, not the demo clock. */
async function certificate(): Promise<LocalCertificate> {
  try {
    return await loadOrCreateCertificate({
      dir: resolve(root, DEFAULT_CERT_DIR),
      dnsNames: ['localhost'],
      ips: ['127.0.0.1', ...lanAddresses()],
      now: new Date(),
    });
  } catch (error) {
    if (!(error instanceof CertificateError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}

const tls = config.https ? await certificate() : undefined;
const client = await clientMiddleware();
const app = createAppContext({ dbPath: resolve(root, DEFAULT_DB_PATH), realNow: Date.now, demoMode: config.demoMode });
configureIntegrations(app,process.env);
const server = createAppServer(app, client, tls);
const attendanceTimer = setInterval(() => app.jobs.enqueue('meeting-clock', () => processMeetingClock(app), { coalesce: true }), 1000);
attendanceTimer.unref();
// Sea, weather and travel data: a background batch every `weather.collectMinutes` of demo time.
// The demo clock can jump and a demo reset clears the data, so the timer asks whether a batch is due.
scheduleCollection(app);
const collectionTimer = setInterval(() => {
  if (collectionDue(app)) scheduleCollection(app);
}, 15_000);
collectionTimer.unref();

try {
  await listen(server, config.port, config.host);
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  const hint = code === 'EADDRINUSE' ? ' 다른 서버를 끄거나 .env의 PORT를 바꾸세요.' : '';
  console.error(`서버를 시작하지 못했습니다 (${config.host}:${config.port}): ${(error as Error).message}.${hint}`);
  process.exit(1);
}

console.log(`부울경 매칭 데모 서버 실행 중 (데모 모드: ${config.demoMode ? '켜짐' : '꺼짐'})`);
if (config.lan || tls) {
  const protocol = tls ? 'https' : 'http';
  const urls = lanUrls(config.port, protocol);
  if (urls.length === 0) console.log('같은 네트워크에서 접속할 수 있는 IPv4 주소를 찾지 못했습니다.');
  for (const url of urls) console.log(`${tls ? 'HTTPS' : 'LAN'} ${url}`);
  console.log(`이 PC에서: ${protocol}://${tls ? '127.0.0.1' : 'localhost'}:${config.port}`);
} else {
  console.log(`http://${config.host}:${config.port}`);
}
if (tls) {
  const state = { created: '새로 만듦', renewed: `다시 만듦 — ${tls.renewReason}`, reused: '기존 인증서 사용' }[tls.outcome];
  console.log(`로컬 시연 전용 자체 서명 인증서 (${state}), ${DEFAULT_CERT_DIR}/, 만료 ${tls.validTo.toISOString()}`);
  console.log(`SHA-256 지문 ${tls.fingerprint256}`);
  console.log('신뢰된 인증서가 아니므로 브라우저가 보안 경고를 표시합니다. 이 PC의 주소가 맞는지 확인한 뒤에만 계속하세요.');
}

const shutdown = () => {
  clearInterval(attendanceTimer);
  clearInterval(collectionTimer);
  app.realtime.closeAll();
  server.close();
  server.closeAllConnections();
  app.db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
