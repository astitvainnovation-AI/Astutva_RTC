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
let statsTimer: number | null = null;
const pending = new Map<string, { resolve: (v: SignalingMsg) => void; reject: (e: Error) => void }>();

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
  if (!device || !recvTransport) return;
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

async function joinAndPublish() {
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

  const joined = await sendRequest('rtc:join', { appId, channelName, uid, token });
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

  // Generate real WebAudio Opus track (works with or without physical mic)
  const audioCtx = new AudioContext();
  const osc = audioCtx.createOscillator();
  osc.frequency.value = 440;
  const dst = audioCtx.createMediaStreamDestination();
  osc.connect(dst);
  osc.start();
  const track = dst.stream.getAudioTracks()[0]!;
  const producer = await sendTransport.produce({ track });
  log(`Publishing audio producer ${producer.id}`);

  // Consume any existing producers
  const existing = (joined.payload['producers'] as Array<{ producerId: string }>) ?? [];
  for (const p of existing) {
    await consumeProducer(p.producerId);
  }

  statsTimer = window.setInterval(async () => {
    const out: Record<string, unknown> = {
      sendState: sendTransport?.connectionState,
      recvState: recvTransport?.connectionState,
    };
    if (sendTransport) {
      const s = await sendTransport.getStats();
      s.forEach((report) => {
        if (report.type === 'outbound-rtp') {
          out['outboundBytesSent'] = report.bytesSent;
          out['outboundPacketsSent'] = report.packetsSent;
        }
      });
    }
    if (recvTransport) {
      const s = await recvTransport.getStats();
      s.forEach((report) => {
        if (report.type === 'inbound-rtp') {
          out['inboundBytesReceived'] = report.bytesReceived;
          out['inboundPacketsReceived'] = report.packetsReceived;
        }
      });
    }
    statsEl.textContent = JSON.stringify(out, null, 2);
  }, 1000);
}

document.getElementById('joinBtn')!.addEventListener('click', () => {
  void joinAndPublish().catch((e) => log(`Error: ${String(e)}`));
});

document.getElementById('leaveBtn')!.addEventListener('click', async () => {
  if (statsTimer) clearInterval(statsTimer);
  if (ws && sessionId) {
    await sendRequest('rtc:leave', {}).catch(() => undefined);
    ws.close();
  }
  sendTransport?.close();
  recvTransport?.close();
  log('Left room cleanly');
});
