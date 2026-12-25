import crypto from 'node:crypto';
import { loadConfig } from '@yarortc/rtc-config';
import { InMemoryDataStore } from '@yarortc/db-models';
import { MemoryRedisStateStore } from '@yarortc/redis-state';
import { buildRtcApiApp } from '@yarortc/rtc-api';
import { buildAdminApiApp, seedDevAdminAndTenant } from './app.js';

async function main(): Promise<void> {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('dev-launcher must NEVER run in NODE_ENV=production');
  }
  const config = loadConfig({
    NODE_ENV: 'development',
    RTC_API_PORT: '3201',
    RTC_ADMIN_API_PORT: '3203',
    JWT_SECRET: process.env['JWT_SECRET'] ?? 'dev-only-change-me-jwt-secret-min-32-chars',
    CREDENTIALS_ENCRYPTION_KEY:
      process.env['CREDENTIALS_ENCRYPTION_KEY'] ?? 'dev-only-change-me-32-byte-aes-key!',
  });

  const adminEmail = process.env['DEV_ADMIN_EMAIL'] ?? 'admin@astitvainnovation.in';
  const adminPassword =
    process.env['DEV_ADMIN_PASSWORD'] ?? `AstitvaAdm_${crypto.randomBytes(6).toString('hex')}!`;
  const devEmail = process.env['DEV_USER_EMAIL'] ?? 'dev@astitvainnovation.in';
  const devPassword =
    process.env['DEV_USER_PASSWORD'] ?? `AstitvaDev_${crypto.randomBytes(6).toString('hex')}!`;

  const dataStore = new InMemoryDataStore();
  const redis = new MemoryRedisStateStore();

  await seedDevAdminAndTenant(dataStore, {
    adminEmail,
    adminPassword,
    devEmail,
    devPassword,
  });

  const rtcApi = await buildRtcApiApp({ config, dataStore, redis, logger: false });
  const adminApi = await buildAdminApiApp({ config, dataStore, redis, logger: false });

  await rtcApi.listen({ port: config.RTC_API_PORT, host: '127.0.0.1' });
  await adminApi.listen({ port: config.RTC_ADMIN_API_PORT, host: '127.0.0.1' });

  console.log('=== ASTITVA RTC CLOUD LOCAL DEV PANELS READY ===');
  console.log(`RTC API:         http://127.0.0.1:${config.RTC_API_PORT}`);
  console.log(`Admin API:       http://127.0.0.1:${config.RTC_ADMIN_API_PORT}`);
  console.log(`Developer UI:    http://127.0.0.1:${config.DEVELOPER_PORTAL_PORT}`);
  console.log(`Super Admin UI:  http://127.0.0.1:${config.SUPER_ADMIN_PORTAL_PORT}`);
  console.log('--- Generated Local Dev Login Credentials (ephemeral) ---');
  console.log(`Super Admin ID:  ${adminEmail}`);
  console.log(`Super Admin PW:  ${adminPassword}`);
  console.log(`Developer ID:    ${devEmail}`);
  console.log(`Developer PW:    ${devPassword}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
