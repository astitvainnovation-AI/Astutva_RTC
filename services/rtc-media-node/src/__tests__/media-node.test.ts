import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '@yarortc/rtc-config';
import { InMemoryDataStore } from '@yarortc/db-models';
import { MemoryRedisStateStore } from '@yarortc/redis-state';
import { MediasoupSfuEngine } from '@yarortc/sfu-core';
import { buildMediaNodeApp } from '../app.js';

describe('rtc-media-node', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long',
    CREDENTIALS_ENCRYPTION_KEY: 'test-aes-key-at-least-32-characters-long',
    MEDIA_NODE_AUTH_SECRET: 'node-secret-test-12345',
  });
  const dataStore = new InMemoryDataStore();
  const redis = new MemoryRedisStateStore();
  const sfu = new MediasoupSfuEngine({
    listenIp: '127.0.0.1',
    announcedIp: '127.0.0.1',
    rtcMinPort: 40251,
    rtcMaxPort: 40300,
  });

  beforeAll(async () => {
    await sfu.init(1);
  });

  afterAll(async () => {
    await sfu.shutdown();
  });

  it('registers node, publishes heartbeat, enforces node auth, and supports drain/disable/enable', async () => {
    const { app } = await buildMediaNodeApp({
      nodeId: 'media-test-01',
      config,
      dataStore,
      redis,
      sfu,
    });

    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json().activeWorkers).toBe(1);

    const hb = await redis.getNodeHeartbeat('media-test-01');
    expect(hb).not.toBeNull();
    expect(hb?.status).toBe('active');

    // Unauthenticated internal call rejected
    const unauth = await app.inject({ method: 'GET', url: '/internal/status' });
    expect(unauth.statusCode).toBe(401);

    // Authenticated status
    const status = await app.inject({
      method: 'GET',
      url: '/internal/status',
      headers: { 'x-node-secret': 'node-secret-test-12345' },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json().sfu.workers.length).toBe(1);

    // Disable & enable
    const dis = await app.inject({
      method: 'POST',
      url: '/internal/disable',
      headers: { 'x-node-secret': 'node-secret-test-12345' },
    });
    expect(dis.statusCode).toBe(200);
    expect(dis.json().status).toBe('disabled');

    const en = await app.inject({
      method: 'POST',
      url: '/internal/enable',
      headers: { 'x-node-secret': 'node-secret-test-12345' },
    });
    expect(en.statusCode).toBe(200);
    expect(en.json().status).toBe('active');

    // Drain
    const drain = await app.inject({
      method: 'POST',
      url: '/internal/drain',
      headers: { 'x-node-secret': 'node-secret-test-12345' },
    });
    expect(drain.statusCode).toBe(200);
    expect(drain.json().status).toBe('draining');
  });
});
