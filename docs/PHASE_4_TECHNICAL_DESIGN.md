# Phase 4 Technical Design — Live Streaming, Video, Messaging & Scalable SFU

**Status:** DESIGN ONLY (Do not implement until Phase 3 physical Android two-device audio gate is signed off)  
**Platform:** ASTITVA RTC CLOUD & YARO RTC  

---

## 1. Phase 3 Exit Gate (Prerequisite)
Before any Phase 4 code is written, two physical Android devices must install `apps/rn-android-test/android/app/build/outputs/apk/debug/app-debug.apk` and pass:
- Two-way microphone capture & remote playback
- `sendIceState = connected`, `recvIceState = connected`, `outboundPacketsSent > 0`, `inboundPacketsReceived > 0`
- Mute/unmute sync, speaker/earpiece/Bluetooth routing, foreground/background transition, and clean leave.

---

## 2. Interactive Live Streaming (Host / Co-Host / Audience)
- **Roles:** `host` (full room moderation + publish), `co_host` (publish audio/video), `audience` (subscribe-only).
- **Role Transition Protocol:**
  - `rtc:role:request` (audience -> host), `rtc:role:grant` / `rtc:role:revoke` (host -> server -> participant).
  - Server re-evaluates `RtcSessionRecord.role` in Redis + MongoDB, issues updated short-lived capability, and enforces publish authorization in `rtc:producer:create`.
- **Optional Egress:** Separate `services/rtc-egress` worker consuming RTP from mediasoup `PlainTransport` into FFmpeg/GStreamer for HLS/RTMP without coupling to core SFU.

---

## 3. Real-Time Room Messaging (`services/rtc-messaging`)
- **Dual Path:**
  1. **WebSocket Chat & Presence:** `rtc:chat:send`, `rtc:chat:message`, `rtc:chat:typing`, `rtc:chat:ack`, backed by Redis Pub/Sub (`astitva:rtc:chat:{roomId}` / `yaro:rtc:chat:{roomId}`) so messaging scales horizontally across signaling nodes.
  2. **WebRTC DataChannels (`sctpParameters`):** Low-latency room state/reactions via `mediasoup` `DataProducer` / `DataConsumer`.
- **Controls:** Max payload size (`4 KB`), per-UID sliding-window rate limit in Redis, and host slow-mode/mute-chat flags.

---

## 4. Multi-Participant Audio & Active Speaker Detection
- Extend `SfuEngine` (`packages/sfu-core`) with `createAudioLevelObserver(roomId)` using `router.createAudioLevelObserver({ maxEntries: 3, threshold: -50, interval: 400 })`.
- Emit `rtc:active-speakers` events over signaling so UI highlights active speakers and clients can prioritize audio/video subscriptions.

---

## 5. Video Publishing & Subscriptions
- **Codecs:** `video/VP8` and `video/H264` (already registered in `MediasoupSfuEngine` `DEFAULT_MEDIA_CODECS`).
- **Simulcast & Adaptive Bitrate:** Support 3-layer simulcast (`r0: 180p`, `r1: 360p`, `r2: 720p`) on `sendTransport.produce({ encodings })` and `consumer.setPreferredLayers({ spatialLayer, temporalLayer })` via `rtc:consumer:layers`.
- **Bandwidth Control:** `rtc:consumer:pause` / `rtc:consumer:resume` for off-screen participants in large rooms.

---

## 6. Moderation & Participant Controls
- Server-enforced host actions (all recorded in `rtc_audit_logs`):
  - `rtc:mod:mute` (server calls `sfu.pauseProducer()` and notifies target)
  - `rtc:mod:kick` (closes session, disconnects WS, cleans SFU resources)
  - `rtc:mod:ban` (adds `uid` to Redis room ban set `astitva:rtc:ban:{roomId}:{uid}`)

---

## 7. Scalable `mediasoup` Workers & Cascaded SFU
- **Intra-Node Scaling:** `MediasoupSfuEngine` spawns `N` workers (`os.cpus().length`) and uses `router.pipeToRouter({ producerId, router: targetRouter })` when a single router nears capacity.
- **Cross-Node Cascading (Large Live Rooms):** Host/co-host producers on `ingest-node` are piped over `PipeTransport` to `edge-node` routers serving thousands of `audience` consumers, keeping `SfuEngine` as the single replaceable abstraction.
