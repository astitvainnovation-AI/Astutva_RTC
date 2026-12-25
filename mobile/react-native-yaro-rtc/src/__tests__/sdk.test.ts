import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { startSignalingServer, type SignalingServerHandle } from '@yarortc/rtc-signaling';
import { YaroRtcClient, createClient, initialize } from '../index.js';
import type { AudioRoute, NativeAudioBridge } from '../types.js';

function createMockNativeAudio(permissionGranted = true): NativeAudioBridge {
  let route: AudioRoute = 'speaker';
  return {
    ensureMicrophonePermission: vi.fn(async () => permissionGranted),
    startAudioSession: vi.fn(async (r: AudioRoute) => {
      route = r;
    }),
    stopAudioSession: vi.fn(async () => undefined),
    setAudioRoute: vi.fn(async (r: AudioRoute) => {
      route = r;
      return route;
    }),
    getAvailableAudioRoutes: vi.fn(async (): Promise<AudioRoute[]> => ['earpiece', 'speaker', 'bluetooth']),
  };
}

describe('react-native-yaro-rtc SDK', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long',
    CREDENTIALS_ENCRYPTION_KEY: 'test-aes-key-at-least-32-characters-long',
  });
  const dataStore = new InMemoryDataStore();
  const redis = new MemoryRedisStateStore();
  const sfu = new MediasoupSfuEngine({
    listenIp: '127.0.0.1',
    announcedIp: '127.0.0.1',
    rtcMinPort: 40351,
    rtcMaxPort: 40400,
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
      _id: 'org-rn',
      name: 'Yaro RN',
      slug: 'yaro-rn',
      namespace: 'yaro',
      status: 'active',
      planId: 'pro',
      settings: { maxProjects: 10, allowProductionProjects: true },
      createdAt: now,
      updatedAt: now,
    });
    await dataStore.createProject({
      _id: 'proj-rn',
      orgId: 'org-rn',
      name: 'Yaro Android',
      environment: 'development',
      appId,
      status: 'active',
      allowedIps: [],
      limits: { maxConcurrentUsers: 50, maxChannels: 20 },
      createdAt: now,
      updatedAt: now,
    });
    await dataStore.createProjectCredential({
      _id: 'cred-rn',
      orgId: 'org-rn',
      projectId: 'proj-rn',
      appId,
      certificateHash: 'h',
      certificateEncrypted: encryptSecret(cert, config.CREDENTIALS_ENCRYPTION_KEY),
      version: 1,
      status: 'active',
      createdBy: 'rn',
      createdAt: now,
    });

    server = await startSignalingServer(
      { nodeId: 'rn-test-node', config, dataStore, redis, sfu },
      0,
    );
  });

  afterAll(async () => {
    await server.close();
    await sfu.shutdown();
  });

  it('requires initialize() before createClient() when no overrides are given', () => {
    expect(() => createClient()).toThrow(/initialize/i);
    initialize({ appId, signalingUrl: `ws://127.0.0.1:${server.port}` });
    const client = createClient();
    expect(client).toBeInstanceOf(YaroRtcClient);
  });

  it('joins room, switches audio routes, reconnects without duplicates, and cleans up', async () => {
    const nativeAudio = createMockNativeAudio(true);
    const client = new YaroRtcClient(
      {
        appId,
        signalingUrl: `ws://127.0.0.1:${server.port}`,
        autoReconnect: false,
      },
      {
        nativeAudio,
        wsFactory: (url) => new WebSocket(url) as unknown as globalThis.WebSocket,
      },
    );

    const token = generateRtcToken(
      {
        appId,
        orgId: 'org-rn',
        projectId: 'proj-rn',
        channelName: 'android-room',
        uid: 'android-1',
        role: 'publisher',
        ttlSeconds: 300,
      },
      cert,
    ).token;

    const { sessionId } = await client.joinRoom({
      channelName: 'android-room',
      uid: 'android-1',
      token,
      role: 'publisher',
    });
    expect(sessionId).toBeTruthy();
    expect(nativeAudio.startAudioSession).toHaveBeenCalledWith('speaker');

    const newRoute = await client.setAudioRoute('bluetooth');
    expect(newRoute).toBe('bluetooth');

    // Reconnect reuses sessionId without duplicating participants
    const reconnected = await client.reconnect();
    expect(reconnected.sessionId).toBe(sessionId);

    const metricsRes = await fetch(`http://127.0.0.1:${server.port}/metrics`);
    const metrics = await metricsRes.json();
    expect(metrics.activeParticipants).toBe(1);

    await client.destroy();
    expect(nativeAudio.stopAudioSession).toHaveBeenCalled();
  });

  it('blocks publishing when microphone permission is denied and allows audience without mic', async () => {
    const deniedAudio = createMockNativeAudio(false);
    const pubClient = new YaroRtcClient(
      { appId, signalingUrl: `ws://127.0.0.1:${server.port}` },
      {
        nativeAudio: deniedAudio,
        wsFactory: (url) => new WebSocket(url) as unknown as globalThis.WebSocket,
      },
    );

    const token = generateRtcToken(
      {
        appId,
        orgId: 'org-rn',
        projectId: 'proj-rn',
        channelName: 'android-room',
        uid: 'android-2',
        role: 'publisher',
        ttlSeconds: 300,
      },
      cert,
    ).token;

    await expect(
      pubClient.joinRoom({ channelName: 'android-room', uid: 'android-2', token, role: 'publisher' }),
    ).rejects.toThrow(/Microphone permission denied/i);

    // Audience does not require microphone permission
    const audToken = generateRtcToken(
      {
        appId,
        orgId: 'org-rn',
        projectId: 'proj-rn',
        channelName: 'android-room',
        uid: 'android-aud',
        role: 'audience',
        ttlSeconds: 300,
      },
      cert,
    ).token;
    const joined = await pubClient.joinRoom({
      channelName: 'android-room',
      uid: 'android-aud',
      token: audToken,
      role: 'audience',
    });
    expect(joined.sessionId).toBeTruthy();
    await pubClient.destroy();
  });
});
