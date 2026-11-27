// Entry point for `npm start`, `npm run start:lan` and `npm run dev`.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import sirv from 'sirv';
import { readConfig } from './config.ts';
import { createAppContext } from './context.ts';
import { DEFAULT_DB_PATH } from './db.ts';
import { lanUrls } from './http/lan.ts';
import { createAppServer, type ClientMiddleware } from './http/server.ts';

const root = resolve(import.meta.dirname, '../..');

// .env is optional. Its values are loaded into process.env and never printed.
const envFile = resolve(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = readConfig(process.env, process.argv.slice(2));
const app = createAppContext({ dbPath: resolve(root, DEFAULT_DB_PATH), realNow: Date.now, demoMode: config.demoMode });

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
  return sirv(distDir, { single: true, etag: true });
}

const server = createAppServer(app, await clientMiddleware());
server.on('error', (error) => {
  console.error(`서버를 시작하지 못했습니다 (${config.host}:${config.port}): ${error.message}`);
  process.exit(1);
});
server.listen(config.port, config.host, () => {
  console.log(`부울경 매칭 데모 서버 실행 중 (데모 모드: ${config.demoMode ? '켜짐' : '꺼짐'})`);
  if (config.lan) {
    const urls = lanUrls(config.port);
    if (urls.length === 0) console.log('같은 네트워크에서 접속할 수 있는 IPv4 주소를 찾지 못했습니다.');
    for (const url of urls) console.log(`LAN ${url}`);
    console.log(`이 PC에서: http://localhost:${config.port}`);
  } else {
    console.log(`http://${config.host}:${config.port}`);
  }
});

const shutdown = () => {
  app.realtime.closeAll();
  server.close();
  server.closeAllConnections();
  app.db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
