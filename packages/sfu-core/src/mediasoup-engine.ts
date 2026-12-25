import crypto from 'node:crypto';
import * as mediasoup from 'mediasoup';
import type { types as msTypes } from 'mediasoup';
import { RTCAppError, RTCErrorCode, type MediaKind, type TransportDirection } from '@yarortc/shared-types';
import type {
  SfuConsumerInfo,
  SfuEngine,
  SfuMetricsSnapshot,
  SfuProducerInfo,
  SfuRouterInfo,
  SfuTransportInfo,
  SfuWorkerHealth,
} from './interfaces.js';

export interface MediasoupEngineConfig {
  listenIp: string;
  announcedIp: string;
  rtcMinPort: number;
  rtcMaxPort: number;
  maxRoutersPerWorker?: number;
}

const DEFAULT_MEDIA_CODECS: msTypes.RtpCodecCapability[] = [
  {
    kind: 'audio',
    mimeType: 'audio/opus',
    clockRate: 48000,
    channels: 2,
    preferredPayloadType: 111,
  },
  {
    kind: 'video',
    mimeType: 'video/VP8',
    clockRate: 90000,
    preferredPayloadType: 96,
    parameters: {
      'x-google-start-bitrate': 1000,
    },
  },
  {
    kind: 'video',
    mimeType: 'video/H264',
    clockRate: 90000,
    preferredPayloadType: 102,
    parameters: {
      'packetization-mode': 1,
      'profile-level-id': '42e01f',
      'level-asymmetry-allowed': 1,
    },
  },
];

interface ManagedWorker {
  workerId: string;
  worker: msTypes.Worker;
  status: 'active' | 'draining' | 'dead';
  routers: Set<string>;
}

interface ManagedTransport {
  transport: msTypes.WebRtcTransport;
  roomId: string;
  sessionId: string;
  direction: TransportDirection;
}

interface ManagedProducer {
  producer: msTypes.Producer;
  roomId: string;
  sessionId: string;
}

interface ManagedConsumer {
  consumer: msTypes.Consumer;
  roomId: string;
  sessionId: string;
}

export class MediasoupSfuEngine implements SfuEngine {
  private readonly workers: ManagedWorker[] = [];
  private readonly routers = new Map<string, { router: msTypes.Router; workerId: string }>();
  private readonly transports = new Map<string, ManagedTransport>();
  private readonly producers = new Map<string, ManagedProducer>();
  private readonly consumers = new Map<string, ManagedConsumer>();
  private draining = false;
  private shutDown = false;
  private rrIndex = 0;

  constructor(private readonly cfg: MediasoupEngineConfig) {}

  async init(workerCount = 1): Promise<void> {
    this.shutDown = false;
    this.draining = false;
    for (let i = 0; i < workerCount; i++) {
      await this.spawnWorker();
    }
  }

  private async spawnWorker(): Promise<ManagedWorker> {
    const workerId = `worker-${crypto.randomUUID().slice(0, 8)}`;
    const worker = await mediasoup.createWorker({
      logLevel: 'warn',
      rtcMinPort: this.cfg.rtcMinPort,
      rtcMaxPort: this.cfg.rtcMaxPort,
    });

    const managed: ManagedWorker = {
      workerId,
      worker,
      status: 'active',
      routers: new Set(),
    };

    worker.on('died', () => {
      managed.status = 'dead';
      if (!this.shutDown && !this.draining) {
        // Automatic worker recovery: respawn a replacement worker
        void this.spawnWorker().catch(() => undefined);
      }
    });

    this.workers.push(managed);
    return managed;
  }

  private selectWorker(): ManagedWorker {
    if (this.draining) {
      throw new RTCAppError(
        RTCErrorCode.FORBIDDEN,
        'Media node is draining; not accepting new rooms',
        503,
      );
    }
    const maxRouters = this.cfg.maxRoutersPerWorker ?? 100;
    const active = this.workers.filter(
      (w) => w.status === 'active' && w.routers.size < maxRouters,
    );
    if (active.length === 0) {
      throw new RTCAppError(
        RTCErrorCode.INTERNAL_ERROR,
        'No healthy SFU workers with available capacity',
        503,
      );
    }
    const chosen = active[this.rrIndex % active.length]!;
    this.rrIndex++;
    return chosen;
  }

