import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateApiKey,
  generateAppCertificate,
  generateAppId,
  generateRtcToken,
  hashPassword,
  verifyPassword,
  verifyRtcToken,
} from '../index.js';

describe('shared-crypto', () => {
  it('hashes and verifies passwords with Argon2id', async () => {
    const hash = await hashPassword('SuperSecurePass!2026');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'SuperSecurePass!2026')).toBe(true);
    expect(await verifyPassword(hash, 'WrongPassword!2026')).toBe(false);
  });

  it('generates unique 32-hex App IDs and 64-hex App Certificates', () => {
    const ids = new Set(Array.from({ length: 50 }, () => generateAppId()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(/^[a-f0-9]{32}$/);
    }
    expect(generateAppCertificate()).toMatch(/^[a-f0-9]{64}$/);
  });

  it('encrypts and decrypts secrets with AES-256-GCM and rejects tampering', () => {
    const masterKey = 'master-encryption-key-32-bytes-minimum!!';
    const cert = generateAppCertificate();
    const encrypted = encryptSecret(cert, masterKey);
    expect(encrypted).not.toContain(cert);
    expect(decryptSecret(encrypted, masterKey)).toBe(cert);

    const tampered = encrypted.slice(0, -2) + 'xx';
    expect(() => decryptSecret(tampered, masterKey)).toThrow();
  });

  it('generates and verifies HMAC-SHA256 RTC tokens and rejects expired/tampered/wrong-app', () => {
    const appId = generateAppId();
    const cert = generateAppCertificate();
    const now = 1_700_000_000;

    const { token, claims } = generateRtcToken(
      {
        appId,
        orgId: 'org-1',
        projectId: 'proj-1',
        channelName: 'room_alpha',
        uid: 'user-42',
        role: 'publisher',
        ttlSeconds: 300,
        nowSeconds: now,
      },
      cert,
    );

    const verified = verifyRtcToken(token, cert, appId, now + 100);
    expect(verified.jti).toBe(claims.jti);
    expect(verified.uid).toBe('user-42');

    // Expired
    expect(() => verifyRtcToken(token, cert, appId, now + 301)).toThrow(/expired/i);
    // Wrong App ID
    expect(() => verifyRtcToken(token, cert, generateAppId(), now + 10)).toThrow(/mismatch/i);
    // Tampered signature
    const parts = token.split('.');
    const badToken = `${parts[0]}.${parts[1]}.tampered_sig`;
    expect(() => verifyRtcToken(badToken, cert, appId, now + 10)).toThrow(/signature/i);
  });

  it('generates environment-prefixed API keys with SHA-256 hashes', () => {
    const devKey = generateApiKey('development');
    const prodKey = generateApiKey('production');
    expect(devKey.rawKey.startsWith('ast_dev_')).toBe(true);
    expect(prodKey.rawKey.startsWith('ast_live_')).toBe(true);
    expect(devKey.keyHash).toHaveLength(64);
  });
});
