import { Device, types as msTypes } from 'mediasoup-client';

interface SignalingMsg {
  protocolVersion: 1;
  type: string;
  requestId: string;
  sessionId: string;
  timestamp: number;
  payload: Record<string, unknown>;
}

const logEl = document.getElementById('log')!;
const statsEl = document.getElementById('stats')!;
const remoteAudioEl = document.getElementById('remoteAudio') as HTMLAudioElement;

function log(msg: string) {
  logEl.textContent += `[${new Date().toISOString()}] ${msg}\n`;
}

let ws: WebSocket | null = null;
let sessionId = '';
let device: Device | null = null;
let sendTransport: msTypes.Transport | null = null;
let recvTransport: msTypes.Transport | null = null;
let localProducer: msTypes.Producer | null = null;
let localTrack: MediaStreamTrack | null = null;
let statsTimer: number | null = null;
let isMuted = false;
const pendingProducers: string[] = [];

const pending = new Map<
  string,
  { resolve: (v: SignalingMsg) => void; reject: (e: Error) => void }
>();

function sendRequest(type: string, payload: Record<string, unknown>): Promise<SignalingMsg> {
  return new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      reject(new Error('WebSocket not connected'));
      return;
    }
    const requestId = crypto.randomUUID();
    pending.set(requestId, { resolve, reject });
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
    setTimeout(() => {
      if (pending.has(requestId)) {
        pending.delete(requestId);
        reject(new Error(`Timeout for ${type}`));
      }
    }, 8000);
  });
}

async function consumeProducer(producerId: string) {
  if (!device || !recvTransport) {
    if (!pendingProducers.includes(producerId)) {
      pendingProducers.push(producerId);
    }
    return;
  }
  const res = await sendRequest('rtc:consumer:create', {
    transportId: recvTransport.id,
    producerId,
    rtpCapabilities: device.rtpCapabilities as unknown as Record<string, unknown>,
  });
  const p = res.payload as {
    consumerId: string;
    producerId: string;
    kind: 'audio' | 'video';
    rtpParameters: msTypes.RtpParameters;
  };
  const consumer = await recvTransport.consume({
    id: p.consumerId,
    producerId: p.producerId,
    kind: p.kind,
    rtpParameters: p.rtpParameters,
  });
  const stream = new MediaStream([consumer.track]);
  remoteAudioEl.srcObject = stream;
  await remoteAudioEl.play().catch(() => undefined);
  log(`Consuming remote ${p.kind} producer ${p.producerId}`);
}

async function collectStats() {
  const out: Record<string, unknown> = {
    sessionId,
    muted: isMuted,
    sendState: sendTransport?.connectionState ?? 'none',
    recvState: recvTransport?.connectionState ?? 'none',
    sendIceState: 'unknown',
    recvIceState: 'unknown',
    outboundBytesSent: 0,
    outboundPacketsSent: 0,
    inboundBytesReceived: 0,
    inboundPacketsReceived: 0,
    packetLoss: 0,
    audioLevel: 0,
  };

  if (sendTransport) {
    const s = await sendTransport.getStats();
    s.forEach((report) => {
      if (report.type === 'outbound-rtp') {
        out['outboundBytesSent'] = report.bytesSent ?? 0;
        out['outboundPacketsSent'] = report.packetsSent ?? 0;
      }
      if (report.type === 'media-source' && report.kind === 'audio') {
        if (typeof report.audioLevel === 'number') {
          out['audioLevel'] = report.audioLevel;
        }
      }
      if (report.type === 'transport' && report.iceState) {
        out['sendIceState'] = report.iceState;
      }
    });
  }

  if (recvTransport) {
    const s = await recvTransport.getStats();
    s.forEach((report) => {
      if (report.type === 'inbound-rtp') {
        out['inboundBytesReceived'] = report.bytesReceived ?? 0;
        out['inboundPacketsReceived'] = report.packetsReceived ?? 0;
        out['packetLoss'] = report.packetsLost ?? 0;
        if (typeof report.audioLevel === 'number') {
          out['audioLevel'] = report.audioLevel;
        }
      }
      if (report.type === 'transport' && report.iceState) {
        out['recvIceState'] = report.iceState;
      }
    });
  }

  statsEl.textContent = JSON.stringify(out, null, 2);
}

