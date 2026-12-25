# Phase 0 — Discovery, Safety Audit & Master Architecture

**Platform:** ASTITVA RTC CLOUD  
**Dedicated Product:** YARO RTC (Powered by Astitva RTC Cloud)  
**Target Repository:** `yarovoicechat-ai/yarortc` (Local: `e:/Company/Astitva RTC/YaroRTC`)  
**Date:** 2026-12-25  

---

## A. Repository Audit

| Item | Observed State | Notes |
|---|---|---|
| Active Workspace | `e:\Company\Astitva RTC` | Empty directory; no existing git repo or uncommitted changes. |
| Sibling Directories | `e:\Company\Astitva AI Agent`, `e:\Company\Astitva Innovation` | Untouched. `Astitva Innovation` contains `astitva-main`, `dashboard`, `nginx`, `server`, `docs`. |
| Yaro Repositories (`YaroApp`, `YaroServer`, `YaroAdmin`, `YaroAppManagement`, `YaroWebsite`) | Not present in `e:\Company\Astitva RTC` | Isolated from this workspace; zero modifications made or planned without explicit approval. |
| New Independent Repository | `e:\Company\Astitva RTC\YaroRTC` | Initialized as a standalone pnpm + TypeScript monorepo (`yarovoicechat-ai/yarortc`). |

---

## B. Existing Yaro Production Safety Report

1. **Zero Production Touch:** Existing Yaro repositories (`YaroApp`, `YaroServer`, `YaroAdmin`, `YaroAppManagement`, `YaroWebsite`) are completely outside `YaroRTC` and will not be modified.
2. **Port Isolation:** Production ports `3100`, `3101`, `3102`, `3105` are reserved and untouched. All new RTC services bind exclusively to `3201`–`3206`.
3. **Database & Redis Isolation:** Dedicated MongoDB database (`astitva_rtc_dev` / `astitva_rtc_prod`) and isolated Redis key namespaces (`astitva:rtc:*` and `yaro:rtc:*`) ensure zero collision with Yaro production state.
4. **Wallet & Economy Boundary:** Yaro's existing backend remains authoritative for user identity, wallets, diamonds, beans, payments, agencies, hosts, and withdrawals. RTC services only emit RTC session/usage events and never mutate Yaro balances.
5. **Agora Preservation:** Existing Agora integration in `YaroApp` remains intact until explicit migration approval after Phase 7 verification.
6. **Secrets Hygiene:** No production secrets, App Certificates, DB URIs, or TURN secrets are committed to source control; `.env.example` provides non-sensitive defaults only.

---

## C. Server Capacity Report (Local Development Workstation)

Measured directly on the host machine:

| Metric | Measured Value | Assessment |
|---|---|---|
| OS | Windows 10/11 (`win32 10.0.26300 x64`) | Suitable for control-plane, web consoles, and unit/integration tests. |
| CPU | 12 logical cores (`AMD Ryzen 5 5600G with Radeon Graphics`) | Sufficient for multi-service TypeScript dev + local mediasoup workers (Linux/WSL2 or Docker recommended for production SFU). |
| RAM | 15.37 GB total / 4.27 GB free | Adequate for Node.js control plane + React consoles; Linux VPS/bare-metal with Docker required for load testing & production SFU/coturn. |
| Node.js | `v24.13.0` | Installed & verified. |
| pnpm | `12.29.0` | Installed & verified. |
| Git | `2.53.0.windows.1` | Installed & verified. |
| Python | `3.12.10` | Installed & verified. |
| Docker / Docker Compose | **Not installed** on this host | Dockerfiles & `docker-compose.yml` will be authored for Linux/server deployment; local dev tests will support both external Mongo/Redis and in-memory test doubles where appropriate. |
| `mongod` / `redis-server` | **Not installed** in PATH on this host | Must be provisioned via Docker/WSL2 or remote dev instance for full integration; unit/API tests will use isolated test runners. |

---

## D. Port Availability Report

Checked via `Get-NetTCPConnection -State Listen` on `2026-12-25`:

