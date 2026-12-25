import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { loadConfig } from '@yarortc/rtc-config';
import { InMemoryDataStore } from '@yarortc/db-models';
import { MemoryRedisStateStore } from '@yarortc/redis-state';
import { MediasoupSfuEngine } from '@yarortc/sfu-core';
import {
  encryptSecret,
  generateAppCertificate,
  generateAppId,
  generateRtcToken,
} from '@yarortc/shared-crypto';
import type { SignalingEnvelope } from '@yarortc/shared-types';
import { startSignalingServer, type SignalingServerHandle } from '../signaling-server.js';

function nextMessage(ws: WebSocket, matchType?: string): Promise<SignalingEnvelope> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${matchType ?? 'message'}`)), 5000);
    const handler = (raw: Buffer) => {
      const msg = JSON.parse(raw.toString('utf8')) as SignalingEnvelope;
      if (!matchType || msg.type === matchType) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(msg);
      }
    };
    ws.on('message', handler);
  });
}

function sendReq(
  ws: WebSocket,
  type: SignalingEnvelope['type'],
  payload: Record<string, unknown>,
  sessionId = '',
  requestId: string = crypto.randomUUID(),
): string {
  ws.send(
    JSON.stringify({
      protocolVersion: 1,
      type,
      requestId,
      sessionId,
      timestamp: Date.now(),
      payload,
    }),
  );
  return requestId;
}

describe('rtc-signaling Phase 2 tests', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long',
    CREDENTIALS_ENCRYPTION_KEY: 'test-aes-key-at-least-32-characters-long',
    TURN_SHARED_SECRET: 'test-turn-secret-12345',
  });
  const dataStore = new InMemoryDataStore();
  const redis = new MemoryRedisStateStore();
  const sfu = new MediasoupSfuEngine({
    listenIp: '127.0.0.1',
    announcedIp: '127.0.0.1',
    rtcMinPort: 40301,
    rtcMaxPort: 40350,
  });

  let server: SignalingServerHandle;
  let appId: string;
  let cert: string;

  beforeAll(async () => {
    await sfu.init(1);
    const now = new Date();
    appId = generateAppId();
    cert = generateAppCertificate();

    await dataStore.createOrganization({
      _id: 'org-yaro',
      name: 'Yaro',
      slug: 'yaro',
      namespace: 'yaro',
      status: 'active',
      planId: 'pro',
      settings: { maxProjects: 10, allowProductionProjects: true },
      createdAt: now,
      updatedAt: now,
    });

    await dataStore.createProject({
      _id: 'proj-yaro',
      orgId: 'org-yaro',
      name: 'Yaro Voice',
      environment: 'development',
      appId,
      status: 'active',
      allowedIps: [],
      limits: { maxConcurrentUsers: 50, maxChannels: 20 },
      createdAt: now,
      updatedAt: now,
    });

    await dataStore.createProjectCredential({
      _id: 'cred-1',
      orgId: 'org-yaro',
      projectId: 'proj-yaro',
      appId,
      certificateHash: 'h',
      certificateEncrypted: encryptSecret(cert, config.CREDENTIALS_ENCRYPTION_KEY),
      version: 1,
      status: 'active',
      createdBy: 'owner',
      createdAt: now,
    });

    server = await startSignalingServer(
      { nodeId: 'node-test-1', config, dataStore, redis, sfu },
      0, // ephemeral port
    );
  });

  afterAll(async () => {
    await server.close();
    await sfu.shutdown();
  });

  it('rejects invalid token and unauthorized audience publishing', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    await new Promise<void>((r) => ws.once('open', () => r()));

    sendReq(ws, 'rtc:join', {
      appId,
      channelName: 'voice-1',
      uid: 'bad-user',
      token: 'rtc_v1.invalid.sig',
    });
    const err = await nextMessage(ws, 'rtc:error');
    expect((err.payload as { code: string }).code).toBe('RTC_INVALID_TOKEN');

    // Join as audience (subscriber-only)
    const { token: audToken } = generateRtcToken(
      {
        appId,
        orgId: 'org-yaro',
        projectId: 'proj-yaro',
        channelName: 'voice-1',
        uid: 'aud-1',
        role: 'audience',
        ttlSeconds: 300,
      },
      cert,
    );
    sendReq(ws, 'rtc:join', {
      appId,
      channelName: 'voice-1',
      uid: 'aud-1',
      token: audToken,
    });
    const joined = await nextMessage(ws, 'rtc:joined');
    const sessionId = joined.sessionId;
    expect(sessionId).toBeTruthy();

    // Attempt to create producer as audience -> forbidden
    sendReq(
      ws,
      'rtc:producer:create',
      { transportId: 't-1', kind: 'audio', rtpParameters: {} },
      sessionId,
    );
    const pubErr = await nextMessage(ws, 'rtc:error');
    expect((pubErr.payload as { code: string }).code).toBe('RTC_FORBIDDEN');

    ws.close();
  });

  it('handles two-peer join, transport creation, idempotency, quality report, and leave cleanup', async () => {
    const ws1 = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const ws2 = new WebSocket(`ws://127.0.0.1:${server.port}`);
    await Promise.all([
      new Promise<void>((r) => ws1.once('open', () => r())),
      new Promise<void>((r) => ws2.once('open', () => r())),
    ]);

    const t1 = generateRtcToken(
      {
        appId,
        orgId: 'org-yaro',
        projectId: 'proj-yaro',
        channelName: 'party-room',
        uid: 'peer-1',
        role: 'publisher',
        ttlSeconds: 300,
      },
      cert,
    ).token;

    const t2 = generateRtcToken(
      {
        appId,
        orgId: 'org-yaro',
        projectId: 'proj-yaro',
        channelName: 'party-room',
        uid: 'peer-2',
        role: 'publisher',
        ttlSeconds: 300,
      },
      cert,
    ).token;

    sendReq(ws1, 'rtc:join', { appId, channelName: 'party-room', uid: 'peer-1', token: t1 });
    const j1 = await nextMessage(ws1, 'rtc:joined');
    expect((j1.payload as { iceServers: unknown[] }).iceServers.length).toBe(2);

    const peer2JoinedPromise = nextMessage(ws1, 'rtc:participant:joined');
    sendReq(ws2, 'rtc:join', { appId, channelName: 'party-room', uid: 'peer-2', token: t2 });
    const j2 = await nextMessage(ws2, 'rtc:joined');
    const peer2Notif = await peer2JoinedPromise;
    expect((peer2Notif.payload as { uid: string }).uid).toBe('peer-2');

    // Create transport + verify idempotency with same requestId
    const reqId = sendReq(
      ws1,
      'rtc:transport:create',
      { direction: 'send' },
      j1.sessionId,
    );
    const tr1 = await nextMessage(ws1, 'rtc:transport:created');
    sendReq(ws1, 'rtc:transport:create', { direction: 'send' }, j1.sessionId, reqId);
    const tr1Dup = await nextMessage(ws1, 'rtc:transport:created');
    expect((tr1Dup.payload as { transportId: string }).transportId).toBe(
      (tr1.payload as { transportId: string }).transportId,
    );

    // Quality report
    sendReq(
      ws1,
      'rtc:quality:report',
      { rttMs: 24, packetLossPercent: 0.1, jitterMs: 3, bitrateKbps: 64, iceState: 'connected' },
      j1.sessionId,
    );

    // Leave cleanup
    const leftNotifPromise = nextMessage(ws1, 'rtc:participant:left');
    sendReq(ws2, 'rtc:leave', {}, j2.sessionId);
    await nextMessage(ws2, 'rtc:left');
    const leftNotif = await leftNotifPromise;
    expect((leftNotif.payload as { uid: string }).uid).toBe('peer-2');

    ws1.close();
    ws2.close();
  });
});
