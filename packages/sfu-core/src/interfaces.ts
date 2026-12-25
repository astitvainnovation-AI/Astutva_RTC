import type { MediaKind, TransportDirection } from '@yarortc/shared-types';

export interface SfuRouterInfo {
  routerId: string;
  workerId: string;
  rtpCapabilities: Record<string, unknown>;
}

export interface SfuTransportInfo {
  transportId: string;
  direction: TransportDirection;
  iceParameters: Record<string, unknown>;
  iceCandidates: unknown[];
  dtlsParameters: Record<string, unknown>;
}

export interface SfuProducerInfo {
  producerId: string;
  kind: MediaKind;
}

export interface SfuConsumerInfo {
  consumerId: string;
  producerId: string;
  kind: MediaKind;
  rtpParameters: Record<string, unknown>;
  paused: boolean;
}

export interface SfuWorkerHealth {
  workerId: string;
  pid: number;
  status: 'active' | 'draining' | 'dead';
  routerCount: number;
  memoryRssMb: number;
  cpuPercent: number;
}

export interface SfuMetricsSnapshot {
  draining: boolean;
  workers: SfuWorkerHealth[];
  activeRouters: number;
  activeTransports: number;
  activeProducers: number;
  activeConsumers: number;
}

export interface SfuEngine {
  init(workerCount?: number): Promise<void>;
  createRouter(roomId: string): Promise<SfuRouterInfo>;
  closeRouter(roomId: string): Promise<void>;
  createWebRtcTransport(
    roomId: string,
    sessionId: string,
    direction: TransportDirection,
  ): Promise<SfuTransportInfo>;
  connectWebRtcTransport(
    transportId: string,
    dtlsParameters: Record<string, unknown>,
  ): Promise<void>;
  createProducer(
    transportId: string,
    kind: MediaKind,
    rtpParameters: Record<string, unknown>,
  ): Promise<SfuProducerInfo>;
  pauseProducer(producerId: string): Promise<void>;
  resumeProducer(producerId: string): Promise<void>;
  closeProducer(producerId: string): Promise<void>;
  createConsumer(
    roomId: string,
    transportId: string,
    producerId: string,
    rtpCapabilities: Record<string, unknown>,
  ): Promise<SfuConsumerInfo>;
  resumeConsumer(consumerId: string): Promise<void>;
  closeSessionResources(sessionId: string): Promise<string[]>;
  getMetrics(): Promise<SfuMetricsSnapshot>;
  drain(): Promise<void>;
  shutdown(): Promise<void>;
}