async function joinAndPublish(opts?: { reconnect?: boolean; subscribeOnly?: boolean }) {
  const wsUrl = (document.getElementById('wsUrl') as HTMLInputElement).value;
  const appId = (document.getElementById('appId') as HTMLInputElement).value;
  const channelName = (document.getElementById('channel') as HTMLInputElement).value;
  const uid = (document.getElementById('uid') as HTMLInputElement).value;
  const token = (document.getElementById('token') as HTMLInputElement).value;

  ws = new WebSocket(wsUrl);
  await new Promise<void>((res, rej) => {
    ws!.onopen = () => res();
    ws!.onerror = () => rej(new Error('WS connection failed'));
  });

  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data as string) as SignalingMsg;
    const waiter = pending.get(msg.requestId);
    if (waiter) {
      pending.delete(msg.requestId);
      if (msg.type === 'rtc:error') {
        waiter.reject(new Error(String(msg.payload['message'] ?? 'Signaling error')));
      } else {
        waiter.resolve(msg);
      }
      return;
    }
    if (msg.type === 'rtc:producer:created') {
      const pid = String(msg.payload['producerId']);
      void consumeProducer(pid);
    } else if (msg.type === 'rtc:participant:joined') {
      log(`Peer joined: ${String(msg.payload['uid'])}`);
    } else if (msg.type === 'rtc:participant:left') {
      log(`Peer left: ${String(msg.payload['uid'])}`);
    }
  };

  const joined = await sendRequest('rtc:join', {
    appId,
    channelName,
    uid,
    token,
    ...(opts?.reconnect && sessionId ? { reconnectSessionId: sessionId } : {}),
  });
  sessionId = joined.sessionId;
  log(`Joined room as ${uid} (session: ${sessionId})`);

  device = new Device();
  await device.load({
    routerRtpCapabilities: joined.payload['rtpCapabilities'] as msTypes.RtpCapabilities,
  });

  // Create send transport
  const sendTrInfo = (await sendRequest('rtc:transport:create', { direction: 'send' })).payload;
  sendTransport = device.createSendTransport({
    id: String(sendTrInfo['transportId']),
    iceParameters: sendTrInfo['iceParameters'] as msTypes.IceParameters,
    iceCandidates: sendTrInfo['iceCandidates'] as msTypes.IceCandidate[],
    dtlsParameters: sendTrInfo['dtlsParameters'] as msTypes.DtlsParameters,
    iceServers: joined.payload['iceServers'] as RTCIceServer[],
  });

  sendTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
    sendRequest('rtc:transport:connect', {
      transportId: sendTransport!.id,
      dtlsParameters: dtlsParameters as unknown as Record<string, unknown>,
    })
      .then(() => callback())
      .catch(errback);
  });

  sendTransport.on('produce', ({ kind, rtpParameters }, callback, errback) => {
    sendRequest('rtc:producer:create', {
      transportId: sendTransport!.id,
      kind,
      rtpParameters: rtpParameters as unknown as Record<string, unknown>,
    })
      .then((r) => callback({ id: String(r.payload['producerId']) }))
      .catch(errback);
  });

  // Create recv transport
  const recvTrInfo = (await sendRequest('rtc:transport:create', { direction: 'recv' })).payload;
  recvTransport = device.createRecvTransport({
    id: String(recvTrInfo['transportId']),
    iceParameters: recvTrInfo['iceParameters'] as msTypes.IceParameters,
    iceCandidates: recvTrInfo['iceCandidates'] as msTypes.IceCandidate[],
    dtlsParameters: recvTrInfo['dtlsParameters'] as msTypes.DtlsParameters,
    iceServers: joined.payload['iceServers'] as RTCIceServer[],
  });

  recvTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
    sendRequest('rtc:transport:connect', {
      transportId: recvTransport!.id,
      dtlsParameters: dtlsParameters as unknown as Record<string, unknown>,
    })
      .then(() => callback())
      .catch(errback);
  });

  if (!opts?.subscribeOnly) {
    // Request real microphone stream via getUserMedia
    const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    localTrack = micStream.getAudioTracks()[0]!;
    localProducer = await sendTransport.produce({ track: localTrack });
    log(`Publishing microphone audio producer ${localProducer.id}`);
  }

  const existing = (joined.payload['producers'] as Array<{ producerId: string }>) ?? [];
  for (const p of existing) {
    await consumeProducer(p.producerId);
  }
  while (pendingProducers.length > 0) {
    const nextPid = pendingProducers.shift()!;
    await consumeProducer(nextPid);
  }

  if (statsTimer) clearInterval(statsTimer);
  statsTimer = window.setInterval(() => {
    void collectStats();
  }, 500);
}

document.getElementById('joinBtn')!.addEventListener('click', () => {
  void joinAndPublish().catch((e) => log(`Error: ${String(e)}`));
});

document.getElementById('muteBtn')!.addEventListener('click', () => {
  if (!localProducer || !localTrack) return;
  isMuted = !isMuted;
  localTrack.enabled = !isMuted;
  if (isMuted) {
    localProducer.pause();
    log('Microphone muted');
  } else {
    localProducer.resume();
    log('Microphone unmuted');
  }
  void collectStats();
});

document.getElementById('reconnectBtn')!.addEventListener('click', async () => {
  if (statsTimer) clearInterval(statsTimer);
  ws?.close();
  sendTransport?.close();
  recvTransport?.close();
  log('Disconnected; reconnecting...');
  await joinAndPublish({ reconnect: true });
});

document.getElementById('leaveBtn')!.addEventListener('click', async () => {
  if (statsTimer) clearInterval(statsTimer);
  if (ws && sessionId) {
    await sendRequest('rtc:leave', {}).catch(() => undefined);
    ws.close();
  }
  localTrack?.stop();
  sendTransport?.close();
  recvTransport?.close();
  log('Left room cleanly');
});
