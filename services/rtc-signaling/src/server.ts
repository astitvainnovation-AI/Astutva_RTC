import os from 'node:os';
import { loadConfig } from '@yarortc/rtc-config';
import { MongoClient, MongoDataStore, ensureIndexesAndValidation } from '@yarortc/db-models';
import { IoRedisStateStore } from '@yarortc/redis-state';
import { MediasoupSfuEngine } from '@yarortc/sfu-core';
import { startSignalingServer } from './signaling-server.js';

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

  await sfu.init(1);

  const server = await startSignalingServer({
    nodeId,
    config,
    dataStore,
    redis,
    sfu,
  });

  const shutdown = async () => {
    await server.close();
    await sfu.shutdown();
    await redis.close();
    await mongoClient.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start rtc-signaling:', err);
  process.exit(1);
});
