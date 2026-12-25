import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MediasoupSfuEngine } from '../index.js';

describe('sfu-core (mediasoup)', () => {
  const sfu = new MediasoupSfuEngine({
    listenIp: '127.0.0.1',
    announcedIp: '127.0.0.1',
    rtcMinPort: 40200,
    rtcMaxPort: 40250,
  });

  beforeAll(async () => {
    await sfu.init(1);
  });

  afterAll(async () => {
    await sfu.shutdown();
  });

  it('creates router, send/recv WebRTC transports, tracks metrics, and cleans up session', async () => {
    const router = await sfu.createRouter('room-test-1');
    expect(router.routerId).toBeTruthy();
    expect(router.rtpCapabilities).toBeTruthy();

    const sendTransport = await sfu.createWebRtcTransport('room-test-1', 'sess-1', 'send');
    expect(sendTransport.iceParameters).toBeTruthy();
    expect(sendTransport.iceCandidates.length).toBeGreaterThan(0);
    expect(sendTransport.dtlsParameters).toBeTruthy();

    const recvTransport = await sfu.createWebRtcTransport('room-test-1', 'sess-2', 'recv');
    expect(recvTransport.transportId).not.toBe(sendTransport.transportId);

    const metrics = await sfu.getMetrics();
    expect(metrics.workers.length).toBe(1);
    expect(metrics.workers[0]!.status).toBe('active');
    expect(metrics.activeRouters).toBe(1);
    expect(metrics.activeTransports).toBe(2);

    await sfu.closeSessionResources('sess-1');
    await sfu.closeSessionResources('sess-2');
    await sfu.closeRouter('room-test-1');

    const after = await sfu.getMetrics();
    expect(after.activeRouters).toBe(0);
    expect(after.activeTransports).toBe(0);
  });

  it('supports graceful drain', async () => {
    await sfu.drain();
    const metrics = await sfu.getMetrics();
    expect(metrics.draining).toBe(true);
    await expect(sfu.createRouter('room-blocked')).rejects.toThrow(/draining/i);
  });
});
