import { describe, expect, it } from 'vitest';
import { loadConfig } from '../index.js';

const BASE_ENV = {
  JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long',
  CREDENTIALS_ENCRYPTION_KEY: 'test-aes-key-at-least-32-characters-long',
};

describe('rtc-config', () => {
  it('loads valid development defaults on port 3201', () => {
    const cfg = loadConfig(BASE_ENV);
    expect(cfg.RTC_API_PORT).toBe(3201);
    expect(cfg.MONGODB_DB_NAME).toBe('astitva_rtc_dev');
    expect(cfg.REDIS_NAMESPACE_ASTITVA).toBe('astitva:rtc');
    expect(cfg.REDIS_NAMESPACE_YARO).toBe('yaro:rtc');
  });

  it.each([3100, 3101, 3102, 3105])(
    'rejects reserved Yaro production port %i',
    (port) => {
      expect(() =>
        loadConfig({ ...BASE_ENV, RTC_API_PORT: String(port) }),
      ).toThrow(/reserved/i);
    },
  );

  it('rejects weak JWT_SECRET or encryption key', () => {
    expect(() =>
      loadConfig({ ...BASE_ENV, JWT_SECRET: 'short' }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...BASE_ENV, CREDENTIALS_ENCRYPTION_KEY: 'short' }),
    ).toThrow();
  });

  it('enforces isolated Redis namespaces', () => {
    expect(() =>
      loadConfig({ ...BASE_ENV, REDIS_NAMESPACE_YARO: 'prod:yaro' }),
    ).toThrow(/isolated/i);
  });
});
