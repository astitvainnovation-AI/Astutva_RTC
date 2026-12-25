import { Redis } from 'ioredis';
import type { TenantNamespace } from '@yarortc/shared-types';

export interface RefreshTokenSession {
  userId: string;
  orgId: string;
  familyId: string;
  tokenHash: string;
  used: boolean;
  expiresAtMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
}

export function buildRedisKey(
  namespace: TenantNamespace,
  category: string,
  ...parts: string[]
): string {
  const root = namespace === 'yaro' ? 'yaro:rtc' : 'astitva:rtc';
  const sanitized = parts.map((p) => p.replace(/[^a-zA-Z0-9._-]/g, '_'));
  return [root, category, ...sanitized].join(':');
}

export interface RedisStateStore {
  ping(): Promise<boolean>;
  close(): Promise<void>;

  // Refresh token session management
  saveRefreshToken(
    namespace: TenantNamespace,
    jti: string,
    session: RefreshTokenSession,
    ttlSeconds: number,
  ): Promise<void>;
  getRefreshToken(
    namespace: TenantNamespace,
    jti: string,
  ): Promise<RefreshTokenSession | null>;
  markRefreshTokenUsed(
    namespace: TenantNamespace,
    jti: string,
    ttlSeconds: number,
  ): Promise<void>;
  revokeRefreshTokenFamily(
    namespace: TenantNamespace,
    familyId: string,
    ttlSeconds: number,
  ): Promise<void>;
  isRefreshTokenFamilyRevoked(
    namespace: TenantNamespace,
    familyId: string,
  ): Promise<boolean>;

  // RTC token revocation
  revokeRtcTokenJti(
    namespace: TenantNamespace,
    jti: string,
    ttlSeconds: number,
  ): Promise<void>;
  isRtcTokenRevoked(namespace: TenantNamespace, jti: string): Promise<boolean>;

  // Rate limiting
  checkRateLimit(
    namespace: TenantNamespace,
    scope: string,
    identifier: string,
    limit: number,
    windowMs: number,
  ): Promise<RateLimitResult>;
}

/**
 * Production / external Redis adapter using ioredis.
 * Never calls FLUSHDB or FLUSHALL.
 */
export class IoRedisStateStore implements RedisStateStore {
  private readonly client: Redis;

  constructor(redisUrl: string) {
    this.client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
    });
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.client.ping();
      return res === 'PONG';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.client.quit();
  }

  async saveRefreshToken(
    namespace: TenantNamespace,
    jti: string,
    session: RefreshTokenSession,
    ttlSeconds: number,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'refresh', jti);
    await this.client.set(key, JSON.stringify(session), 'EX', ttlSeconds);
  }

  async getRefreshToken(
    namespace: TenantNamespace,
    jti: string,
  ): Promise<RefreshTokenSession | null> {
    const key = buildRedisKey(namespace, 'refresh', jti);
    const raw = await this.client.get(key);
    if (!raw) return null;
    return JSON.parse(raw) as RefreshTokenSession;
  }

  async markRefreshTokenUsed(
    namespace: TenantNamespace,
    jti: string,
    ttlSeconds: number,
  ): Promise<void> {
    const existing = await this.getRefreshToken(namespace, jti);
    if (!existing) return;
    existing.used = true;
    await this.saveRefreshToken(namespace, jti, existing, Math.max(1, ttlSeconds));
  }

  async revokeRefreshTokenFamily(
    namespace: TenantNamespace,
    familyId: string,
    ttlSeconds: number,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'revoked_family', familyId);
    await this.client.set(key, '1', 'EX', Math.max(1, ttlSeconds));
  }

  async isRefreshTokenFamilyRevoked(
    namespace: TenantNamespace,
    familyId: string,
  ): Promise<boolean> {
    const key = buildRedisKey(namespace, 'revoked_family', familyId);
    const val = await this.client.get(key);
    return val === '1';
  }

  async revokeRtcTokenJti(
    namespace: TenantNamespace,
    jti: string,
    ttlSeconds: number,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'revoked_rtc_jti', jti);
    await this.client.set(key, '1', 'EX', Math.max(1, ttlSeconds));
  }

  async isRtcTokenRevoked(namespace: TenantNamespace, jti: string): Promise<boolean> {
    const key = buildRedisKey(namespace, 'revoked_rtc_jti', jti);
    const val = await this.client.get(key);
    return val === '1';
  }

  async checkRateLimit(
    namespace: TenantNamespace,
    scope: string,
    identifier: string,
    limit: number,
    windowMs: number,
  ): Promise<RateLimitResult> {
    const key = buildRedisKey(namespace, 'ratelimit', scope, identifier);
    const count = await this.client.incr(key);
    if (count === 1) {
      await this.client.pexpire(key, windowMs);
    }
    const pttl = await this.client.pttl(key);
    const resetAtMs = Date.now() + (pttl > 0 ? pttl : windowMs);
    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      resetAtMs,
    };
  }
}

