import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '@yarortc/rtc-config';
import { InMemoryDataStore } from '@yarortc/db-models';
import { MemoryRedisStateStore } from '@yarortc/redis-state';
import { MediasoupSfuEngine } from '@yarortc/sfu-core';
import { startSignalingServer } from '@yarortc/rtc-signaling';
import {
  encryptSecret,
  generateAppCertificate,
  generateAppId,
  generateRtcToken,
} from '@yarortc/shared-crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const config = loadConfig({
    NODE_ENV: 'development',
    RTC_SIGNALING_PORT: '3202',
    JWT_SECRET: 'dev-only-change-me-jwt-secret-min-32-chars',
    CREDENTIALS_ENCRYPTION_KEY: 'dev-only-change-me-32-byte-aes-key!',
  });

  const dataStore = new InMemoryDataStore();
  const redis = new MemoryRedisStateStore();
  const sfu = new MediasoupSfuEngine({
    listenIp: '127.0.0.1',
    announcedIp: '127.0.0.1',
    rtcMinPort: 40000,
    rtcMaxPort: 40100,
  });
  await sfu.init(1);

  const now = new Date();
  const appId = generateAppId();
  const cert = generateAppCertificate();
  await dataStore.createOrganization({
    _id: 'org-yaro-dev',
    name: 'Yaro Dev',
    slug: 'yaro-dev',
    namespace: 'yaro',
    status: 'active',
    planId: 'dev',
    settings: { maxProjects: 10, allowProductionProjects: true },
    createdAt: now,
    updatedAt: now,
  });
  await dataStore.createProject({
    _id: 'proj-yaro-dev',
    orgId: 'org-yaro-dev',
    name: 'Yaro Dev Audio',
    environment: 'development',
    appId,
    status: 'active',
    allowedIps: [],
    limits: { maxConcurrentUsers: 50, maxChannels: 20 },
    createdAt: now,
    updatedAt: now,
  });
  await dataStore.createProjectCredential({
    _id: 'cred-yaro-dev',
    orgId: 'org-yaro-dev',
    projectId: 'proj-yaro-dev',
    appId,
    certificateHash: 'h',
    certificateEncrypted: encryptSecret(cert, config.CREDENTIALS_ENCRYPTION_KEY),
    version: 1,
    status: 'active',
    createdBy: 'dev',
    createdAt: now,
  });

  const tokenPeer1 = generateRtcToken(
    {
      appId,
      orgId: 'org-yaro-dev',
      projectId: 'proj-yaro-dev',
      channelName: 'test-room',
      uid: 'peer-1',
      role: 'publisher',
      ttlSeconds: 3600,
    },
    cert,
  ).token;

  const tokenPeer2 = generateRtcToken(
    {
      appId,
      orgId: 'org-yaro-dev',
      projectId: 'proj-yaro-dev',
      channelName: 'test-room',
      uid: 'peer-2',
      role: 'publisher',
      ttlSeconds: 3600,
    },
    cert,
  ).token;

  const sig = await startSignalingServer({
    nodeId: 'local-dev-node',
    config,
    dataStore,
    redis,
    sfu,
  });

  const webServer = http.createServer((req, res) => {
    if (req.url === '/api/test-tokens') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ appId, channelName: 'test-room', tokenPeer1, tokenPeer2 }));
      return;
    }
    const rel = req.url === '/dist/client.js' ? 'dist/client.js' : 'public/index.html';
    const filePath = path.join(__dirname, rel);
    const contentType = rel.endsWith('.js') ? 'application/javascript' : 'text/html';
    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise((r) => webServer.listen(3209, '127.0.0.1', r));
  console.log(`Signaling WS: ws://127.0.0.1:${sig.port}`);
  console.log('Test Client UI: http://127.0.0.1:3209');
  console.log(`App ID: ${appId}`);
  console.log(`Peer 1 Token: ${tokenPeer1}`);
  console.log(`Peer 2 Token: ${tokenPeer2}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
