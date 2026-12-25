import { z } from 'zod';
import type { RtcParticipantRole, TenantNamespace } from './domain.js';

export type NodeStatus = 'active' | 'draining' | 'disabled' | 'offline';
export type WorkerStatus = 'active' | 'draining' | 'dead';
export type RoomStatus = 'active' | 'closed';
export type MediaKind = 'audio' | 'video';
export type TransportDirection = 'send' | 'recv';

export interface RtcNodeRecord {
  _id: string;
  nodeId: string;
  region: string;
  hostname: string;
  publicIp: string;
  controlPort: number;
  status: NodeStatus;
  cpuPercent: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  networkRxKbps: number;
  networkTxKbps: number;
  activeWorkers: number;
  activeRooms: number;
  maxRooms: number;
  lastHeartbeatAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface RtcWorkerRecord {
  _id: string;
  workerId: string;
  nodeId: string;
  pid: number;
  status: WorkerStatus;
  routerCount: number;
  cpuPercent: number;
  memoryRssMb: number;
  updatedAt: Date;
}

export interface RtcRoomRecord {
  _id: string;
  roomId: string;
  orgId: string;
  projectId: string;
  appId: string;
  namespace: TenantNamespace;
  channelName: string;
  nodeId: string;
  routerId: string;
  status: RoomStatus;
  maxParticipants: number;
  createdAt: Date;
  closedAt?: Date;
}

export interface RtcSessionRecord {
  _id: string;
  sessionId: string;
  roomId: string;
  orgId: string;
  projectId: string;
  uid: string;
  role: RtcParticipantRole;
  tokenJti: string;
  connectedAt: Date;
  disconnectedAt?: Date;
  expiresAt: Date;
}

export interface RtcParticipantRecord {
  _id: string;
  participantId: string;
  sessionId: string;
  roomId: string;
  orgId: string;
  projectId: string;
  uid: string;
  role: RtcParticipantRole;
  status: 'connected' | 'disconnected';
  joinedAt: Date;
  leftAt?: Date;
}

export interface RtcProducerRecord {
  _id: string;
  producerId: string;
  roomId: string;
  sessionId: string;
  uid: string;
  kind: MediaKind;
  transportId: string;
  paused: boolean;
  createdAt: Date;
  closedAt?: Date;
}

export interface RtcConsumerRecord {
  _id: string;
  consumerId: string;
  roomId: string;
  sessionId: string;
  producerId: string;
  uid: string;
  kind: MediaKind;
  transportId: string;
  paused: boolean;
  createdAt: Date;
  closedAt?: Date;
}

export interface RtcQualityStatRecord {
  _id: string;
  roomId: string;
  sessionId: string;
  uid: string;
  rttMs?: number;
  packetLossPercent?: number;
  jitterMs?: number;
  bitrateKbps?: number;
  iceState?: string;
  transportState?: string;
  recordedAt: Date;
}

// Signaling Protocol v1
export const SIGNALING_PROTOCOL_VERSION = 1 as const;

export type SignalingEventType =
  | 'rtc:join'
  | 'rtc:joined'
  | 'rtc:leave'
  | 'rtc:left'
  | 'rtc:transport:create'
  | 'rtc:transport:created'
  | 'rtc:transport:connect'
  | 'rtc:transport:connected'
  | 'rtc:producer:create'
  | 'rtc:producer:created'
  | 'rtc:consumer:create'
  | 'rtc:consumer:created'
  | 'rtc:producer:close'
  | 'rtc:producer:pause'
  | 'rtc:producer:resume'
  | 'rtc:producer:state'
  | 'rtc:participant:joined'
  | 'rtc:participant:left'
  | 'rtc:quality:report'
  | 'rtc:error';

export interface SignalingEnvelope<T = unknown> {
  protocolVersion: 1;
  type: SignalingEventType;
  requestId: string;
  sessionId: string;
  timestamp: number;
  payload: T;
}

export const SignalingEnvelopeSchema = z.object({
  protocolVersion: z.literal(1),
  type: z.enum([
    'rtc:join',
    'rtc:joined',
    'rtc:leave',
    'rtc:left',
    'rtc:transport:create',
    'rtc:transport:created',
    'rtc:transport:connect',
    'rtc:transport:connected',
    'rtc:producer:create',
    'rtc:producer:created',
    'rtc:consumer:create',
    'rtc:consumer:created',
    'rtc:producer:close',
    'rtc:producer:pause',
    'rtc:producer:resume',
    'rtc:producer:state',
    'rtc:participant:joined',
    'rtc:participant:left',
    'rtc:quality:report',
    'rtc:error',
  ]),
  requestId: z.string().min(1).max(128),
  sessionId: z.string().max(128).default(''),
  timestamp: z.number().int().positive(),
  payload: z.record(z.unknown()).default({}),
});

export const RtcJoinPayloadSchema = z.object({
  appId: z.string().regex(/^[a-f0-9]{32}$/),
  channelName: z.string().min(1).max(64),
  uid: z.string().min(1).max(64),
  token: z.string().min(10),
  reconnectSessionId: z.string().optional(),
});

export const RtcTransportCreatePayloadSchema = z.object({
  direction: z.enum(['send', 'recv']),
});

export const RtcTransportConnectPayloadSchema = z.object({
  transportId: z.string().min(1),
  dtlsParameters: z.record(z.unknown()),
});

export const RtcProducerCreatePayloadSchema = z.object({
  transportId: z.string().min(1),
  kind: z.enum(['audio', 'video']),
  rtpParameters: z.record(z.unknown()),
});

export const RtcConsumerCreatePayloadSchema = z.object({
  transportId: z.string().min(1),
  producerId: z.string().min(1),
  rtpCapabilities: z.record(z.unknown()),
});

export const RtcProducerClosePayloadSchema = z.object({
  producerId: z.string().min(1),
});

export const RtcQualityReportPayloadSchema = z.object({
  rttMs: z.number().min(0).optional(),
  packetLossPercent: z.number().min(0).max(100).optional(),
  jitterMs: z.number().min(0).optional(),
  bitrateKbps: z.number().min(0).optional(),
  iceState: z.string().max(32).optional(),
  transportState: z.string().max(32).optional(),
});