  async createRouter(roomId: string): Promise<SfuRouterInfo> {
    const existing = this.routers.get(roomId);
    if (existing) {
      return {
        routerId: existing.router.id,
        workerId: existing.workerId,
        rtpCapabilities: existing.router.rtpCapabilities as unknown as Record<string, unknown>,
      };
    }

    const managedWorker = this.selectWorker();
    const router = await managedWorker.worker.createRouter({
      mediaCodecs: DEFAULT_MEDIA_CODECS,
    });
    managedWorker.routers.add(roomId);
    this.routers.set(roomId, { router, workerId: managedWorker.workerId });

    return {
      routerId: router.id,
      workerId: managedWorker.workerId,
      rtpCapabilities: router.rtpCapabilities as unknown as Record<string, unknown>,
    };
  }

  async closeRouter(roomId: string): Promise<void> {
    const entry = this.routers.get(roomId);
    if (!entry) return;

    for (const [id, c] of this.consumers.entries()) {
      if (c.roomId === roomId) {
        c.consumer.close();
        this.consumers.delete(id);
      }
    }
    for (const [id, p] of this.producers.entries()) {
      if (p.roomId === roomId) {
        p.producer.close();
        this.producers.delete(id);
      }
    }
    for (const [id, t] of this.transports.entries()) {
      if (t.roomId === roomId) {
        t.transport.close();
        this.transports.delete(id);
      }
    }

    entry.router.close();
    this.routers.delete(roomId);
    const worker = this.workers.find((w) => w.workerId === entry.workerId);
    worker?.routers.delete(roomId);
  }

  async createWebRtcTransport(
    roomId: string,
    sessionId: string,
    direction: TransportDirection,
  ): Promise<SfuTransportInfo> {
    const entry = this.routers.get(roomId);
    if (!entry) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Room router not found', 404);
    }

    const transport = await entry.router.createWebRtcTransport({
      listenInfos: [
        {
          protocol: 'udp',
          ip: this.cfg.listenIp,
          announcedAddress: this.cfg.announcedIp,
        },
        {
          protocol: 'tcp',
          ip: this.cfg.listenIp,
          announcedAddress: this.cfg.announcedIp,
        },
      ],
      enableUdp: true,
      enableTcp: true,
      preferUdp: true,
    });

    this.transports.set(transport.id, {
      transport,
      roomId,
      sessionId,
      direction,
    });

