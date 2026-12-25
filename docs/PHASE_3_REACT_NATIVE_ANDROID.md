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
  - **Android Gradle Build (`apps/rn-android-test`):** Linked `react-native-yaro-rtc` (`mobile/react-native-yaro-rtc`) and `react-native-webrtc@124.0.8` into React Native `0.89.1` via autolinking (`pnpm exec react-native config`). Fixed `onRequestPermissionsResult` Kotlin signature (`Array<String>`) in `YaroRtcAudioModule.kt`. Ran `.\gradlew.bat assembleDebug --no-daemon` with Gradle `9.7.1`, Java `17.0.17`, NDK `28.2.13676358`, and Android SDK `37.0`: **BUILD SUCCESSFUL** (`150 actionable tasks`), producing `apps/rn-android-test/android/app/build/outputs/apk/debug/app-debug.apk` (`167,541,657` bytes).
  - **WebRTC Compatibility Audit:** `mediasoup-client@3.7.16` includes `ReactNative106` handler; `mobile/react-native-yaro-rtc/src/client.ts` explicitly selects `new Device({ handlerName: 'ReactNative106' })` when `navigator.product === 'ReactNative'`.
  - **Workspace Build, Typecheck & Tests:** `pnpm build`, `pnpm typecheck`, and `pnpm test` (**33/33 tests** across 10 test files) all passed.
- **Pending (Physical Devices Unavailable):**
  - **Physical Android Devices:** `adb devices` reported **0 attached Android devices**. APK installation, real microphone capture, speaker/earpiece/Bluetooth hardware routing, Wi-Fi ↔ cellular handoff, TURN relay, and CPU/RAM/battery/thermal measurements on physical Android hardware have **not** been executed.
  - **Do not proceed to Phase 4** until two physical Android devices are connected via ADB and real two-way audio + native audio routing are verified with `app-debug.apk`.
