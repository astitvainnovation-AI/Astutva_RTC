# Changelog

All notable changes to `YaroRTC` (Astitva RTC Cloud + Yaro RTC) are documented in this file.

## [0.2.0] - 2026-12-25 (Phase 1 — Foundation)

### Added
- `packages/shared-types`: Domain types, `RTCAppError` / `RTCErrorCode`, RBAC permission types, and Zod validation schemas.
- `packages/rtc-config`: Environment configuration validator enforcing port isolation (blocking `3100`, `3101`, `3102`, `3105`) and isolated Redis namespaces (`astitva:rtc`, `yaro:rtc`).
- `packages/shared-crypto`: Argon2id password hashing, AES-256-GCM secret encryption, App ID/Certificate/API key generation, and HMAC-SHA256 RTC token signing & verification.
- `packages/redis-state`: `IoRedisStateStore` + `MemoryRedisStateStore`, namespaced key helpers, refresh token session storage, RTC token revocation, and rate limiting.
- `packages/db-models`: MongoDB schema validators, index migrations (`ensureIndexesAndValidation`), `MongoDataStore`, and `InMemoryDataStore` with strict `orgId` scoping.
- `packages/rtc-auth`: Short-lived JWT access tokens (`jose`), refresh token rotation with reuse detection, RBAC permission matrix, and cross-tenant guards.
- `services/rtc-api`: Fastify `/v1` control-plane service on port `3201` with auth, org/member management, project CRUD, App Certificate generation/rotation, API keys, RTC token service, rate limiting, and immutable audit logs.
- `docs/PHASE_1_FOUNDATION.md`: Database schema, REST API v1, environment variable, and security test documentation.
- 25 automated unit and integration/security tests passing across all 6 workspace packages/services.

## [0.1.0] - 2026-12-25 (Phase 0)

### Added
- Completed Phase 0 Discovery, Safety Audit, Capacity & Port Verification, and Master Architecture ([docs/PHASE_0_AUDIT_AND_ARCHITECTURE.md](docs/PHASE_0_AUDIT_AND_ARCHITECTURE.md)).
- Initialized independent `YaroRTC` pnpm + TypeScript monorepo (`package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`, `.env.example`, `README.md`).
