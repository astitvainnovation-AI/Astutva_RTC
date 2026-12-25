import type { RtcParticipantRole } from '@yarortc/shared-types';

export type AudioRoute = 'earpiece' | 'speaker' | 'bluetooth';

export type RtcConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'closed';

export interface YaroRtcInitConfig {
  appId: string;
  signalingUrl: string;
  apiBaseUrl?: string;
  autoReconnect?: boolean;
  maxReconnectAttempts?: number;
  defaultAudioRoute?: AudioRoute;
}

export interface JoinRoomParams {
  channelName: string;
  uid: string;
  token: string;
  role?: RtcParticipantRole;
  publishAudio?: boolean;
}

export interface RtcParticipantInfo {
  sessionId: string;
  uid: string;
  role: RtcParticipantRole;
}

export interface RtcStatsSnapshot {
  sessionId: string;
  connectionState: RtcConnectionState;
  sendTransportState: string;
  recvTransportState: string;
  sendIceState: string;
  recvIceState: string;
  sendDtlsState: string;
  recvDtlsState: string;
  outboundBytesSent: number;
  outboundPacketsSent: number;
  inboundBytesReceived: number;
  inboundPacketsReceived: number;
  packetLoss: number;
  jitterMs: number | null;
  rttMs: number | null;
  audioLevel: number | null;
  audioTrackState: string;
  muted: boolean;
  audioRoute: AudioRoute;
}

export interface NativeAudioBridge {
  ensureMicrophonePermission(): Promise<boolean>;
  startAudioSession(defaultRoute: AudioRoute): Promise<void>;
  stopAudioSession(): Promise<void>;
  setAudioRoute(route: AudioRoute): Promise<AudioRoute>;
  getAvailableAudioRoutes(): Promise<AudioRoute[]>;
  addListener?(event: string, cb: (payload: Record<string, unknown>) => void): () => void;
}

export interface MediaStreamProvider {
  getAudioTrack(): Promise<MediaStreamTrack>;
}

export interface YaroRtcEventMap {
  connectionStateChanged: { state: RtcConnectionState; reason?: string };
  participantJoined: RtcParticipantInfo;
  participantLeft: { sessionId: string; uid: string };
  producerAdded: { producerId: string; uid: string; kind: 'audio' | 'video' };
  producerClosed: { producerId: string };
  muteChanged: { producerId: string; uid: string; paused: boolean };
  audioRouteChanged: { route: AudioRoute };
  networkChanged: { connected: boolean; type: string };
  error: { code: string; message: string };
}
