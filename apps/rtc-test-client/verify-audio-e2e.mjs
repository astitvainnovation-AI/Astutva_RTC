import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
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
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

async function waitForStats(page, predicate, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const raw = await page.locator('#stats').textContent();
    try {
      const parsed = JSON.parse(raw || '{}');
      if (predicate(parsed)) return parsed;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  const last = await page.locator('#stats').textContent();
  const log = await page.locator('#log').textContent();
  throw new Error(`Timed out waiting for stats. Last stats=${last}\nLog=${log}`);
}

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
    _id: 'org-yaro-e2e',
    name: 'Yaro E2E',
    slug: 'yaro-e2e',
    namespace: 'yaro',
    status: 'active',
    planId: 'dev',
    settings: { maxProjects: 10, allowProductionProjects: true },
    createdAt: now,
    updatedAt: now,
  });
  await dataStore.createProject({
    _id: 'proj-yaro-e2e',
    orgId: 'org-yaro-e2e',
    name: 'Yaro E2E Audio',
    environment: 'development',
    appId,
    status: 'active',
    allowedIps: [],
    limits: { maxConcurrentUsers: 50, maxChannels: 20 },
    createdAt: now,
    updatedAt: now,
  });
  await dataStore.createProjectCredential({
    _id: 'cred-yaro-e2e',
    orgId: 'org-yaro-e2e',
    projectId: 'proj-yaro-e2e',
    appId,
    certificateHash: 'h',
    certificateEncrypted: encryptSecret(cert, config.CREDENTIALS_ENCRYPTION_KEY),
    version: 1,
    status: 'active',
    createdBy: 'e2e',
    createdAt: now,
  });

  const token1 = generateRtcToken(
    {
      appId,
      orgId: 'org-yaro-e2e',
      projectId: 'proj-yaro-e2e',
      channelName: 'test-room',
      uid: 'peer-1',
      role: 'publisher',
      ttlSeconds: 3600,
    },
    cert,
  ).token;

  const token2 = generateRtcToken(
    {
      appId,
      orgId: 'org-yaro-e2e',
      projectId: 'proj-yaro-e2e',
      channelName: 'test-room',
      uid: 'peer-2',
      role: 'publisher',
      ttlSeconds: 3600,
    },
    cert,
  ).token;

  const audToken = generateRtcToken(
    {
      appId,
      orgId: 'org-yaro-e2e',
      projectId: 'proj-yaro-e2e',
      channelName: 'test-room',
      uid: 'aud-1',
      role: 'audience',
      ttlSeconds: 3600,
    },
    cert,
  ).token;

  const sig = await startSignalingServer({
    nodeId: 'e2e-node-1',
    config,
    dataStore,
    redis,
    sfu,
  });

  const webServer = http.createServer((req, res) => {
    const rel = req.url === '/dist/client.js' ? 'dist/client.js' : 'public/index.html';
    const filePath = path.join(__dirname, rel);
    const contentType = rel.endsWith('.js') ? 'application/javascript' : 'text/html';
    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(filePath).pipe(res);
  });
  await new Promise((r) => webServer.listen(3209, '127.0.0.1', r));

  // Step 2: Verify worker & signaling health
  const healthRes = await fetch('http://127.0.0.1:3202/health');
  const healthJson = await healthRes.json();
  assert.equal(healthJson.status, 'ok');
  assert.equal(healthJson.sfu.workers.length, 1);
  console.log('HEALTH:', JSON.stringify(healthJson));

  // Step 3 & 4: Launch two independent Chrome instances with fake mic device
  const browserA = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const browserB = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });

  try {
    const pageA = await browserA.newPage();
    const pageB = await browserB.newPage();

    await pageA.goto('http://127.0.0.1:3209');
    await pageA.fill('#appId', appId);
    await pageA.fill('#channel', 'test-room');
    await pageA.fill('#uid', 'peer-1');
    await pageA.fill('#token', token1);
    await pageA.click('#joinBtn');

    await pageB.goto('http://127.0.0.1:3209');
    await pageB.fill('#appId', appId);
    await pageB.fill('#channel', 'test-room');
    await pageB.fill('#uid', 'peer-2');
    await pageB.fill('#token', token2);
    await pageB.click('#joinBtn');

    // Wait for real bidirectional RTP audio packets
    const statsA = await waitForStats(
      pageA,
      (s) =>
        s.sendState === 'connected' &&
        s.recvState === 'connected' &&
        s.outboundBytesSent > 0 &&
        s.outboundPacketsSent > 0 &&
        s.inboundBytesReceived > 0 &&
        s.inboundPacketsReceived > 0,
    );
    const statsB = await waitForStats(
      pageB,
      (s) =>
        s.sendState === 'connected' &&
        s.recvState === 'connected' &&
        s.outboundBytesSent > 0 &&
        s.outboundPacketsSent > 0 &&
        s.inboundBytesReceived > 0 &&
        s.inboundPacketsReceived > 0,
    );

    console.log('PEER_A_RTP_STATS:', JSON.stringify(statsA));
    console.log('PEER_B_RTP_STATS:', JSON.stringify(statsB));

    // Step 5a: Mute & Unmute on Peer A
    await pageA.click('#muteBtn');
    const mutedStats = await waitForStats(pageA, (s) => s.muted === true);
    assert.equal(mutedStats.muted, true);
    await pageA.click('#muteBtn');
    const unmutedStats = await waitForStats(pageA, (s) => s.muted === false);
    assert.equal(unmutedStats.muted, false);
    console.log('MUTE_UNMUTE: PASS');

    // Step 5b: Reconnection on Peer B
    const prevBytesB = statsB.outboundBytesSent;
    await pageB.click('#reconnectBtn');
    const reconnectedB = await waitForStats(
      pageB,
      (s) =>
        s.sendState === 'connected' &&
        s.recvState === 'connected' &&
        s.outboundBytesSent > 0 &&
        s.inboundBytesReceived > 0,
    );
    console.log('RECONNECT_PEER_B:', JSON.stringify({ prevBytesB, after: reconnectedB }));

    // Step 5c: Microphone permission denied test
    const browserDenied = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--deny-permission-prompts'],
    });
    try {
      const ctxDenied = await browserDenied.newContext({ permissions: [] });
      const pageDenied = await ctxDenied.newPage();
      await pageDenied.goto('http://127.0.0.1:3209');
      await pageDenied.fill('#appId', appId);
      await pageDenied.fill('#channel', 'test-room');
      await pageDenied.fill('#uid', 'peer-denied');
      await pageDenied.fill('#token', token1.replace('peer-1', 'peer-denied'));
      // Even with a valid token for peer-denied, test getUserMedia denial
      const deniedToken = generateRtcToken(
        {
          appId,
          orgId: 'org-yaro-e2e',
          projectId: 'proj-yaro-e2e',
          channelName: 'test-room',
          uid: 'peer-denied',
          role: 'publisher',
          ttlSeconds: 300,
        },
        cert,
      ).token;
      await pageDenied.fill('#token', deniedToken);
      await pageDenied.click('#joinBtn');
      await new Promise((r) => setTimeout(r, 1500));
      const deniedLog = await pageDenied.locator('#log').textContent();
      assert.match(
        deniedLog || '',
        /Error:.*(Permission|NotAllowed|NotFound|denied|Requested device not found)/i,
      );
      console.log('MIC_PERMISSION_DENIED: PASS');
    } finally {
      await browserDenied.close();
    }

    // Step 5d: Invalid token & audience publishing rejection
    const wsBad = new WebSocket('ws://127.0.0.1:3202');
    await new Promise((r) => wsBad.addEventListener('open', r, { once: true }));
    const nextWsMsg = () =>
      new Promise((r) =>
        wsBad.addEventListener('message', (ev) => r(JSON.parse(String(ev.data))), { once: true }),
      );
    wsBad.send(
      JSON.stringify({
        protocolVersion: 1,
        type: 'rtc:join',
        requestId: 'bad-1',
        sessionId: '',
        timestamp: Date.now(),
        payload: { appId, channelName: 'test-room', uid: 'bad', token: 'rtc_v1.bad.sig' },
      }),
    );
    const badMsg = await nextWsMsg();
    assert.equal(badMsg.payload.code, 'RTC_INVALID_TOKEN');

    wsBad.send(
      JSON.stringify({
        protocolVersion: 1,
        type: 'rtc:join',
        requestId: 'aud-join',
        sessionId: '',
        timestamp: Date.now(),
        payload: { appId, channelName: 'test-room', uid: 'aud-1', token: audToken },
      }),
    );
    const audJoined = await nextWsMsg();
    wsBad.send(
      JSON.stringify({
        protocolVersion: 1,
        type: 'rtc:producer:create',
        requestId: 'aud-pub',
        sessionId: audJoined.sessionId,
        timestamp: Date.now(),
        payload: { transportId: 't', kind: 'audio', rtpParameters: {} },
      }),
    );
    const audErr = await nextWsMsg();
    assert.equal(audErr.payload.code, 'RTC_FORBIDDEN');
    wsBad.close();
    console.log('INVALID_TOKEN_AND_AUDIENCE_REJECTION: PASS');

    // Step 5e: Leave & Room Cleanup
    await pageA.click('#leaveBtn');
    await pageB.click('#leaveBtn');
    await new Promise((r) => setTimeout(r, 800));

    const metricsRes = await fetch('http://127.0.0.1:3202/metrics');
    const metrics = await metricsRes.json();
    console.log('METRICS_AFTER_CLEANUP:', JSON.stringify(metrics));
    assert.equal(metrics.activeRooms, 0);
    assert.equal(metrics.activeParticipants, 0);
    assert.equal(metrics.activeTransports, 0);
    assert.equal(metrics.activeProducers, 0);
    assert.equal(metrics.activeConsumers, 0);
  } finally {
    await browserA.close();
    await browserB.close();
    await new Promise((r) => webServer.close(() => r()));
    await sig.close();
    await sfu.shutdown();
  }
}

main().catch((err) => {
  console.error('E2E_FAILED:', err);
  process.exit(1);
});