| Port | Role | Status |
|---|---|---|
| `3100` | Existing Yaro Production (Reserved) | AVAILABLE (Untouched) |
| `3101` | Existing Yaro Production (Reserved) | AVAILABLE (Untouched) |
| `3102` | Existing Yaro Production (Reserved) | AVAILABLE (Untouched) |
| `3105` | Existing Yaro Production (Reserved) | AVAILABLE (Untouched) |
| `3201` | `rtc-api` (Core RTC Control-Plane API) | **AVAILABLE** |
| `3202` | `rtc-signaling` (WebSocket Signaling Gateway) | **AVAILABLE** |
| `3203` | `rtc-admin-api` (Astitva Super Admin API) | **AVAILABLE** |
| `3204` | `developer-portal` (Astitva Developer Console) | **AVAILABLE** |
| `3205` | `super-admin` (Astitva Super Admin Console) | **AVAILABLE** |
| `3206` | `yaro-console` (Yaro RTC Console) | **AVAILABLE** |
| `27017` | MongoDB (Development) | **AVAILABLE** |
| `6379` | Redis (Development) | **AVAILABLE** |
| `3478` | coturn STUN/TURN (UDP/TCP) | **AVAILABLE** |
| `5349` | coturn TURNS (TLS) | **AVAILABLE** |

---

## E. Domain and Deployment Plan

| Product / Layer | Proposed Domain | Target Service | Port (Internal) |
|---|---|---|---|
| Astitva RTC API & Signaling | `rtc.astitvainnovation.in` | Nginx -> `rtc-api` / `rtc-signaling` | `3201` / `3202` |
| Astitva Super Admin | `rtc-admin.astitvainnovation.in` | Nginx -> `super-admin` + `rtc-admin-api` | `3205` / `3203` |
| Astitva Developer Portal | `developers.astitvainnovation.in` | Nginx -> `developer-portal` + `rtc-api` | `3204` / `3201` |
| Yaro RTC Console | `rtc.yaroapp.in` | Nginx -> `yaro-console` | `3206` |
| Yaro RTC REST API | `rtc-api.yaroapp.in` | Nginx -> `rtc-api` (tenant-scoped) | `3201` |
| Yaro RTC WebSocket | `rtc-ws.yaroapp.in` | Nginx -> `rtc-signaling` | `3202` |
| Media SFU Node 01 | `media-01.yaroapp.in` | `rtc-media-node` (mediasoup SFU + UDP 40000-49999) | Internal gRPC/WS + RTP/UDP |
| STUN/TURN Relay | `turn.yaroapp.in` | `coturn` | `3478` (UDP/TCP), `5349` (TLS) |

**Deployment Isolation:**
- All services run in dedicated Docker containers behind Nginx TLS termination.
- MongoDB (`27017`), Redis (`6379`), SFU worker control ports, and Prometheus/Grafana are bound to private Docker/VPC networks only—never exposed publicly.

---

## F. Architecture Diagram

```mermaid
flowchart TB
    subgraph Clients["Clients & SDKs"]
        RN["react-native-yaro-rtc (Android / iOS)"]
        WebSDK["@astitva/rtc-web-sdk"]
        YaroApp["YaroApp (Mobile)"]
    end

    subgraph Edge["Nginx Reverse Proxy + TLS"]
        Proxy["TLS Termination & Rate Limiting"]
    end

    subgraph Consoles["Web Consoles (React + TS + Tailwind)"]
        DevPortal["Astitva Developer Portal (:3204)"]
        SuperAdmin["Astitva Super Admin (:3205)"]
        YaroConsole["Yaro RTC Console (:3206)"]
    end

    subgraph ControlPlane["RTC Control Plane (Node.js + TypeScript)"]
        RtcApi["rtc-api (:3201)\nAuth, Orgs, Projects, Tokens, Rooms, Billing, Webhooks"]
        Signaling["rtc-signaling (:3202)\nWebSocket Signaling, Presence, Chat"]
        AdminApi["rtc-admin-api (:3203)\nNode Mgmt, Audit, Platform Config"]
    end

    subgraph MediaPlane["Self-Hosted Media Plane"]
        SfuCtrl["SFU Abstraction Controller"]
        Mediasoup["mediasoup SFU Workers (media-01)"]
        Coturn["coturn STUN/TURN (:3478/:5349)"]
        Recorder["Cloud Recording Workers (FFmpeg/GStreamer -> S3/MinIO)"]
    end

    subgraph Data["State & Observability"]
        Mongo["MongoDB (astitva_rtc)"]
        Redis["Redis (astitva:rtc:* | yaro:rtc:*)"]
        Prom["Prometheus + Grafana"]
    end

    Clients --> Proxy
    Consoles --> Proxy
    Proxy --> RtcApi
    Proxy --> Signaling
    Proxy --> AdminApi
    Proxy --> DevPortal
    Proxy --> SuperAdmin
    Proxy --> YaroConsole

    RtcApi --> Mongo
    RtcApi --> Redis
    AdminApi --> Mongo
    AdminApi --> Redis
    Signaling --> Redis
    Signaling --> SfuCtrl
    SfuCtrl --> Mediasoup
    Clients -. "ICE / DTLS-SRTP" .-> Mediasoup
    Clients -. "TURN Relay" .-> Coturn
    Mediasoup --> Recorder
    ControlPlane --> Prom
    MediaPlane --> Prom
```

