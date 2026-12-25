import { loadConfig } from '@yarortc/rtc-config';
import { MongoClient, MongoDataStore, ensureIndexesAndValidation } from '@yarortc/db-models';
import { IoRedisStateStore } from '@yarortc/redis-state';
import { buildRtcApiApp } from './app.js';

async function main(): Promise<void> {
  const config = loadConfig(process.env);

  const mongoClient = new MongoClient(config.MONGODB_URI);
  await mongoClient.connect();
  const db = mongoClient.db(config.MONGODB_DB_NAME);
  await ensureIndexesAndValidation(db);

  const dataStore = new MongoDataStore(db);
  const redis = new IoRedisStateStore(config.REDIS_URL);

  const app = await buildRtcApiApp({
    config,
    dataStore,
    redis,
    logger: true,
  });

  const shutdown = async () => {
    await app.close();
    await redis.close();
    await mongoClient.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.RTC_API_PORT, host: '127.0.0.1' });
}

main().catch((err) => {
  console.error('Failed to start rtc-api:', err);
  process.exit(1);
});
