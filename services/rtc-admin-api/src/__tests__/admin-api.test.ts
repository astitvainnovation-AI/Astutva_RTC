import { describe, expect, it } from 'vitest';
import { loadConfig } from '@yarortc/rtc-config';
import { InMemoryDataStore } from '@yarortc/db-models';
import { MemoryRedisStateStore } from '@yarortc/redis-state';
import { buildAdminApiApp, seedDevAdminAndTenant } from '../app.js';

describe('rtc-admin-api', () => {
  it('authenticates seeded super_admin, manages orgs & nodes, and records audit logs', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long',
      CREDENTIALS_ENCRYPTION_KEY: 'test-aes-key-at-least-32-characters-long',
    });
    const dataStore = new InMemoryDataStore();
    const redis = new MemoryRedisStateStore();

    await seedDevAdminAndTenant(dataStore, {
      adminEmail: 'admin@astitvainnovation.in',
      adminPassword: 'AstitvaAdmin#2026!',
      devEmail: 'dev@astitvainnovation.in',
      devPassword: 'AstitvaDev#2026!',
    });

    const app = await buildAdminApiApp({ config, dataStore, redis });

    const badLogin = await app.inject({
      method: 'POST',
      url: '/v1/admin/auth/login',
      payload: { email: 'admin@astitvainnovation.in', password: 'wrong' },
    });
    expect(badLogin.statusCode).toBe(401);

    const login = await app.inject({
      method: 'POST',
      url: '/v1/admin/auth/login',
      payload: { email: 'admin@astitvainnovation.in', password: 'AstitvaAdmin#2026!' },
    });
    expect(login.statusCode).toBe(200);
    const token = login.json().accessToken as string;

    const overview = await app.inject({
      method: 'GET',
      url: '/v1/admin/overview',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().overview.organizationsCount).toBe(1);

    const orgsRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/organizations',
      headers: { authorization: `Bearer ${token}` },
    });
    const orgId = orgsRes.json().organizations[0]._id as string;

    // Suspend requires explicit confirm: true
    const noConfirm = await app.inject({
      method: 'POST',
      url: `/v1/admin/organizations/${orgId}/suspend`,
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(noConfirm.statusCode).toBe(400);

    const suspend = await app.inject({
      method: 'POST',
      url: `/v1/admin/organizations/${orgId}/suspend`,
      headers: { authorization: `Bearer ${token}` },
      payload: { confirm: true, reason: 'policy test' },
    });
    expect(suspend.statusCode).toBe(200);
    expect(suspend.json().organization.status).toBe('suspended');

    const audits = await app.inject({
      method: 'GET',
      url: '/v1/admin/audit-logs',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(audits.statusCode).toBe(200);
    const actions = (audits.json().auditLogs as Array<{ action: string }>).map((a) => a.action);
    expect(actions).toContain('admin.login');
    expect(actions).toContain('admin.org.suspended');
  });
});