---

## G. Monorepo Structure

```text
YaroRTC/
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── .gitignore
├── .env.example
├── README.md
├── CHANGELOG.md
├── docs/
│   └── PHASE_0_AUDIT_AND_ARCHITECTURE.md
├── packages/
│   ├── shared-types/          # Domain types, error codes, DTOs, protocol schemas
│   ├── shared-crypto/         # App ID/Certificate HMAC-SHA256 RTC tokens, webhook signing
│   ├── db-models/             # MongoDB schemas, indexes, repositories
│   ├── redis-state/           # Redis client, astitva:rtc:* & yaro:rtc:* namespaces, locks
│   └── sfu-core/              # Abstract SFU interface + mediasoup adapter
├── services/
│   ├── rtc-api/               # Port 3201: Modular monolith control-plane API
│   ├── rtc-signaling/         # Port 3202: WebSocket signaling & real-time messaging
│   ├── rtc-admin-api/         # Port 3203: Super Admin API & node orchestration
│   ├── rtc-media-node/        # mediasoup SFU worker agent + health metrics
│   └── rtc-recorder/          # Cloud recording worker + object storage upload
├── apps/
│   ├── developer-portal/      # Port 3204: Astitva Developer Console
│   ├── super-admin/           # Port 3205: Astitva Super Admin Panel
│   └── yaro-console/          # Port 3206: Yaro RTC Console
├── mobile/
│   └── react-native-yaro-rtc/ # Native RN SDK (TS, Kotlin/C++, Swift/ObjC++)
└── infra/
    ├── docker-compose.yml
    ├── nginx/
    ├── coturn/
    └── monitoring/            # Prometheus + Grafana configs
```

---

## H. Database and Redis Design

### MongoDB Collections (`astitva_rtc`)
1. `organizations` (`_id`, `slug`, `name`, `status`, `planId`, `settings`, `createdAt`) — unique index on `slug`.
2. `organization_members` (`orgId`, `userId`, `role`, `status`, `invitedBy`) — compound unique `(orgId, userId)`.
3. `projects` (`_id`, `orgId`, `name`, `environment` [`dev`|`prod`], `appId`, `status`, `limits`, `allowedIps`) — unique index on `appId`, index on `orgId`.
4. `project_credentials` (`projectId`, `appId`, `certificateHash`, `certificateEncrypted`, `version`, `rotatedAt`, `revokedAt`) — index on `(projectId, version)`.
5. `api_keys` (`orgId`, `projectId`, `keyPrefix`, `keyHash`, `scopes`, `expiresAt`, `revokedAt`) — unique index on `keyHash`.
6. `rtc_nodes` (`nodeId`, `region`, `hostname`, `publicIp`, `status` [`active`|`draining`|`disabled`], `capacity`, `lastHeartbeatAt`).
7. `rtc_workers` (`workerId`, `nodeId`, `pid`, `status`, `loadScore`, `roomCount`).
8. `rtc_rooms` (`roomId`, `projectId`, `orgId`, `channelName`, `mode` [`rtc`|`live`], `status`, `maxParticipants`, `createdAt`).
9. `rtc_sessions` (`sessionId`, `roomId`, `projectId`, `startedAt`, `endedAt`, `nodeId`).
10. `rtc_participants` (`participantId`, `sessionId`, `roomId`, `uid`, `role`, `joinedAt`, `leftAt`, `ip`).
11. `rtc_calls`, `rtc_live_sessions`, `rtc_producers`, `rtc_consumers`.
12. `rtc_recordings` (`recordingId`, `roomId`, `projectId`, `mode`, `status`, `storageKey`, `durationSec`, `startedAt`, `stoppedAt`).
13. `rtc_usage_events` (`eventId`, `orgId`, `projectId`, `roomId`, `metricType`, `quantity`, `recordedAt`) — immutable append-only, indexed by `(orgId, projectId, recordedAt)`.
14. `rtc_subscriptions`, `rtc_invoices` (`invoiceId`, `orgId`, `periodStart`, `periodEnd`, `lineItems`, `totalCents`, `status`).
15. `rtc_webhooks`, `rtc_webhook_deliveries` (TTL index on old deliveries).
16. `rtc_quality_stats` (time-series / TTL retention).
17. `rtc_audit_logs` (immutable append-only: `actorId`, `actorType`, `action`, `targetType`, `targetId`, `metadata`, `ip`, `createdAt`).
18. `rtc_admin_users` (`_id`, `email`, `passwordHash`, `role`, `mfaEnabled`, `mfaSecretEncrypted`, `lastLoginAt`).

