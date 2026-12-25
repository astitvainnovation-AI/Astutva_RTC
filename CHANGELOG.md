# Changelog

All notable changes to `YaroRTC` (Astitva RTC Cloud + Yaro RTC) are documented in this file.

## [0.5.1] - 2026-12-26 (Astitva Panels Security Audit & Hardening)

### Security
- `services/rtc-admin-api`: Added Redis-backed login brute-force rate limiting (`10/min`), `jti` token revocation + `POST /v1/admin/auth/logout`, and `NODE_ENV === 'production'` guard in `dev-launcher.ts`.
- `services/rtc-admin-api/src/__tests__/admin-api.test.ts`: Added negative RBAC (`auditor` `403`), secret-redaction, immutable audit-log, logout revocation, and brute-force rate-limit tests.
- `docs/ASTITVA_RTC_PANELS_SECURITY_AUDIT.md`: Complete security, API authorization matrix, and production-blocker audit report.

## [0.4.3] - 2026-12-26 (Phase 3.2 — Final Acceptance & Release Freeze)

### Added
- `docs/PHASE_3_2_FINAL_ACCEPTANCE.md`: Final Phase 3.2 acceptance record covering physical two-device audio (`I2011` Android 13 + `RMX3940` Android 16), WebRTC RTP telemetry, APK SHA256, and pending items.

## [0.4.2] - 2026-12-25 (Phase 3.2 — Device Readiness & Phase 4 Technical Design)

### Added
- `apps/rn-android-test/App.tsx`: Controlled Two-Device Test Mode UI (Device A / Device B presets, live ICE/DTLS/RTP packets/bytes/mute/connection state panel, audio route toggles, reconnect & leave).
- `mobile/react-native-yaro-rtc`: Added `sendIceState` and `recvIceState` to `RtcStatsSnapshot`.
- `docs/PHASE_4_TECHNICAL_DESIGN.md`: Technical design for interactive live streaming, room messaging, active speaker detection, video simulcast, moderation, and cascaded mediasoup workers (gated on Phase 3 physical Android verification).

## [0.4.1] - 2026-12-25 (Phase 3.1 — Android Host App & Gradle Compilation)

### Added
- `apps/rn-android-test`: Minimal React Native `0.89.1` Android integration host app linking `react-native-yaro-rtc` and `react-native-webrtc@124.0.8`.

### Fixed
- `mobile/react-native-yaro-rtc/android/src/main/java/com/yarortc/YaroRtcAudioModule.kt`: Fixed `onRequestPermissionsResult` parameter type (`Array<String>`) for React Native `0.89` `PermissionListener` compatibility.
- `mobile/react-native-yaro-rtc/src/client.ts`: Explicitly select `ReactNative106` handler in `mediasoup-client` when `navigator.product === 'ReactNative'`.

### Verified
- `.\gradlew.bat assembleDebug --no-daemon`: **BUILD SUCCESSFUL** (`app-debug.apk`, `167,541,657` bytes). Physical device audio tests remain pending (`adb devices` empty).

## [0.4.0] - 2026-12-25 (Phase 3 — React Native Android SDK & Native Module)

### Added
- `mobile/react-native-yaro-rtc`: TypeScript RTC SDK (`YaroRtcClient`, `initialize`, `createClient`, `joinRoom`, `leaveRoom`, `muteAudio`, `unmuteAudio`, `setAudioRoute`, `reconnect`, `getStats`, `destroy`) and Android Kotlin native module (`YaroRtcAudioModule.kt`, `YaroRtcPackage.kt`, `build.gradle`, `AndroidManifest.xml`).
- `packages/shared-types`, `packages/sfu-core`, `services/rtc-signaling`: Added `rtc:producer:pause`/`resume`/`state` mute synchronization and `reconnectSessionId` resource deduplication.
- `docs/PHASE_3_REACT_NATIVE_ANDROID.md`: Phase 3 architecture, native dependencies, and physical-device verification checklist.

## [0.3.1] - 2026-12-25 (Phase 2 — Two-Client WebRTC Audio E2E Verification)

### Fixed
- `apps/rtc-test-client/src/client.ts`: Queued incoming `rtc:producer:created` notifications in `pendingProducers` until `recvTransport` is initialized, fixing a join-race condition when two peers join simultaneously.

### Verified
- `apps/rtc-test-client/verify-audio-e2e.mjs`: Verified real two-way Opus RTP packet exchange between two independent headless Chrome instances through `mediasoup-worker` and `rtc-signaling` (`3202`), including mute/unmute, reconnection, mic denial/unavailable error handling, invalid token rejection, audience publish rejection, and full room cleanup.

## [0.3.0] - 2026-12-25 (Phase 2 — Core RTC Media Infrastructure)

### Added
- `packages/sfu-core`: Replaceable `SfuEngine` interface and `MediasoupSfuEngine` (workers, routers, WebRTC transports, producers, consumers, worker recovery, drain, metrics).
- `packages/shared-types`: Phase 2 RTC media/session types (`RtcNodeRecord`, `RtcWorkerRecord`, `RtcRoomRecord`, `RtcSessionRecord`, `RtcParticipantRecord`, `RtcProducerRecord`, `RtcConsumerRecord`, `RtcQualityStatRecord`) and Signaling Protocol v1 schemas.
- `packages/shared-crypto`: Ephemeral `coturn` HMAC-SHA1 TURN credential generator (`generateTurnCredentials`).
- `packages/db-models` & `packages/redis-state`: Added 8 RTC media/session collections/indexes and Redis room/participant/heartbeat state helpers.
- `services/rtc-signaling`: WebSocket signaling server on port `3202` implementing all 17 Protocol v1 events, idempotency, role authorization, reconnect/duplicate handling, and disconnect cleanup.
- `services/rtc-media-node`: Media node agent with authenticated `/internal/{status,drain,disable,enable}` endpoints, CPU/RAM/worker monitoring, and Redis heartbeats.
- `infra/turn`: `coturn` configuration (`turnserver.conf`) and firewall/monitoring documentation.
- `apps/rtc-test-client`: Minimal browser WebRTC test app (`mediasoup-client`) and local dev harness (`dev-harness.mjs`).
- `docs/PHASE_2_CORE_RTC.md`: SFU architecture, signaling protocol v1, TURN setup, DB changes, and real-device test instructions.

## [0.2.0] - 2026-12-25 (Phase 1 — Foundation)

### Added
- Foundation packages (`shared-types`, `rtc-config`, `shared-crypto`, `redis-state`, `db-models`, `rtc-auth`) and `services/rtc-api` on port `3201` with 25 passing unit & security tests.

## [0.1.0] - 2026-12-25 (Phase 0)

### Added
- Phase 0 Discovery, Safety Audit, and Master Architecture; initialized `YaroRTC` monorepo.
