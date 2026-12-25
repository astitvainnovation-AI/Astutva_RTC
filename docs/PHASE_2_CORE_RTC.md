# Phase 2 — Core RTC Media Infrastructure

**Platform:** ASTITVA RTC CLOUD & YARO RTC  
**Date:** 2026-12-25  

---

## 1. SFU Architecture (`packages/sfu-core`)

- **Replaceable Abstraction:** `SfuEngine` interface (`packages/sfu-core/src/interfaces.ts`) decouples signaling and media-node orchestration from `mediasoup`.
- **Initial Implementation:** `MediasoupSfuEngine` (`packages/sfu-core/src/mediasoup-engine.ts`) manages:
  - `mediasoup.createWorker` pool with round-robin capacity selection (`maxRoutersPerWorker`) and automatic respawn on `worker.on('died')`.
  - Per-room `Router` with `audio/opus` (48 kHz stereo), `video/VP8`, and `video/H264` codecs.
  - Per-session send/recv `WebRtcTransport` (UDP + TCP `listenInfos`), DTLS connection, `Producer`, and `Consumer` lifecycle.
  - Session resource cleanup (`closeSessionResources`), graceful node drain (`drain()`), and worker CPU/RSS metrics (`getMetrics()`).

---

## 2. Signaling Protocol v1 (`services/rtc-signaling`, Port `3202`)

Every WebSocket message uses the versioned envelope:
```json
{
  "protocolVersion": 1,
  "type": "rtc:join",
  "requestId": "uuid",
  "sessionId": "sess-uuid",
  "timestamp": 1735140000000,
  "payload": {}
}
```

### Supported Events
- `rtc:join` -> `rtc:joined` (validates App ID, project/org status, HMAC-SHA256 RTC token, `jti` revocation, room capacity; returns `rtpCapabilities`, ephemeral STUN/TURN `iceServers`, active participants, and active producers)
- `rtc:leave` -> `rtc:left` (cleans up transports/producers/consumers, closes empty room)
- `rtc:transport:create` -> `rtc:transport:created` (idempotent per `requestId`)
- `rtc:transport:connect` -> `rtc:transport:connected`
- `rtc:producer:create` -> `rtc:producer:created` (role-checked: only `publisher`, `host`, `co_host` may publish; `subscriber` and `audience` rejected with `RTC_FORBIDDEN`)
- `rtc:consumer:create` -> `rtc:consumer:created`
- `rtc:producer:close`
- `rtc:participant:joined` / `rtc:participant:left` (room broadcasts)
- `rtc:quality:report` (persists RTT, packet loss, jitter, bitrate, ICE/transport states to `rtc_quality_stats`)
- `rtc:error` (structured error code + message)

---

## 3. Media Node & STUN/TURN (`services/rtc-media-node`, `infra/turn/`)

- `services/rtc-media-node` registers the node in `rtc_nodes` & `rtc_workers`, publishes Redis heartbeats (`astitva:rtc:node:heartbeat:{nodeId}`), samples host CPU/RAM, and exposes `x-node-secret`-authenticated `/internal/status`, `/internal/drain`, `/internal/disable`, and `/internal/enable` endpoints (zero shell execution).
- `infra/turn/turnserver.conf` configures `coturn` with `use-auth-secret` (`lt-cred-mech`), UDP relay `49152-65535`, TLS `5349`, and Prometheus metrics. Ephemeral HMAC-SHA1 credentials are generated per session via `generateTurnCredentials()`.

---

## 4. Database Additions (`astitva_rtc_dev`)

Added collections and indexes in `packages/db-models/src/collections.ts`:
- `rtc_nodes` (`nodeId` unique, `status + lastHeartbeatAt`)
- `rtc_workers` (`workerId` unique, `nodeId + status`)
- `rtc_rooms` (`roomId` unique, `projectId + channelName + status`)
- `rtc_sessions` (`sessionId` unique, `roomId + uid`)
- `rtc_participants` (`participantId` unique, `roomId + status`)
- `rtc_producers` (`producerId` unique, `roomId + closedAt`)
- `rtc_consumers` (`consumerId` unique, `roomId + sessionId`)
- `rtc_quality_stats` (`roomId + recordedAt`)

---

## 5. Real-Device / Two-Browser Audio Test Instructions

1. Start the local test harness:
   ```powershell
   cd "E:\Company\Astitva RTC\YaroRTC\apps\rtc-test-client"
   node dev-harness.mjs
   ```
2. Open `http://127.0.0.1:3209` in **two** browser tabs (or two devices on the same LAN if `MEDIASOUP_ANNOUNCED_IP` is set to your LAN IP).
3. Paste the printed `App ID` and `Peer 1 Token` (UID `peer-1`) into Tab 1, and `App ID` + `Peer 2 Token` (UID `peer-2`) into Tab 2.
4. Click **Join & Publish Audio** on both tabs.
5. Verify in **WebRTC Transport & RTP Stats** that `sendState` and `recvState` reach `connected`, `outboundBytesSent > 0`, and `inboundBytesReceived > 0`.
6. Click **Leave** on both tabs and verify **Signaling Log** prints `Left room cleanly`.