### Redis Key Namespaces
- `astitva:rtc:room:{projectId}:{channelName}` (Hash: room metadata, nodeId, workerId)
- `astitva:rtc:participants:{roomId}` (Hash: active participants & roles)
- `astitva:rtc:presence:{projectId}:{uid}` (String/Hash with TTL)
- `astitva:rtc:node:heartbeat:{nodeId}` (String with 15s TTL)
- `astitva:rtc:lock:{resource}` (Distributed Redlock/SET NX PX)
- `astitva:rtc:ratelimit:{scope}:{id}` (Sliding window counter)
- `astitva:rtc:revoked_token:{jti}` (TTL = remaining token lifetime)
- `yaro:rtc:*` (Dedicated namespace mirror/isolation for Yaro tenant state)

---

## I. Security Plan

1. **Token Architecture:** Short-lived HMAC-SHA256 / Ed25519 signed RTC access tokens (`appId`, `channelName`, `uid`, `role`, `exp`, `jti`, `nonce`), generated strictly server-side using the Project App Certificate. Never expose App Certificates to clients.
2. **Multi-Tenant RBAC:** Every API endpoint enforces `orgId` and `projectId` ownership checks on the backend (`org_owner`, `org_admin`, `developer`, `viewer`, plus `super_admin` for Astitva admin API).
3. **Media & Transport Security:** TLS 1.2/1.3 for REST & WSS; DTLS-SRTP for all WebRTC media; time-limited HMAC TURN credentials (`coturn` `use-auth-secret`).
4. **API Hardening:** Zod/schema request validation, per-IP and per-AppID rate limiting, IP allowlisting per project, replay protection (`jti` / timestamp window), and HMAC-SHA256 webhook signatures (`X-Astitva-Signature`).
5. **Admin Security & Audit:** MFA-compatible admin auth, explicit confirmation for destructive actions, immutable `rtc_audit_logs`, and zero shell/SSH exposure via web UIs.

---

## J. Phase-Wise Implementation Plan

| Phase | Scope | Exit Criteria |
|---|---|---|
| **Phase 0** | Discovery, safety audit, capacity/port check, repo init | Audit report A–J complete; `YaroRTC` repo initialized. |
| **Phase 1** | Monorepo foundation, TypeScript, linting/testing, `shared-types`, `shared-crypto`, `db-models`, `redis-state`, `rtc-api` (auth, orgs, projects, credentials, tokens, audit) | Unit & integration tests passing with real command output. |
| **Phase 2** | `sfu-core` (mediasoup abstraction), `rtc-signaling` (WS), `rtc-media-node`, `coturn` config, room lifecycle | Two WebRTC peers establish media via self-hosted SFU & TURN. |
| **Phase 3** | Voice & video calling, group rooms, quality stats (`getStats()`), `react-native-yaro-rtc` (TS + Android Kotlin + iOS Swift) | Audio/video call & stats verified. |
| **Phase 4** | Interactive live streaming (host/co-host/audience), cascaded SFU plan, modular `rtc-messaging` | Live role switching & room chat tested. |
| **Phase 5** | Consoles: Astitva Super Admin (`3205`), Developer Portal (`3204`), Yaro Console (`3206`), `rtc-admin-api` (`3203`), diagnostics | Multi-tenant UI + backend RBAC verified. |
| **Phase 6** | Cloud recording workers, object storage, immutable usage metering, subscriptions & invoicing | Recording output verified; billing math tested. |
| **Phase 7** | Security audit, Prometheus/Grafana, Docker Compose/prod manifests, load testing, Yaro integration & Agora migration guide | Load & security tests recorded; production readiness report. |
