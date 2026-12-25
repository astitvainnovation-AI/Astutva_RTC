import { Device, type types as msTypes } from 'mediasoup-client';
import { RTCAppError, RTCErrorCode, type SignalingEnvelope } from '@yarortc/shared-types';
import { createReactNativeAudioBridge } from './native-audio.js';
import type {
  AudioRoute,
  JoinRoomParams,
  MediaStreamProvider,
  NativeAudioBridge,
  RtcConnectionState,
  RtcStatsSnapshot,
  YaroRtcEventMap,
  YaroRtcInitConfig,
} from './types.js';

type Listener<K extends keyof YaroRtcEventMap> = (payload: YaroRtcEventMap[K]) => void;

let globalConfig: YaroRtcInitConfig | null = null;

export function initialize(config: YaroRtcInitConfig): void {
  globalConfig = {
    autoReconnect: true,
    maxReconnectAttempts: 5,
    defaultAudioRoute: 'speaker',
    ...config,
  };
}

export function createClient(overrides?: Partial<YaroRtcInitConfig>): YaroRtcClient {
  if (!globalConfig && (!overrides?.appId || !overrides?.signalingUrl)) {
    throw new RTCAppError(
      RTCErrorCode.VALIDATION_ERROR,
      'Call initialize() before createClient() or pass appId and signalingUrl',
      400,
    );
  }
  const merged = {
    ...(globalConfig ?? {}),
    ...(overrides ?? {}),
  } as YaroRtcInitConfig;
  return new YaroRtcClient(merged);
}

export class YaroRtcClient {
  private readonly listeners = new Map<keyof YaroRtcEventMap, Set<Listener<never>>>();
  private readonly pending = new Map<
    string,
    { resolve: (msg: SignalingEnvelope<Record<string, unknown>>) => void; reject: (err: Error) => void }
  >();
  private readonly pendingProducers: string[] = [];
  private readonly consumers = new Map<string, msTypes.Consumer>();
  private readonly nativeAudio: NativeAudioBridge;
  private readonly mediaProvider?: MediaStreamProvider;
  private readonly wsFactory: (url: string) => WebSocket;
  private readonly unsubNative: Array<() => void> = [];

  private ws: WebSocket | null = null;
  private device: Device | null = null;
  private sendTransport: msTypes.Transport | null = null;
  private recvTransport: msTypes.Transport | null = null;
  private localProducer: msTypes.Producer | null = null;
  private localTrack: MediaStreamTrack | null = null;

  private sessionId = '';
  private lastJoinParams: JoinRoomParams | null = null;
  private connectionState: RtcConnectionState = 'idle';
  private muted = false;
  private currentRoute: AudioRoute;
  private reconnectAttempts = 0;
  private destroyed = false;

  constructor(
    private readonly config: YaroRtcInitConfig,
    deps?: {
      nativeAudio?: NativeAudioBridge;
      mediaProvider?: MediaStreamProvider;
      wsFactory?: (url: string) => WebSocket;
    },
  ) {
    this.nativeAudio = deps?.nativeAudio ?? createReactNativeAudioBridge();
    this.mediaProvider = deps?.mediaProvider;
    this.wsFactory = deps?.wsFactory ?? ((url) => new WebSocket(url));
    this.currentRoute = config.defaultAudioRoute ?? 'speaker';

    if (this.nativeAudio.addListener) {
      this.unsubNative.push(
        this.nativeAudio.addListener('YaroRtcNetworkChanged', (ev) => {
          const connected = Boolean(ev['connected']);
          const type = String(ev['type'] ?? 'unknown');
          this.emit('networkChanged', { connected, type });
          if (
            connected &&
            this.lastJoinParams &&
            (this.connectionState === 'disconnected' || this.connectionState === 'reconnecting')
          ) {
            void this.reconnect().catch(() => undefined);
          }
        }),
      );
      this.unsubNative.push(
        this.nativeAudio.addListener('YaroRtcAudioRouteChanged', (ev) => {
          const route = String(ev['route'] ?? 'speaker') as AudioRoute;
          this.currentRoute = route;
          this.emit('audioRouteChanged', { route });
        }),
      );
    }
  }

