import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import {
  RTCAppError,
  RTCErrorCode,
  type AccessTokenClaims,
  type OrgRole,
  type Permission,
  type TenantNamespace,
} from '@yarortc/shared-types';
import { sha256Hex } from '@yarortc/shared-crypto';
import type { RedisStateStore } from '@yarortc/redis-state';

const JWT_ISSUER = 'astitva-rtc-cloud';
const JWT_AUDIENCE = 'astitva-rtc-api';

export const RBAC_PERMISSIONS: Record<OrgRole, ReadonlySet<Permission>> = {
  org_owner: new Set<Permission>([
    'org:read',
    'org:update',
    'org:members:read',
    'org:members:manage',
    'project:create',
    'project:read',
    'project:update',
    'project:delete',
    'credentials:generate',
    'credentials:rotate',
    'apikey:create',
    'apikey:read',
    'apikey:revoke',
    'token:rtc:generate',
    'audit:read',
  ]),
  org_admin: new Set<Permission>([
    'org:read',
    'org:update',
    'org:members:read',
    'org:members:manage',
    'project:create',
    'project:read',
    'project:update',
    'project:delete',
    'credentials:generate',
    'credentials:rotate',
    'apikey:create',
    'apikey:read',
    'apikey:revoke',
    'token:rtc:generate',
    'audit:read',
  ]),
  developer: new Set<Permission>([
    'org:read',
    'org:members:read',
    'project:create',
    'project:read',
    'project:update',
    'credentials:generate',
    'apikey:create',
    'apikey:read',
    'token:rtc:generate',
  ]),
  viewer: new Set<Permission>(['org:read', 'org:members:read', 'project:read', 'apikey:read']),
};

export function hasPermission(role: OrgRole, permission: Permission): boolean {
  return RBAC_PERMISSIONS[role]?.has(permission) ?? false;
}

export function assertPermission(role: OrgRole, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new RTCAppError(
      RTCErrorCode.FORBIDDEN,
      `Role "${role}" lacks required permission "${permission}"`,
      403,
    );
  }
}

export function assertOrgScope(actorOrgId: string, targetOrgId: string): void {
  if (actorOrgId !== targetOrgId) {
    throw new RTCAppError(
      RTCErrorCode.FORBIDDEN,
      'Cross-tenant access denied',
      403,
    );
  }
}

export async function signAccessToken(
  claims: Omit<AccessTokenClaims, 'jti' | 'type'>,
  secret: string,
  ttlSeconds: number,
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  const jti = crypto.randomUUID();
  return new SignJWT({
    email: claims.email,
    orgId: claims.orgId,
    role: claims.role,
    namespace: claims.namespace,
    jti,
    type: 'access',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function verifyAccessToken(
  token: string,
  secret: string,
): Promise<AccessTokenClaims> {
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, {
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.orgId !== 'string' ||
      typeof payload.role !== 'string' ||
      typeof payload.email !== 'string' ||
      typeof payload.namespace !== 'string' ||
      typeof payload.jti !== 'string' ||
      payload.type !== 'access'
    ) {
      throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Invalid access token claims', 401);
    }
    return {
      sub: payload.sub,
      email: payload.email,
      orgId: payload.orgId,
      role: payload.role as OrgRole,
      namespace: payload.namespace as TenantNamespace,
      jti: payload.jti,
      type: 'access',
    };
  } catch (err) {
    if (err instanceof RTCAppError) throw err;
    const message = err instanceof Error && err.name === 'JWTExpired'
      ? 'Access token expired'
      : 'Invalid access token';
    const code = err instanceof Error && err.name === 'JWTExpired'
      ? RTCErrorCode.TOKEN_EXPIRED
      : RTCErrorCode.INVALID_TOKEN;
    throw new RTCAppError(code, message, 401);
  }
}

export interface RefreshTokenPayload {
  jti: string;
  familyId: string;
  namespace: TenantNamespace;
  secret: string;
}

export async function issueRefreshToken(
  redis: RedisStateStore,
  params: {
    userId: string;
    orgId: string;
    namespace: TenantNamespace;
    familyId?: string;
    ttlSeconds: number;
  },
): Promise<string> {
  const jti = crypto.randomUUID();
  const familyId = params.familyId ?? crypto.randomUUID();
  const secret = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(secret);

  await redis.saveRefreshToken(
    params.namespace,
    jti,
    {
      userId: params.userId,
      orgId: params.orgId,
      familyId,
      tokenHash,
      used: false,
      expiresAtMs: Date.now() + params.ttlSeconds * 1000,
    },
    params.ttlSeconds,
  );

  return Buffer.from(
    JSON.stringify({ jti, familyId, namespace: params.namespace, secret }),
    'utf8',
  ).toString('base64url');
}

export async function rotateRefreshToken(
  redis: RedisStateStore,
  rawRefreshToken: string,
  ttlSeconds: number,
): Promise<{
  userId: string;
  orgId: string;
  namespace: TenantNamespace;
  nextRefreshToken: string;
}> {
  let parsed: RefreshTokenPayload;
  try {
    parsed = JSON.parse(
      Buffer.from(rawRefreshToken, 'base64url').toString('utf8'),
    ) as RefreshTokenPayload;
  } catch {
    throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Malformed refresh token', 401);
  }

  if (!parsed.jti || !parsed.familyId || !parsed.namespace || !parsed.secret) {
    throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Invalid refresh token', 401);
  }

  const familyRevoked = await redis.isRefreshTokenFamilyRevoked(
    parsed.namespace,
    parsed.familyId,
  );
  if (familyRevoked) {
    throw new RTCAppError(
      RTCErrorCode.TOKEN_REVOKED,
      'Refresh token family has been revoked',
      401,
    );
  }

  const session = await redis.getRefreshToken(parsed.namespace, parsed.jti);
  if (!session) {
    throw new RTCAppError(
      RTCErrorCode.TOKEN_EXPIRED,
      'Refresh token expired or unknown',
      401,
    );
  }

  if (session.used) {
    // Reuse detection: revoke the entire token family immediately
    await redis.revokeRefreshTokenFamily(parsed.namespace, session.familyId, ttlSeconds);
    throw new RTCAppError(
      RTCErrorCode.TOKEN_REUSE_DETECTED,
      'Refresh token reuse detected; session family revoked',
      401,
    );
  }

  if (sha256Hex(parsed.secret) !== session.tokenHash) {
    throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Refresh token mismatch', 401);
  }

  const remainingSec = Math.max(1, Math.ceil((session.expiresAtMs - Date.now()) / 1000));
  await redis.markRefreshTokenUsed(parsed.namespace, parsed.jti, remainingSec);

  const nextRefreshToken = await issueRefreshToken(redis, {
    userId: session.userId,
    orgId: session.orgId,
    namespace: parsed.namespace,
    familyId: session.familyId,
    ttlSeconds,
  });

  return {
    userId: session.userId,
    orgId: session.orgId,
    namespace: parsed.namespace,
    nextRefreshToken,
  };
}
