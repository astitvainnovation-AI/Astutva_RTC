# Phase 3 — React Native Android Integration

**Package:** `mobile/react-native-yaro-rtc` (`react-native-yaro-rtc`)  
**Platform:** ASTITVA RTC CLOUD & YARO RTC  
**Date:** 2026-12-25  

---

## 1. Architecture Diagram

```mermaid
flowchart TB
    App["YaroApp / React Native App"] --> SDK["YaroRtcClient (TS SDK)"]
    SDK --> MSClient["mediasoup-client (Device / Transports)"]
    MSClient --> RNWebRTC["react-native-webrtc (Native WebRTC C++ / Media)"]
    SDK --> NativeAudio["YaroRtcAudioModule (Android Kotlin)"]
    NativeAudio --> AudioMgr["Android AudioManager (Focus, Speaker/Earpiece/BT SCO)"]
    NativeAudio --> NetMgr["ConnectivityManager.NetworkCallback"]
    SDK -- "WSS / Protocol v1 (:3202)" --> Sig["services/rtc-signaling"]
    RNWebRTC -- "DTLS-SRTP / ICE" --> SFU["mediasoup SFU (services/rtc-media-node)"]
    RNWebRTC -. "TURN Relay" .-> TURN["coturn (:3478/:5349)"]
```

---

## 2. Native Dependencies & Android Module

- **TypeScript Dependencies:** `mediasoup-client@^3.7.16`, `@yarortc/shared-types`
- **React Native Peer Dependencies:** `react-native >= 0.73.0`, `react-native-webrtc >= 124.0.0`
- **Android Kotlin Module (`mobile/react-native-yaro-rtc/android/`):**
  - `build.gradle`: Android Library (`compileSdkVersion 34`, `minSdkVersion 24`, Java 17, Kotlin `1.9.22`).
  - `AndroidManifest.xml`: `INTERNET`, `ACCESS_NETWORK_STATE`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `BLUETOOTH`, `BLUETOOTH_CONNECT`.
  - `YaroRtcAudioModule.kt`: Runtime `RECORD_AUDIO` permission request, `AudioFocusRequest` (`AUDIOFOCUS_GAIN_TRANSIENT`), `MODE_IN_COMMUNICATION`, `AudioManager` speaker/earpiece/Bluetooth SCO routing (`setCommunicationDevice` on API 31+), `AudioDeviceCallback`, `ConnectivityManager.NetworkCallback`, and `LifecycleEventListener` cleanup.
  - `YaroRtcPackage.kt`: Registers `YaroRtcAudioModule`.

---

## 3. Signaling Enhancements

- Added `rtc:producer:pause`, `rtc:producer:resume`, and `rtc:producer:state` broadcast events for room-wide mute/unmute synchronization.
- Added `reconnectSessionId` resource deduplication in `rtc:join` so reconnecting clients never leave duplicate transports, producers, or consumers.

---

## 4. Verification Status & Known Limitations

- **Verified:**
  - `pnpm build` and `pnpm typecheck` passed across all 12 workspace projects.
  - `pnpm test` passed **33/33 tests** across 10 test files, including `mobile/react-native-yaro-rtc/src/__tests__/sdk.test.ts` (testing `initialize`, `createClient`, `joinRoom`, `setAudioRoute`, `reconnect` deduplication, microphone permission denial, and audience role handling against live `rtc-signaling` + `MediasoupSfuEngine`).
- **Not Executed / Limitations on This Host:**
  - **Physical Android Device Testing:** `adb devices` reported **0 attached Android devices**. Real microphone capture, Bluetooth/speaker hardware routing, Wi-Fi-to-cellular handoff, TURN relay, and battery/thermal/CPU/RAM measurements on physical Android hardware have **not** been executed yet.
  - **Android Gradle Build:** `D:\Android\Sdk` and OpenJDK 17 are present, but no standalone React Native host Android app (`gradlew`) is initialized in `YaroRTC` yet, so `.kt` files have not been compiled with `gradle` on this host.
  - **Do not proceed to Phase 4** until `react-native-yaro-rtc` is linked into a React Native Android app, compiled with Gradle, and tested on two physical Android devices.