    return {
      transportId: transport.id,
      direction,
      iceParameters: transport.iceParameters as unknown as Record<string, unknown>,
      iceCandidates: transport.iceCandidates as unknown[],
      dtlsParameters: transport.dtlsParameters as unknown as Record<string, unknown>,
    };
  }

  async connectWebRtcTransport(
    transportId: string,
    dtlsParameters: Record<string, unknown>,
  ): Promise<void> {
    const managed = this.transports.get(transportId);
    if (!managed) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Transport not found', 404);
    }
    await managed.transport.connect({
      dtlsParameters: dtlsParameters as unknown as msTypes.DtlsParameters,
    });
  }

  async createProducer(
    transportId: string,
    kind: MediaKind,
    rtpParameters: Record<string, unknown>,
  ): Promise<SfuProducerInfo> {
    const managed = this.transports.get(transportId);
    if (!managed) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Transport not found', 404);
    }
    if (managed.direction !== 'send') {
      throw new RTCAppError(
        RTCErrorCode.FORBIDDEN,
        'Cannot produce on a recv transport',
        403,
      );
    }

    const producer = await managed.transport.produce({
      kind,
      rtpParameters: rtpParameters as unknown as msTypes.RtpParameters,
    });

    this.producers.set(producer.id, {
      producer,
      roomId: managed.roomId,
      sessionId: managed.sessionId,
    });

    producer.on('transportclose', () => {
      this.producers.delete(producer.id);
    });

    return {
      producerId: producer.id,
      kind: producer.kind,
    };
  }

  async pauseProducer(producerId: string): Promise<void> {
    const managed = this.producers.get(producerId);
    if (!managed) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Producer not found', 404);
    }
    await managed.producer.pause();
  }

  async resumeProducer(producerId: string): Promise<void> {
    const managed = this.producers.get(producerId);
    if (!managed) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Producer not found', 404);
    }
    await managed.producer.resume();
  }

  async closeProducer(producerId: string): Promise<void> {
    const managed = this.producers.get(producerId);
    if (!managed) return;
    managed.producer.close();
    this.producers.delete(producerId);
  }

  async createConsumer(
    roomId: string,
    transportId: string,
    producerId: string,
    rtpCapabilities: Record<string, unknown>,
  ): Promise<SfuConsumerInfo> {
    const routerEntry = this.routers.get(roomId);
    if (!routerEntry) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Room router not found', 404);
    }
    const managedTransport = this.transports.get(transportId);
    if (!managedTransport) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Transport not found', 404);
    }
    if (managedTransport.direction !== 'recv') {
      throw new RTCAppError(
        RTCErrorCode.FORBIDDEN,
        'Cannot consume on a send transport',
        403,
      );
    }

    const msCaps = rtpCapabilities as unknown as msTypes.RtpCapabilities;
    if (!routerEntry.router.canConsume({ producerId, rtpCapabilities: msCaps })) {
      throw new RTCAppError(
        RTCErrorCode.VALIDATION_ERROR,
        'Client RTP capabilities cannot consume this producer',
        400,
      );
    }

    const consumer = await managedTransport.transport.consume({
      producerId,
      rtpCapabilities: msCaps,
      paused: false,
    });

    this.consumers.set(consumer.id, {
      consumer,
      roomId,
      sessionId: managedTransport.sessionId,
    });

    consumer.on('transportclose', () => {
      this.consumers.delete(consumer.id);
    });
    consumer.on('producerclose', () => {
      this.consumers.delete(consumer.id);
    });

    return {
      consumerId: consumer.id,
      producerId: consumer.producerId,
      kind: consumer.kind,
      rtpParameters: consumer.rtpParameters as unknown as Record<string, unknown>,
      paused: consumer.paused,
    };
  }

  async resumeConsumer(consumerId: string): Promise<void> {
    const managed = this.consumers.get(consumerId);
    if (!managed) {
      throw new RTCAppError(RTCErrorCode.NOT_FOUND, 'Consumer not found', 404);
    }
    await managed.consumer.resume();
  }

  async closeSessionResources(sessionId: string): Promise<string[]> {
    const closedProducerIds: string[] = [];

    for (const [id, c] of this.consumers.entries()) {
      if (c.sessionId === sessionId) {
        c.consumer.close();
        this.consumers.delete(id);
      }
    }
    for (const [id, p] of this.producers.entries()) {
      if (p.sessionId === sessionId) {
        p.producer.close();
        this.producers.delete(id);
        closedProducerIds.push(id);
      }
    }
    for (const [id, t] of this.transports.entries()) {
      if (t.sessionId === sessionId) {
        t.transport.close();
        this.transports.delete(id);
      }
    }

    return closedProducerIds;
  }

  async getMetrics(): Promise<SfuMetricsSnapshot> {
    const workerHealths: SfuWorkerHealth[] = [];
    for (const w of this.workers) {
      let memoryRssMb = 0;
      let cpuPercent = 0;
      if (w.status !== 'dead') {
        try {
          const usage = await w.worker.getResourceUsage();
          memoryRssMb = Math.round((usage.ru_maxrss ?? 0) / 1024);
          cpuPercent = Number((((usage.ru_utime ?? 0) + (usage.ru_stime ?? 0)) / 1000).toFixed(2));
        } catch {
          // Worker may have closed
        }
      }
      workerHealths.push({
        workerId: w.workerId,
        pid: w.worker.pid,
        status: w.status,
        routerCount: w.routers.size,
        memoryRssMb,
        cpuPercent,
      });
    }

    return {
      draining: this.draining,
      workers: workerHealths,
      activeRouters: this.routers.size,
      activeTransports: this.transports.size,
      activeProducers: this.producers.size,
      activeConsumers: this.consumers.size,
    };
  }

  async drain(): Promise<void> {
    this.draining = true;
    for (const w of this.workers) {
      if (w.status === 'active') {
        w.status = 'draining';
      }
    }
  }

  async shutdown(): Promise<void> {
    this.shutDown = true;
    for (const roomId of [...this.routers.keys()]) {
      await this.closeRouter(roomId);
    }
    for (const w of this.workers) {
      if (!w.worker.closed) {
        w.worker.close();
      }
      w.status = 'dead';
    }
    this.workers.length = 0;
  }
}
