import argon2 from 'argon2';
import crypto from 'node:crypto';
import {
  RTCAppError,
  RTCErrorCode,
  type RtcParticipantRole,
  type RtcTokenClaims,
} from '@yarortc/shared-types';

const ARGON2_OPTIONS: argon2.Options & { raw?: false } = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MiB
  timeCost: 3,
  parallelism: 1,
};

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function generateAppId(): string {
  return crypto.randomBytes(16).toString('hex'); // 32 hex chars
}

export function generateAppCertificate(): string {
  return crypto.randomBytes(32).toString('hex'); // 64 hex chars
}

export function generateApiKey(environment: 'development' | 'production'): {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
} {
  const envPrefix = environment === 'production' ? 'ast_live_' : 'ast_dev_';
  const secretPart = crypto.randomBytes(24).toString('base64url');
  const rawKey = `${envPrefix}${secretPart}`;
  const keyPrefix = rawKey.slice(0, 16);
  const keyHash = sha256Hex(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function deriveAesKey(masterKey: string): Buffer {
  return crypto.createHash('sha256').update(masterKey, 'utf8').digest();
}

/**
 * Encrypts a secret (e.g., App Certificate) at rest using AES-256-GCM.
 */
export function encryptSecret(plaintext: string, masterKey: string): string {
  const key = deriveAesKey(masterKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSecret(ciphertext: string, masterKey: string): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new RTCAppError(
      RTCErrorCode.INTERNAL_ERROR,
      'Corrupted encrypted secret format',
      500,
    );
  }
  const [ivB64, tagB64, dataB64] = parts as [string, string, string];
  const key = deriveAesKey(masterKey);
  const iv = Buffer.from(ivB64, 'base64url');
  const authTag = Buffer.from(tagB64, 'base64url');
  const encrypted = Buffer.from(dataB64, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export interface CreateRtcTokenInput {
  appId: string;
  orgId: string;
  projectId: string;
  channelName: string;
  uid: string;
  role: RtcParticipantRole;
  ttlSeconds: number;
  nowSeconds?: number;
}

/**
 * Generates a short-lived HMAC-SHA256 signed RTC token.
 * Format: rtc_v1.<base64url(claimsJson)>.<base64url(hmacSha256)>
 */
export function generateRtcToken(
  input: CreateRtcTokenInput,
  appCertificate: string,
): { token: string; claims: RtcTokenClaims } {
  const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const claims: RtcTokenClaims = {
    version: 1,
    jti: crypto.randomUUID(),
    nonce: crypto.randomBytes(12).toString('hex'),
    appId: input.appId,
    orgId: input.orgId,
    projectId: input.projectId,
    channelName: input.channelName,
    uid: input.uid,
    role: input.role,
    issuedAt: nowSec,
    expiresAt: nowSec + input.ttlSeconds,
  };

  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signingInput = `rtc_v1.${payloadB64}`;
  const signature = crypto
    .createHmac('sha256', appCertificate)
    .update(signingInput, 'utf8')
    .digest('base64url');

  return {
    token: `${signingInput}.${signature}`,
    claims,
  };
}

export function verifyRtcToken(
  token: string,
  appCertificate: string,
  expectedAppId: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): RtcTokenClaims {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'rtc_v1') {
    throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Malformed RTC token', 401);
  }

  const [, payloadB64, signatureB64] = parts as [string, string, string];
  const signingInput = `rtc_v1.${payloadB64}`;
  const expectedSig = crypto
    .createHmac('sha256', appCertificate)
    .update(signingInput, 'utf8')
    .digest();

  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(signatureB64, 'base64url');
  } catch {
    throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Invalid token signature encoding', 401);
  }

  if (
    providedSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(providedSig, expectedSig)
  ) {
    throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Invalid RTC token signature', 401);
  }

  let claims: RtcTokenClaims;
  try {
    claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as RtcTokenClaims;
  } catch {
    throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'Corrupted RTC token payload', 401);
  }

  if (claims.appId !== expectedAppId) {
    throw new RTCAppError(RTCErrorCode.INVALID_TOKEN, 'RTC token App ID mismatch', 401);
  }

  if (claims.expiresAt <= nowSeconds) {
    throw new RTCAppError(RTCErrorCode.TOKEN_EXPIRED, 'RTC token has expired', 401);
  }

  return claims;
}

export function signWebhookPayload(payload: string, secret: string, timestampSec: number): string {
  const signedContent = `${timestampSec}.${payload}`;
  return crypto.createHmac('sha256', secret).update(signedContent, 'utf8').digest('hex');
}

export interface EphemeralTurnCredentials {
  username: string;
  credential: string;
  ttlSeconds: number;
  urls: string[];
}

/**
 * Generates short-lived coturn REST/use-auth-secret credentials (HMAC-SHA1).
 */
export function generateTurnCredentials(
  uid: string,
  sharedSecret: string,
  ttlSeconds: number,
  urls: string[],
  nowSeconds = Math.floor(Date.now() / 1000),
): EphemeralTurnCredentials {
  const expiry = nowSeconds + ttlSeconds;
  const username = `${expiry}:${uid}`;
  const credential = crypto
    .createHmac('sha1', sharedSecret)
    .update(username, 'utf8')
    .digest('base64');
  return { username, credential, ttlSeconds, urls };
}
