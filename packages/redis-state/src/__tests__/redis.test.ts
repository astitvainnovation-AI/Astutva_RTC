import { describe, expect, it } from 'vitest';
import { MemoryRedisStateStore, buildRedisKey } from '../index.js';

describe('redis-state', () => {
  it('builds strictly isolated astitva:rtc:* and yaro:rtc:* keys', () => {
    expect(buildRedisKey('astitva', 'room', 'proj1', 'ch1')).toBe(
      'astitva:rtc:room:proj1:ch1',
    );
    expect(buildRedisKey('yaro', 'room', 'proj1', 'ch1')).toBe(
      'yaro:rtc:room:proj1:ch1',
    );
  });

  it('enforces rate limits and tracks RTC token revocation', async () => {
    const redis = new MemoryRedisStateStore();
    expect(await redis.ping()).toBe(true);

    const r1 = await redis.checkRateLimit('yaro', 'http', '1.2.3.4', 2, 60_000);
    const r2 = await redis.checkRateLimit('yaro', 'http', '1.2.3.4', 2, 60_000);
    const r3 = await redis.checkRateLimit('yaro', 'http', '1.2.3.4', 2, 60_000);
    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);

    expect(await redis.isRtcTokenRevoked('astitva', 'jti-123')).toBe(false);
    await redis.revokeRtcTokenJti('astitva', 'jti-123', 60);
    expect(await redis.isRtcTokenRevoked('astitva', 'jti-123')).toBe(true);
    expect(await redis.isRtcTokenRevoked('yaro', 'jti-123')).toBe(false);
  });
});
