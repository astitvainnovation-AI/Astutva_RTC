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

export interface RoomRedisState {
  roomId: string;
  projectId: string;
  channelName: string;
  nodeId: string;
  routerId: string;
  createdAtMs: number;
}

export interface ParticipantRedisState {
  sessionId: string;
  uid: string;
  role: string;
  joinedAtMs: number;
}

export interface NodeHeartbeatState {
  nodeId: string;
  status: string;
  cpuPercent: number;
  memoryUsedMb: number;
  activeRooms: number;
  updatedAtMs: number;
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

  // Phase 2: Room, Participant & Node Heartbeat State
  saveRoomState(
    namespace: TenantNamespace,
    projectId: string,
    channelName: string,
    state: RoomRedisState,
    ttlSeconds?: number,
  ): Promise<void>;
  getRoomState(
    namespace: TenantNamespace,
    projectId: string,
    channelName: string,
  ): Promise<RoomRedisState | null>;
  deleteRoomState(
    namespace: TenantNamespace,
    projectId: string,
    channelName: string,
  ): Promise<void>;
  upsertParticipantState(
    namespace: TenantNamespace,
    roomId: string,
    state: ParticipantRedisState,
  ): Promise<void>;
  removeParticipantState(
    namespace: TenantNamespace,
    roomId: string,
    sessionId: string,
  ): Promise<void>;
  listRoomParticipants(
    namespace: TenantNamespace,
    roomId: string,
  ): Promise<ParticipantRedisState[]>;
  saveNodeHeartbeat(
    nodeId: string,
    heartbeat: NodeHeartbeatState,
    ttlSeconds?: number,
  ): Promise<void>;
  getNodeHeartbeat(nodeId: string): Promise<NodeHeartbeatState | null>;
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

  async saveRoomState(
    namespace: TenantNamespace,
    projectId: string,
    channelName: string,
    state: RoomRedisState,
    ttlSeconds = 86400,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'room', projectId, channelName);
    await this.client.set(key, JSON.stringify(state), 'EX', ttlSeconds);
  }

  async getRoomState(
    namespace: TenantNamespace,
    projectId: string,
    channelName: string,
  ): Promise<RoomRedisState | null> {
    const key = buildRedisKey(namespace, 'room', projectId, channelName);
    const raw = await this.client.get(key);
    return raw ? (JSON.parse(raw) as RoomRedisState) : null;
  }

  async deleteRoomState(
    namespace: TenantNamespace,
    projectId: string,
    channelName: string,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'room', projectId, channelName);
    await this.client.del(key);
  }

  async upsertParticipantState(
    namespace: TenantNamespace,
    roomId: string,
    state: ParticipantRedisState,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'participants', roomId);
    await this.client.hset(key, state.sessionId, JSON.stringify(state));
  }

  async removeParticipantState(
    namespace: TenantNamespace,
    roomId: string,
    sessionId: string,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'participants', roomId);
    await this.client.hdel(key, sessionId);
  }

  async listRoomParticipants(
    namespace: TenantNamespace,
    roomId: string,
  ): Promise<ParticipantRedisState[]> {
    const key = buildRedisKey(namespace, 'participants', roomId);
    const map = await this.client.hgetall(key);
    return Object.values(map).map((v) => JSON.parse(v) as ParticipantRedisState);
  }

  async saveNodeHeartbeat(
    nodeId: string,
    heartbeat: NodeHeartbeatState,
    ttlSeconds = 15,
  ): Promise<void> {
    const key = buildRedisKey('astitva', 'node', 'heartbeat', nodeId);
    await this.client.set(key, JSON.stringify(heartbeat), 'EX', ttlSeconds);
  }

  async getNodeHeartbeat(nodeId: string): Promise<NodeHeartbeatState | null> {
    const key = buildRedisKey('astitva', 'node', 'heartbeat', nodeId);
    const raw = await this.client.get(key);
    return raw ? (JSON.parse(raw) as NodeHeartbeatState) : null;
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

  async saveRoomState(
    namespace: TenantNamespace,
    projectId: string,
    channelName: string,
    state: RoomRedisState,
    ttlSeconds = 86400,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'room', projectId, channelName);
    this.store.set(key, {
      value: JSON.stringify(state),
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }

  async getRoomState(
    namespace: TenantNamespace,
    projectId: string,
    channelName: string,
  ): Promise<RoomRedisState | null> {
    const key = buildRedisKey(namespace, 'room', projectId, channelName);
    const raw = this.getValid(key);
    return raw ? (JSON.parse(raw) as RoomRedisState) : null;
  }

  async deleteRoomState(
    namespace: TenantNamespace,
    projectId: string,
    channelName: string,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'room', projectId, channelName);
    this.store.delete(key);
  }

  async upsertParticipantState(
    namespace: TenantNamespace,
    roomId: string,
    state: ParticipantRedisState,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'participants', roomId);
    const existing = this.getValid(key);
    const map = existing ? (JSON.parse(existing) as Record<string, ParticipantRedisState>) : {};
    map[state.sessionId] = state;
    this.store.set(key, {
      value: JSON.stringify(map),
      expiresAtMs: Date.now() + 86400 * 1000,
    });
  }

  async removeParticipantState(
    namespace: TenantNamespace,
    roomId: string,
    sessionId: string,
  ): Promise<void> {
    const key = buildRedisKey(namespace, 'participants', roomId);
    const existing = this.getValid(key);
    if (!existing) return;
    const map = JSON.parse(existing) as Record<string, ParticipantRedisState>;
    delete map[sessionId];
    this.store.set(key, {
      value: JSON.stringify(map),
      expiresAtMs: Date.now() + 86400 * 1000,
    });
  }

  async listRoomParticipants(
    namespace: TenantNamespace,
    roomId: string,
  ): Promise<ParticipantRedisState[]> {
    const key = buildRedisKey(namespace, 'participants', roomId);
    const existing = this.getValid(key);
    if (!existing) return [];
    const map = JSON.parse(existing) as Record<string, ParticipantRedisState>;
    return Object.values(map);
  }

  async saveNodeHeartbeat(
    nodeId: string,
    heartbeat: NodeHeartbeatState,
    ttlSeconds = 15,
  ): Promise<void> {
    const key = buildRedisKey('astitva', 'node', 'heartbeat', nodeId);
    this.store.set(key, {
      value: JSON.stringify(heartbeat),
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }

  async getNodeHeartbeat(nodeId: string): Promise<NodeHeartbeatState | null> {
    const key = buildRedisKey('astitva', 'node', 'heartbeat', nodeId);
    const raw = this.getValid(key);
    return raw ? (JSON.parse(raw) as NodeHeartbeatState) : null;
  }
}
