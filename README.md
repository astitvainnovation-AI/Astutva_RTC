# YaroRTC — ASTITVA RTC CLOUD & YARO RTC

Self-hosted, Agora-comparable Real-Time Communication platform.

- **Parent Platform:** `ASTITVA RTC CLOUD`
- **Dedicated Tenant Product:** `YARO RTC` (Powered by Astitva RTC Cloud)
- **Repository:** `yarovoicechat-ai/yarortc`

## Safety & Isolation

- Completely independent from existing Yaro production repositories (`YaroApp`, `YaroServer`, `YaroAdmin`, `YaroAppManagement`, `YaroWebsite`).
- Uses dedicated development ports (`3201`–`3206`), dedicated MongoDB database (`astitva_rtc_dev`), and isolated Redis namespaces (`astitva:rtc:*`, `yaro:rtc:*`).
- Never modifies Yaro wallets, diamonds, beans, or production Agora integration.

## Documentation

- [Phase 0 Discovery, Safety Audit & Master Architecture](docs/PHASE_0_AUDIT_AND_ARCHITECTURE.md)
- [Changelog](CHANGELOG.md)
