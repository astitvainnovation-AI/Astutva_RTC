import { describe, expect, it } from 'vitest';
import { loadConfig } from '@yarortc/rtc-config';
import { InMemoryDataStore } from '@yarortc/db-models';
import { MemoryRedisStateStore } from '@yarortc/redis-state';
import {
  encryptSecret,
  generateAppCertificate,
  generateAppId,
  hashPassword,
} from '@yarortc/shared-crypto';
import { buildAdminApiApp, seedDevAdminAndTenant } from '../app.js';

describe('rtc-admin-api security & authorization audit tests', () => {
  it('authenticates seeded super_admin, manages orgs & nodes, redacts secrets, and supports logout revocation', async () => {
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

    // Create a project with an encrypted App Certificate to verify secret redaction
    const orgs = await dataStore.listOrganizations();
    const orgId = orgs[0]!._id;
    const appId = generateAppId();
    const rawCert = generateAppCertificate();
    const encCert = encryptSecret(rawCert, config.CREDENTIALS_ENCRYPTION_KEY);
    await dataStore.createProject({
      _id: 'proj-sec-1',
      orgId,
      name: 'Secret Redact Project',
      environment: 'production',
      appId,
      status: 'active',
      allowedIps: [],
      limits: { maxConcurrentUsers: 100, maxChannels: 20 },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await dataStore.createProjectCredential({
      _id: 'cred-sec-1',
      orgId,
      projectId: 'proj-sec-1',
      appId,
      certificateHash: 'hash',
      certificateEncrypted: encCert,
      version: 1,
      status: 'active',
      createdBy: 'dev',
      createdAt: new Date(),
    });

    const app = await buildAdminApiApp({ config, dataStore, redis });

    // Unauthenticated access blocked
    const unauth = await app.inject({ method: 'GET', url: '/v1/admin/overview' });
    expect(unauth.statusCode).toBe(401);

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

    // Secret redaction check on /v1/admin/projects
    const projs = await app.inject({
      method: 'GET',
      url: '/v1/admin/projects',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(projs.statusCode).toBe(200);
    const projsStr = JSON.stringify(projs.json());
    expect(projsStr).not.toContain(rawCert);
    expect(projsStr).not.toContain(encCert);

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

    // Audit logs cannot be deleted or modified
    const delAudit = await app.inject({
      method: 'DELETE',
      url: '/v1/admin/audit-logs',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delAudit.statusCode).toBe(404);

    // Logout revokes token immediately
    const logout = await app.inject({
      method: 'POST',
      url: '/v1/admin/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logout.statusCode).toBe(204);

    const afterLogout = await app.inject({
      method: 'GET',
      url: '/v1/admin/overview',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(afterLogout.statusCode).toBe(401);
    expect(afterLogout.json().error.code).toBe('RTC_TOKEN_REVOKED');
  });

  it('enforces auditor read-only RBAC and login brute-force rate limiting', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long',
      CREDENTIALS_ENCRYPTION_KEY: 'test-aes-key-at-least-32-characters-long',
    });
    const dataStore = new InMemoryDataStore();
    const redis = new MemoryRedisStateStore();

    await dataStore.createAdminUser({
      _id: 'auditor-1',
      email: 'auditor@astitvainnovation.in',
      name: 'Auditor',
      passwordHash: await hashPassword('AuditorPass#2026!'),
      role: 'auditor',
      mfaEnabled: false,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const app = await buildAdminApiApp({ config, dataStore, redis });
    const login = await app.inject({
      method: 'POST',
      url: '/v1/admin/auth/login',
      payload: { email: 'auditor@astitvainnovation.in', password: 'AuditorPass#2026!' },
    });
    const audToken = login.json().accessToken as string;

    // Auditor can read overview
    const ov = await app.inject({
      method: 'GET',
      url: '/v1/admin/overview',
      headers: { authorization: `Bearer ${audToken}` },
    });
    expect(ov.statusCode).toBe(200);

    // Auditor CANNOT suspend org or drain node
    const sus = await app.inject({
      method: 'POST',
      url: '/v1/admin/organizations/org-1/suspend',
      headers: { authorization: `Bearer ${audToken}` },
      payload: { confirm: true },
    });
    expect(sus.statusCode).toBe(403);

    const drain = await app.inject({
      method: 'POST',
      url: '/v1/admin/nodes/node-1/drain',
      headers: { authorization: `Bearer ${audToken}` },
    });
    expect(drain.statusCode).toBe(403);

    // Brute-force login rate limit (10 attempts/window -> 11th returns 429)
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const r = await app.inject({
        method: 'POST',
        url: '/v1/admin/auth/login',
        payload: { email: 'auditor@astitvainnovation.in', password: 'bad' },
      });
      lastStatus = r.statusCode;
    }
    expect(lastStatus).toBe(429);
  });
});
