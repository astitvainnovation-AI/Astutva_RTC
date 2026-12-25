import os from 'node:os';
import { loadConfig } from '@yarortc/rtc-config';
import { MongoClient, MongoDataStore, ensureIndexesAndValidation } from '@yarortc/db-models';
import { IoRedisStateStore } from '@yarortc/redis-state';
import { MediasoupSfuEngine } from '@yarortc/sfu-core';
import { buildMediaNodeApp } from './app.js';

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const nodeId = process.env['MEDIA_NODE_ID'] ?? `node-${os.hostname()}`;

  const mongoClient = new MongoClient(config.MONGODB_URI);
  await mongoClient.connect();
  const db = mongoClient.db(config.MONGODB_DB_NAME);
  await ensureIndexesAndValidation(db);

  const dataStore = new MongoDataStore(db);
  const redis = new IoRedisStateStore(config.REDIS_URL);
  const sfu = new MediasoupSfuEngine({
    listenIp: config.MEDIASOUP_LISTEN_IP,
    announcedIp: config.MEDIASOUP_ANNOUNCED_IP,
    rtcMinPort: config.MEDIASOUP_MIN_PORT,
    rtcMaxPort: config.MEDIASOUP_MAX_PORT,
  });

  await sfu.init(Math.min(2, os.cpus().length));

  const { app, publishHeartbeat } = await buildMediaNodeApp({
    nodeId,
    config,
    dataStore,
    redis,
    sfu,
    logger: true,
  });

  const heartbeatTimer = setInterval(() => {
    void publishHeartbeat().catch(() => undefined);
  }, 5000);

  const shutdown = async () => {
    clearInterval(heartbeatTimer);
    await app.close();
    await sfu.shutdown();
    await redis.close();
    await mongoClient.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.RTC_MEDIA_NODE_PORT, host: '127.0.0.1' });
}

main().catch((err) => {
  console.error('Failed to start rtc-media-node:', err);
  process.exit(1);
});
