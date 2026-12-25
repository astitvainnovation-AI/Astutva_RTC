import { describe, expect, it } from 'vitest';
import { MemoryRedisStateStore } from '@yarortc/redis-state';
import {
  assertOrgScope,
  assertPermission,
  hasPermission,
  issueRefreshToken,
  rotateRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from '../index.js';

const SECRET = 'test-jwt-secret-at-least-32-characters-long';

describe('rtc-auth', () => {
  it('signs and verifies short-lived access tokens', async () => {
    const jwt = await signAccessToken(
      {
        sub: 'user-1',
        email: 'dev@astitvainnovation.in',
        orgId: 'org-1',
        role: 'developer',
        namespace: 'astitva',
      },
      SECRET,
      300,
    );
    const claims = await verifyAccessToken(jwt, SECRET);
    expect(claims.sub).toBe('user-1');
    expect(claims.orgId).toBe('org-1');
    expect(claims.role).toBe('developer');

    await expect(verifyAccessToken(jwt, 'wrong-secret-at-least-32-characters-long')).rejects.toThrow();
  });

  it('enforces RBAC permissions and cross-tenant org scope', () => {
    expect(hasPermission('org_owner', 'credentials:rotate')).toBe(true);
    expect(hasPermission('viewer', 'project:create')).toBe(false);
    expect(() => assertPermission('viewer', 'project:create')).toThrow();
    expect(() => assertOrgScope('org-1', 'org-2')).toThrow(/Cross-tenant/i);
  });

  it('rotates refresh tokens and revokes family on reuse', async () => {
    const redis = new MemoryRedisStateStore();
    const rt1 = await issueRefreshToken(redis, {
      userId: 'user-1',
      orgId: 'org-1',
      namespace: 'yaro',
      ttlSeconds: 3600,
    });
    const res1 = await rotateRefreshToken(redis, rt1, 3600);
    expect(res1.nextRefreshToken).not.toBe(rt1);

    // Reusing rt1 triggers family revocation
    await expect(rotateRefreshToken(redis, rt1, 3600)).rejects.toThrow(/reuse/i);
    // Subsequent use of rt2 is also revoked
    await expect(rotateRefreshToken(redis, res1.nextRefreshToken, 3600)).rejects.toThrow(
      /revoked/i,
    );
  });
});
