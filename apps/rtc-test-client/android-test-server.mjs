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

async function main() {
  const announcedIp = process.env['MEDIASOUP_ANNOUNCED_IP'] || '192.168.31.87';
  const config = loadConfig({
    NODE_ENV: 'development',
    RTC_SIGNALING_PORT: '3202',
    JWT_SECRET: 'dev-only-change-me-jwt-secret-min-32-chars',
    CREDENTIALS_ENCRYPTION_KEY: 'dev-only-change-me-32-byte-aes-key!',
    MEDIASOUP_LISTEN_IP: '0.0.0.0',
    MEDIASOUP_ANNOUNCED_IP: announcedIp,
  });

  const dataStore = new InMemoryDataStore();
  const redis = new MemoryRedisStateStore();
  const sfu = new MediasoupSfuEngine({
    listenIp: config.MEDIASOUP_LISTEN_IP,
    announcedIp: config.MEDIASOUP_ANNOUNCED_IP,
    rtcMinPort: 40000,
    rtcMaxPort: 40100,
  });
  await sfu.init(1);

  const now = new Date();
  const appId = generateAppId();
  const cert = generateAppCertificate();

  await dataStore.createOrganization({
    _id: 'org-yaro-android',
    name: 'Yaro Android Test',
    slug: 'yaro-android',
    namespace: 'yaro',
    status: 'active',
    planId: 'dev',
    settings: { maxProjects: 10, allowProductionProjects: true },
    createdAt: now,
    updatedAt: now,
  });

  await dataStore.createProject({
    _id: 'proj-yaro-android',
    orgId: 'org-yaro-android',
    name: 'Yaro Android Audio',
    environment: 'development',
    appId,
    status: 'active',
    allowedIps: [],
    limits: { maxConcurrentUsers: 50, maxChannels: 20 },
    createdAt: now,
    updatedAt: now,
  });

  await dataStore.createProjectCredential({
    _id: 'cred-yaro-android',
    orgId: 'org-yaro-android',
    projectId: 'proj-yaro-android',
    appId,
    certificateHash: 'h',
    certificateEncrypted: encryptSecret(cert, config.CREDENTIALS_ENCRYPTION_KEY),
    version: 1,
    status: 'active',
    createdBy: 'dev',
    createdAt: now,
  });

  const tokenDeviceA = generateRtcToken(
    {
      appId,
      orgId: 'org-yaro-android',
      projectId: 'proj-yaro-android',
      channelName: 'yaro-android-room',
      uid: 'device-a',
      role: 'publisher',
      ttlSeconds: 7200,
    },
    cert,
  ).token;

  const tokenDeviceB = generateRtcToken(
    {
      appId,
      orgId: 'org-yaro-android',
      projectId: 'proj-yaro-android',
      channelName: 'yaro-android-room',
      uid: 'device-b',
      role: 'publisher',
      ttlSeconds: 7200,
    },
    cert,
  ).token;

  const sig = await startSignalingServer({
    nodeId: 'android-test-node',
    config,
    dataStore,
    redis,
    sfu,
  });

  console.log(`SIGNALING_WS=ws://127.0.0.1:${sig.port}`);
  console.log(`MEDIASOUP_ANNOUNCED_IP=${announcedIp}`);
  console.log(`APP_ID=${appId}`);
  console.log(`CHANNEL=yaro-android-room`);
  console.log(`TOKEN_DEVICE_A=${tokenDeviceA}`);
  console.log(`TOKEN_DEVICE_B=${tokenDeviceB}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