  on<K extends keyof YaroRtcEventMap>(event: K, cb: Listener<K>): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(cb as Listener<never>);
    return () => this.listeners.get(event)?.delete(cb as Listener<never>);
  }

  private emit<K extends keyof YaroRtcEventMap>(event: K, payload: YaroRtcEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const cb of set) {
      (cb as Listener<K>)(payload);
    }
  }

  private setState(state: RtcConnectionState, reason?: string): void {
    this.connectionState = state;
    this.emit('connectionStateChanged', { state, reason });
  }

  private generateId(): string {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  private sendRequest(
    type: SignalingEnvelope['type'],
    payload: Record<string, unknown>,
  ): Promise<SignalingEnvelope<Record<string, unknown>>> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) {
        reject(new RTCAppError(RTCErrorCode.UNAUTHORIZED, 'Signaling WebSocket is not open', 400));
        return;
      }
      const requestId = this.generateId();
      this.pending.set(requestId, { resolve, reject });
      this.ws.send(
        JSON.stringify({
          protocolVersion: 1,
          type,
          requestId,
          sessionId: this.sessionId,
          timestamp: Date.now(),
          payload,
        }),
      );
      setTimeout(() => {
        if (this.pending.has(requestId)) {
          this.pending.delete(requestId);
          reject(new RTCAppError(RTCErrorCode.INTERNAL_ERROR, `Signaling timeout for ${type}`, 504));
        }
      }, 10000);
    });
  }

  private cleanupMediaResources(): void {
    for (const c of this.consumers.values()) {
      c.close();
    }
    this.consumers.clear();
    this.pendingProducers.length = 0;
    this.localProducer?.close();
    this.localProducer = null;
    this.localTrack?.stop();
    this.localTrack = null;
    this.sendTransport?.close();
    this.sendTransport = null;
    this.recvTransport?.close();
    this.recvTransport = null;
    this.device = null;
  }

  async joinRoom(params: JoinRoomParams, isReconnect = false): Promise<{ sessionId: string }> {
    if (this.destroyed) {
      throw new RTCAppError(RTCErrorCode.FORBIDDEN, 'Client has been destroyed', 400);
    }

    this.lastJoinParams = params;
    this.setState(isReconnect ? 'reconnecting' : 'connecting');

    if (isReconnect) {
      this.cleanupMediaResources();
      if (this.ws) {
        this.ws.close();
        this.ws = null;
      }
    }

    const shouldPublish = params.publishAudio !== false && params.role !== 'audience' && params.role !== 'subscriber';
    if (shouldPublish) {
      const granted = await this.nativeAudio.ensureMicrophonePermission();
      if (!granted) {
        this.setState('disconnected', 'Microphone permission denied');
        throw new RTCAppError(RTCErrorCode.FORBIDDEN, 'Microphone permission denied', 403);
      }
    }

    await this.nativeAudio.startAudioSession(this.currentRoute);

    this.ws = this.wsFactory(this.config.signalingUrl);
    await new Promise<void>((resolve, reject) => {
      if (!this.ws) return reject(new Error('No WebSocket'));
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new RTCAppError(RTCErrorCode.INTERNAL_ERROR, 'WebSocket connection failed', 502));
    });

    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as SignalingEnvelope<Record<string, unknown>>;
      const waiter = this.pending.get(msg.requestId);
      if (waiter) {
        this.pending.delete(msg.requestId);
        if (msg.type === 'rtc:error') {
          waiter.reject(
            new RTCAppError(
              (msg.payload['code'] as RTCErrorCode) ?? RTCErrorCode.INTERNAL_ERROR,
              String(msg.payload['message'] ?? 'Signaling error'),
              400,
            ),
          );
        } else {
          waiter.resolve(msg);
        }
        return;
      }

      if (msg.type === 'rtc:producer:created') {
        const pid = String(msg.payload['producerId']);
        this.emit('producerAdded', {
          producerId: pid,
          uid: String(msg.payload['uid'] ?? ''),
          kind: (msg.payload['kind'] as 'audio' | 'video') ?? 'audio',
        });
        void this.createConsumer(pid).catch((e) =>
          this.emit('error', { code: RTCErrorCode.INTERNAL_ERROR, message: String(e) }),
        );
      } else if (msg.type === 'rtc:producer:close') {
        const pid = String(msg.payload['producerId']);
        this.emit('producerClosed', { producerId: pid });
      } else if (msg.type === 'rtc:producer:state') {
        this.emit('muteChanged', {
          producerId: String(msg.payload['producerId']),
          uid: String(msg.payload['uid'] ?? ''),
          paused: Boolean(msg.payload['paused']),
        });
      } else if (msg.type === 'rtc:participant:joined') {
        this.emit('participantJoined', {
          sessionId: String(msg.payload['sessionId']),
          uid: String(msg.payload['uid']),
          role: msg.payload['role'] as JoinRoomParams['role'] & string,
        });
      } else if (msg.type === 'rtc:participant:left') {
        this.emit('participantLeft', {
          sessionId: String(msg.payload['sessionId']),
          uid: String(msg.payload['uid']),
        });
      }
    };

    this.ws.onclose = () => {
      if (this.connectionState === 'connected' && this.config.autoReconnect && !this.destroyed) {
        this.setState('reconnecting', 'WebSocket closed');
        void this.scheduleAutoReconnect();
      }
    };

    const joined = await this.sendRequest('rtc:join', {
      appId: this.config.appId,
      channelName: params.channelName,
      uid: params.uid,
      token: params.token,
      ...(isReconnect && this.sessionId ? { reconnectSessionId: this.sessionId } : {}),
    });

    this.sessionId = joined.sessionId;
    this.reconnectAttempts = 0;

    // Initialize mediasoup-client Device if WebRTC globals are available
    if (typeof RTCPeerConnection !== 'undefined') {
      const isRn = typeof navigator === 'object' && navigator.product === 'ReactNative';
      this.device = isRn ? new Device({ handlerName: 'ReactNative106' }) : new Device();
      await this.device.load({
        routerRtpCapabilities: joined.payload['rtpCapabilities'] as msTypes.RtpCapabilities,
      });

      const sendTr = (await this.sendRequest('rtc:transport:create', { direction: 'send' })).payload;
      this.sendTransport = this.device.createSendTransport({
        id: String(sendTr['transportId']),
        iceParameters: sendTr['iceParameters'] as msTypes.IceParameters,
        iceCandidates: sendTr['iceCandidates'] as msTypes.IceCandidate[],
        dtlsParameters: sendTr['dtlsParameters'] as msTypes.DtlsParameters,
        iceServers: joined.payload['iceServers'] as RTCIceServer[],
      });

      this.sendTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
        this.sendRequest('rtc:transport:connect', {
          transportId: this.sendTransport!.id,
          dtlsParameters: dtlsParameters as unknown as Record<string, unknown>,
        })
          .then(() => callback())
          .catch(errback);
      });

      this.sendTransport.on('produce', ({ kind, rtpParameters }, callback, errback) => {
        this.sendRequest('rtc:producer:create', {
          transportId: this.sendTransport!.id,
          kind,
          rtpParameters: rtpParameters as unknown as Record<string, unknown>,
        })
          .then((r) => callback({ id: String(r.payload['producerId']) }))
          .catch(errback);
      });

      const recvTr = (await this.sendRequest('rtc:transport:create', { direction: 'recv' })).payload;
      this.recvTransport = this.device.createRecvTransport({
        id: String(recvTr['transportId']),
        iceParameters: recvTr['iceParameters'] as msTypes.IceParameters,
        iceCandidates: recvTr['iceCandidates'] as msTypes.IceCandidate[],
        dtlsParameters: recvTr['dtlsParameters'] as msTypes.DtlsParameters,
        iceServers: joined.payload['iceServers'] as RTCIceServer[],
      });

      this.recvTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
        this.sendRequest('rtc:transport:connect', {
          transportId: this.recvTransport!.id,
          dtlsParameters: dtlsParameters as unknown as Record<string, unknown>,
        })
          .then(() => callback())
          .catch(errback);
      });

      if (shouldPublish) {
        await this.enableMicrophone();
      }

      const existing = (joined.payload['producers'] as Array<{ producerId: string }>) ?? [];
      for (const p of existing) {
        await this.createConsumer(p.producerId);
      }
      while (this.pendingProducers.length > 0) {
        await this.createConsumer(this.pendingProducers.shift()!);
      }
    }

    this.setState('connected');
    return { sessionId: this.sessionId };
  }

  async startCall(params: JoinRoomParams): Promise<{ sessionId: string }> {
    return this.joinRoom(params);
  }

  async enableMicrophone(): Promise<void> {
    if (this.localProducer) return;
    await this.createProducer();
  }

  async disableMicrophone(): Promise<void> {
    if (!this.localProducer) return;
    const pid = this.localProducer.id;
    this.localProducer.close();
    this.localProducer = null;
    this.localTrack?.stop();
    this.localTrack = null;
    await this.sendRequest('rtc:producer:close', { producerId: pid }).catch(() => undefined);
  }

  async createProducer(): Promise<string | null> {
    if (!this.sendTransport) return null;
    const track = this.mediaProvider
      ? await this.mediaProvider.getAudioTrack()
      : (await navigator.mediaDevices.getUserMedia({ audio: true, video: false })).getAudioTracks()[0]!;
    this.localTrack = track;
    this.localProducer = await this.sendTransport.produce({ track });
    return this.localProducer.id;
  }

  async createConsumer(producerId: string): Promise<string | null> {
    if (!this.device || !this.recvTransport) {
      if (!this.pendingProducers.includes(producerId)) {
        this.pendingProducers.push(producerId);
      }
      return null;
    }
    const res = await this.sendRequest('rtc:consumer:create', {
      transportId: this.recvTransport.id,
      producerId,
      rtpCapabilities: this.device.rtpCapabilities as unknown as Record<string, unknown>,
    });
    const p = res.payload as {
      consumerId: string;
      producerId: string;
      kind: 'audio' | 'video';
      rtpParameters: msTypes.RtpParameters;
    };
    const consumer = await this.recvTransport.consume({
      id: p.consumerId,
      producerId: p.producerId,
      kind: p.kind,
      rtpParameters: p.rtpParameters,
    });
    this.consumers.set(consumer.id, consumer);
    return consumer.id;
  }

  async muteAudio(): Promise<void> {
    this.muted = true;
    if (this.localTrack) this.localTrack.enabled = false;
    if (this.localProducer) {
      this.localProducer.pause();
      await this.sendRequest('rtc:producer:pause', { producerId: this.localProducer.id }).catch(
        () => undefined,
      );
    }
  }

  async unmuteAudio(): Promise<void> {
    this.muted = false;
    if (this.localTrack) this.localTrack.enabled = true;
    if (this.localProducer) {
      this.localProducer.resume();
      await this.sendRequest('rtc:producer:resume', { producerId: this.localProducer.id }).catch(
        () => undefined,
      );
    }
  }

  async setAudioRoute(route: AudioRoute): Promise<AudioRoute> {
    this.currentRoute = await this.nativeAudio.setAudioRoute(route);
    this.emit('audioRouteChanged', { route: this.currentRoute });
    return this.currentRoute;
  }

  async getStats(): Promise<RtcStatsSnapshot> {
    const snap: RtcStatsSnapshot = {
      sessionId: this.sessionId,
      connectionState: this.connectionState,
      sendTransportState: this.sendTransport?.connectionState ?? 'N/A',
      recvTransportState: this.recvTransport?.connectionState ?? 'N/A',
      sendIceState: 'N/A',
      recvIceState: 'N/A',
      sendDtlsState: 'N/A',
      recvDtlsState: 'N/A',
      outboundBytesSent: 0,
      outboundPacketsSent: 0,
      inboundBytesReceived: 0,
      inboundPacketsReceived: 0,
      packetLoss: 0,
      jitterMs: null,
      rttMs: null,
      audioLevel: null,
      audioTrackState: this.localTrack?.readyState ?? 'N/A',
      muted: this.muted,
      audioRoute: this.currentRoute,
    };

    if (this.sendTransport) {
      const s = await this.sendTransport.getStats();
      s.forEach((r) => {
        if (r.type === 'outbound-rtp') {
          snap.outboundBytesSent += Number(r.bytesSent ?? 0);
          snap.outboundPacketsSent += Number(r.packetsSent ?? 0);
        }
        if (r.type === 'media-source' && typeof r.audioLevel === 'number') {
          snap.audioLevel = r.audioLevel;
        }
        if (r.type === 'transport') {
          if (r.iceState) snap.sendIceState = String(r.iceState);
          if (r.dtlsState) snap.sendDtlsState = String(r.dtlsState);
        }
        if (
          r.type === 'candidate-pair' &&
          r.state === 'succeeded' &&
          typeof r.currentRoundTripTime === 'number'
        ) {
          snap.rttMs = Number((r.currentRoundTripTime * 1000).toFixed(2));
        }
      });
    }
    if (this.recvTransport) {
      const s = await this.recvTransport.getStats();
      s.forEach((r) => {
        if (r.type === 'inbound-rtp') {
          snap.inboundBytesReceived += Number(r.bytesReceived ?? 0);
          snap.inboundPacketsReceived += Number(r.packetsReceived ?? 0);
          snap.packetLoss += Number(r.packetsLost ?? 0);
          if (typeof r.jitter === 'number') {
            snap.jitterMs = Number((r.jitter * 1000).toFixed(2));
          }
        }
        if (r.type === 'transport') {
          if (r.iceState) snap.recvIceState = String(r.iceState);
          if (r.dtlsState) snap.recvDtlsState = String(r.dtlsState);
        }
      });
    }
    return snap;
  }

  private async scheduleAutoReconnect(): Promise<void> {
    const max = this.config.maxReconnectAttempts ?? 5;
    if (this.reconnectAttempts >= max || !this.lastJoinParams) {
      this.setState('disconnected', 'Max reconnect attempts reached');
      return;
    }
    this.reconnectAttempts++;
    const delayMs = Math.min(8000, 500 * Math.pow(2, this.reconnectAttempts - 1));
    await new Promise((r) => setTimeout(r, delayMs));
    if (this.destroyed) return;
    await this.reconnect().catch(() => void this.scheduleAutoReconnect());
  }

  async reconnect(): Promise<{ sessionId: string }> {
    if (!this.lastJoinParams) {
      throw new RTCAppError(RTCErrorCode.VALIDATION_ERROR, 'No previous room to reconnect to', 400);
    }
    return this.joinRoom(this.lastJoinParams, true);
  }

  async leaveRoom(): Promise<void> {
    this.lastJoinParams = null;
    if (this.ws && this.ws.readyState === 1 && this.sessionId) {
      await this.sendRequest('rtc:leave', {}).catch(() => undefined);
    }
    this.cleanupMediaResources();
    this.ws?.close();
    this.ws = null;
    await this.nativeAudio.stopAudioSession();
    this.setState('closed');
  }

  async endCall(): Promise<void> {
    await this.leaveRoom();
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    await this.leaveRoom().catch(() => undefined);
    for (const unsub of this.unsubNative) {
      unsub();
    }
    this.unsubNative.length = 0;
    this.listeners.clear();
  }
}
