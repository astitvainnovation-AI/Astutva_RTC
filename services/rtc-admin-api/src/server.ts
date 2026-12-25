import { loadConfig } from '@yarortc/rtc-config';
import { MongoClient, MongoDataStore, ensureIndexesAndValidation } from '@yarortc/db-models';
import { IoRedisStateStore } from '@yarortc/redis-state';
import { buildAdminApiApp, seedDevAdminAndTenant } from './app.js';

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const mongoClient = new MongoClient(config.MONGODB_URI);
  await mongoClient.connect();
  const db = mongoClient.db(config.MONGODB_DB_NAME);
  await ensureIndexesAndValidation(db);

  const dataStore = new MongoDataStore(db);
  const redis = new IoRedisStateStore(config.REDIS_URL);

  if (process.env['SEED_ADMIN_EMAIL'] && process.env['SEED_ADMIN_PASSWORD']) {
    await seedDevAdminAndTenant(dataStore, {
      adminEmail: process.env['SEED_ADMIN_EMAIL'],
      adminPassword: process.env['SEED_ADMIN_PASSWORD'],
      devEmail: process.env['SEED_DEV_EMAIL'] ?? 'dev@astitvainnovation.in',
      devPassword: process.env['SEED_DEV_PASSWORD'] ?? process.env['SEED_ADMIN_PASSWORD'],
    });
  }

  const app = await buildAdminApiApp({ config, dataStore, redis, logger: true });
  await app.listen({ port: config.RTC_ADMIN_API_PORT, host: '127.0.0.1' });
}

main().catch((err) => {
  console.error('Failed to start rtc-admin-api:', err);
  process.exit(1);
});