/**
 * Deterministic in-memory Redis store for isolated unit & API tests.
 */
export class MemoryRedisStateStore implements RedisStateStore {
  private readonly store = new Map<string, { value: string; expiresAtMs: number }>();

  private getValid(key: string): string | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAtMs) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {
    this.store.clear();
  }

  async saveRefreshToken(
    namespace: TenantNamespace,
    jti: string,
    session: RefreshTokenSession,
    ttlSeconds: number,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'refresh', jti);
    this.store.set(key, {
      value: JSON.stringify(session),
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }

  async getRefreshToken(
    namespace: TenantNamespace,
    jti: string,
  ): Promise<RefreshTokenSession | null> {
    const key = buildRedisKey(namespace, 'refresh', jti);
    const raw = this.getValid(key);
    return raw ? (JSON.parse(raw) as RefreshTokenSession) : null;
  }

  async markRefreshTokenUsed(
    namespace: TenantNamespace,
    jti: string,
    ttlSeconds: number,
  ): Promise<void> {
    const existing = await this.getRefreshToken(namespace, jti);
    if (!existing) return;
    existing.used = true;
    await this.saveRefreshToken(namespace, jti, existing, Math.max(1, ttlSeconds));
  }

  async revokeRefreshTokenFamily(
    namespace: TenantNamespace,
    familyId: string,
    ttlSeconds: number,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'revoked_family', familyId);
    this.store.set(key, {
      value: '1',
      expiresAtMs: Date.now() + Math.max(1, ttlSeconds) * 1000,
    });
  }

  async isRefreshTokenFamilyRevoked(
    namespace: TenantNamespace,
    familyId: string,
  ): Promise<boolean> {
    const key = buildRedisKey(namespace, 'revoked_family', familyId);
    return this.getValid(key) === '1';
  }

  async revokeRtcTokenJti(
    namespace: TenantNamespace,
    jti: string,
    ttlSeconds: number,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'revoked_rtc_jti', jti);
    this.store.set(key, {
      value: '1',
      expiresAtMs: Date.now() + Math.max(1, ttlSeconds) * 1000,
    });
  }

  async isRtcTokenRevoked(namespace: TenantNamespace, jti: string): Promise<boolean> {
    const key = buildRedisKey(namespace, 'revoked_rtc_jti', jti);
    return this.getValid(key) === '1';
  }

  async checkRateLimit(
    namespace: TenantNamespace,
    scope: string,
    identifier: string,
    limit: number,
    windowMs: number,
  ): Promise<RateLimitResult> {
    const key = buildRedisKey(namespace, 'ratelimit', scope, identifier);
    const now = Date.now();
    const existing = this.store.get(key);
    if (!existing || now >= existing.expiresAtMs) {
      const expiresAtMs = now + windowMs;
      this.store.set(key, { value: '1', expiresAtMs });
      return { allowed: true, remaining: Math.max(0, limit - 1), resetAtMs: expiresAtMs };
    }
    const nextCount = Number(existing.value) + 1;
    existing.value = String(nextCount);
    return {
      allowed: nextCount <= limit,
      remaining: Math.max(0, limit - nextCount),
      resetAtMs: existing.expiresAtMs,
    };
  }
}
