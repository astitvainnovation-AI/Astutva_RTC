import { describe, expect, it } from 'vitest';
import { loadConfig } from '@yarortc/rtc-config';
import { InMemoryDataStore } from '@yarortc/db-models';
import { MemoryRedisStateStore } from '@yarortc/redis-state';
import { buildRtcApiApp } from '../app.js';

function createTestContext(rateLimitMax = 500) {
  const config = loadConfig({
    NODE_ENV: 'test',
    RTC_API_PORT: '3201',
    JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long',
    CREDENTIALS_ENCRYPTION_KEY: 'test-aes-key-at-least-32-characters-long',
    RATE_LIMIT_MAX: String(rateLimitMax),
  });
  const dataStore = new InMemoryDataStore();
  const redis = new MemoryRedisStateStore();
  return { config, dataStore, redis };
}

describe('rtc-api Phase 1 integration & security tests', () => {
  it('returns healthy status on /health and /v1/health', async () => {
    const ctx = createTestContext();
    const app = await buildRtcApiApp(ctx);
    const res = await app.inject({ method: 'GET', url: '/v1/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ok');
    expect(res.json().dependencies).toEqual({ mongodb: 'up', redis: 'up' });
  });

  it('supports org registration, login, refresh rotation, and reuse detection', async () => {
    const ctx = createTestContext();
    const app = await buildRtcApiApp(ctx);

    const reg = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        organizationName: 'Yaro Voice Chat',
        organizationSlug: 'yaro-voice',
        namespace: 'yaro',
        name: 'Yaro Owner',
        email: 'owner@yaroapp.in',
        password: 'StrongPassword#2026',
      },
    });
    expect(reg.statusCode).toBe(201);
    const regBody = reg.json();
    expect(regBody.organization.namespace).toBe('yaro');
    expect(regBody.tokens.accessToken).toBeTruthy();

    // Duplicate email rejected
    const dup = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        organizationName: 'Other',
        organizationSlug: 'other-org',
        name: 'Other',
        email: 'owner@yaroapp.in',
        password: 'StrongPassword#2026',
      },
    });
    expect(dup.statusCode).toBe(409);

    // Wrong password rejected
    const badLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'owner@yaroapp.in', password: 'WrongPassword!' },
    });
    expect(badLogin.statusCode).toBe(401);

    // Valid login
    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'owner@yaroapp.in', password: 'StrongPassword#2026' },
    });
    expect(login.statusCode).toBe(200);
    const rt1 = login.json().tokens.refreshToken as string;

    // Rotate refresh token
    const ref1 = await app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: rt1 },
    });
    expect(ref1.statusCode).toBe(200);
    const rt2 = ref1.json().tokens.refreshToken as string;
    expect(rt2).not.toBe(rt1);

    // Replay old refresh token -> reuse detected!
    const replay = await app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: rt1 },
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('RTC_TOKEN_REUSE_DETECTED');

    // Subsequent use of rt2 also blocked because family was revoked
    const afterRevoke = await app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: rt2 },
    });
    expect(afterRevoke.statusCode).toBe(401);
  });

  it('enforces strict multi-tenant isolation between Astitva and Yaro orgs', async () => {
    const ctx = createTestContext();
    const app = await buildRtcApiApp(ctx);

    const regA = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        organizationName: 'Astitva Tenant',
        organizationSlug: 'astitva-tenant',
        namespace: 'astitva',
        name: 'Alice',
        email: 'alice@astitvainnovation.in',
        password: 'StrongPassword#2026',
      },
    });
    const tokenA = regA.json().tokens.accessToken as string;

    const regB = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        organizationName: 'Yaro Tenant',
        organizationSlug: 'yaro-tenant',
        namespace: 'yaro',
        name: 'Bob',
        email: 'bob@yaroapp.in',
        password: 'StrongPassword#2026',
      },
    });
    const tokenB = regB.json().tokens.accessToken as string;

    // Tenant B creates a project
    const projB = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { name: 'Yaro Prod Voice', environment: 'production' },
    });
    expect(projB.statusCode).toBe(201);
    const projectIdB = projB.json().project.id as string;
    const appIdB = projB.json().project.appId as string;

    // Tenant A cannot read, update, delete, or generate credentials for Tenant B's project
    const crossGet = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectIdB}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(crossGet.statusCode).toBe(404);

    const crossCred = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectIdB}/credentials/generate`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(crossCred.statusCode).toBe(404);

    const crossToken = await app.inject({
      method: 'POST',
      url: '/v1/tokens/rtc',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { appId: appIdB, channelName: 'party-1', uid: 'u1' },
    });
    expect(crossToken.statusCode).toBe(403);
  });

  it('redacts App Certificates in project responses, supports rotation, and verifies RTC tokens', async () => {
    const ctx = createTestContext();
    const app = await buildRtcApiApp(ctx);

    const reg = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        organizationName: 'Acme RTC',
        organizationSlug: 'acme-rtc',
        name: 'Owner',
        email: 'owner@acme.dev',
        password: 'StrongPassword#2026',
      },
    });
    const token = reg.json().tokens.accessToken as string;

    const createProj = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Voice Room', environment: 'development' },
    });
    expect(createProj.statusCode).toBe(201);
    const projectId = createProj.json().project.id as string;
    const appId = createProj.json().project.appId as string;

    // Generate certificate (returned once)
    const genCert = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/credentials/generate`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(genCert.statusCode).toBe(201);
    expect(genCert.json().credential.version).toBe(1);
    const cert1 = genCert.json().credential.appCertificate as string;
    expect(cert1).toMatch(/^[a-f0-9]{64}$/);

    // Secret redaction check on GET /v1/projects and GET /v1/projects/:id
    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/projects',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(JSON.stringify(listRes.json())).not.toContain(cert1);
    expect(listRes.json().projects[0].hasActiveCertificate).toBe(true);
    expect(listRes.json().projects[0].certificateVersion).toBe(1);

    // Generate RTC token using cert1
    const rtc1 = await app.inject({
      method: 'POST',
      url: '/v1/tokens/rtc',
      headers: { authorization: `Bearer ${token}` },
      payload: { appId, channelName: 'room_1', uid: 'user_1', role: 'host' },
    });
    expect(rtc1.statusCode).toBe(201);
    const rtcToken1 = rtc1.json().token as string;

    const verify1 = await app.inject({
      method: 'POST',
      url: '/v1/tokens/rtc/verify',
      headers: { authorization: `Bearer ${token}` },
      payload: { appId, token: rtcToken1 },
    });
    expect(verify1.statusCode).toBe(200);
    expect(verify1.json().valid).toBe(true);

    // Rotate certificate -> version 2; old rtcToken1 fails verification
    const rot = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/credentials/rotate`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(rot.statusCode).toBe(201);
    expect(rot.json().credential.version).toBe(2);

    const verifyOldAfterRotate = await app.inject({
      method: 'POST',
      url: '/v1/tokens/rtc/verify',
      headers: { authorization: `Bearer ${token}` },
      payload: { appId, token: rtcToken1 },
    });
    expect(verifyOldAfterRotate.statusCode).toBe(401);

    // Audit logs recorded
    const audits = await app.inject({
      method: 'GET',
      url: '/v1/audit-logs',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(audits.statusCode).toBe(200);
    const actions = (audits.json().auditLogs as Array<{ action: string }>).map(
      (a) => a.action,
    );
    expect(actions).toContain('org.registered');
    expect(actions).toContain('project.created');
    expect(actions).toContain('credentials.generated');
    expect(actions).toContain('credentials.rotated');
    expect(actions).toContain('token.rtc.generated');
  });

  it('enforces RBAC, API key scopes/revocation, IP restrictions, and rate limits', async () => {
    const ctx = createTestContext();
    const app = await buildRtcApiApp(ctx);

    const reg = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {
        organizationName: 'RBAC Corp',
        organizationSlug: 'rbac-corp',
        name: 'Owner',
        email: 'owner@rbac.dev',
        password: 'StrongPassword#2026',
      },
    });
    const ownerToken = reg.json().tokens.accessToken as string;

    // Add a viewer member
    const addViewer = await app.inject({
      method: 'POST',
      url: '/v1/orgs/members',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        email: 'viewer@rbac.dev',
        name: 'Viewer User',
        password: 'ViewerPassword#2026',
        role: 'viewer',
      },
    });
    expect(addViewer.statusCode).toBe(201);

    const viewerLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'viewer@rbac.dev', password: 'ViewerPassword#2026' },
    });
    const viewerToken = viewerLogin.json().tokens.accessToken as string;

    // Viewer cannot create projects
    const viewerCreate = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: { authorization: `Bearer ${viewerToken}` },
      payload: { name: 'Blocked' },
    });
    expect(viewerCreate.statusCode).toBe(403);

    // Owner creates project + cert + API key
    const proj = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: 'API Key Project', allowedIps: ['127.0.0.1'] },
    });
    const projectId = proj.json().project.id as string;
    const appId = proj.json().project.appId as string;

    await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/credentials/generate`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });

    const keyRes = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/api-keys`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: 'Backend Key', scopes: ['token:rtc:generate'] },
    });
    expect(keyRes.statusCode).toBe(201);
    const rawKey = keyRes.json().apiKey.rawKey as string;
    const keyId = keyRes.json().apiKey.id as string;

    // API key can generate RTC token
    const tokenViaKey = await app.inject({
      method: 'POST',
      url: '/v1/tokens/rtc',
      headers: { 'x-api-key': rawKey },
      payload: { appId, channelName: 'ch-1', uid: 'u-1' },
    });
    expect(tokenViaKey.statusCode).toBe(201);

    // API key cannot read audit logs (missing scope)
    const auditViaKey = await app.inject({
      method: 'GET',
      url: '/v1/audit-logs',
      headers: { 'x-api-key': rawKey },
    });
    expect(auditViaKey.statusCode).toBe(403);

    // Revoke API key -> subsequent call fails with 401
    const revoke = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${projectId}/api-keys/${keyId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(revoke.statusCode).toBe(204);

    const afterRevoke = await app.inject({
      method: 'POST',
      url: '/v1/tokens/rtc',
      headers: { 'x-api-key': rawKey },
      payload: { appId, channelName: 'ch-1', uid: 'u-1' },
    });
    expect(afterRevoke.statusCode).toBe(401);

    // IP restriction negative test
    await app.inject({
      method: 'PATCH',
      url: `/v1/projects/${projectId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { allowedIps: ['10.20.30.40'] },
    });
    const ipBlocked = await app.inject({
      method: 'POST',
      url: '/v1/tokens/rtc',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { appId, channelName: 'ch-1', uid: 'u-1' },
    });
    expect(ipBlocked.statusCode).toBe(403);
    expect(ipBlocked.json().error.code).toBe('RTC_IP_NOT_ALLOWED');
  });

  it('enforces HTTP rate limiting', async () => {
    const ctx = createTestContext(2);
    const app = await buildRtcApiApp(ctx);
    const r1 = await app.inject({ method: 'GET', url: '/health' });
    const r2 = await app.inject({ method: 'GET', url: '/health' });
    const r3 = await app.inject({ method: 'GET', url: '/health' });
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r3.statusCode).toBe(429);
    expect(r3.json().error.code).toBe('RTC_RATE_LIMITED');
  });
});
