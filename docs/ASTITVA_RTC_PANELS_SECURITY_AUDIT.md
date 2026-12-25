# Astitva RTC Panels — Security, API & E2E Audit Report

**Workspace:** `E:\Company\Astitva RTC\YaroRTC`  
**Audited Services & Apps:** `services/rtc-admin-api` (`:3203`), `services/rtc-api` (`:3201`), `apps/super-admin` (`:3205`), `apps/developer-portal` (`:3204`)  
**Date:** 2026-12-26  

---

## 1. Executive Summary
- **Overall Assessment:** Core authentication (Argon2id), multi-tenant org isolation, App Certificate AES-256-GCM encryption + secret redaction, RBAC, and immutable audit logging are verified via automated tests (**35/35 passing**).
- **Hardening Applied During Audit:** Added Redis-backed login brute-force rate limiting (`10/min` on `/v1/admin/auth/login`), admin JWT `jti` revocation + `POST /v1/admin/auth/logout`, and a `NODE_ENV === 'production'` guard in `services/rtc-admin-api/src/dev-launcher.ts`.
- **Production Readiness:** **NOT PRODUCTION READY** until MFA for `super_admin`, live MongoDB/Redis/coturn Docker deployment, Nginx TLS + `CORS_ORIGINS` for `rtc-admin.astitvainnovation.in` and `developers.astitvainnovation.in`, and node-drain routing coordination in `rtc-signaling` are completed.

---

## 2. Security Findings

| Severity | Finding | Status | Notes / Remediation |
|---|---|---|---|
| **High** | `rtc-admin-api` lacked login brute-force rate limiting and token revocation on logout | **FIXED** | Added `redis.checkRateLimit` (`10` req/window on `/v1/admin/auth/login`), `jti` revocation check, and `POST /v1/admin/auth/logout` in `services/rtc-admin-api/src/app.ts`. |
| **Medium** | `super_admin` MFA (`TOTP`) not yet enforced on `/v1/admin/auth/login` | **OPEN (Prod Blocker)** | `mfaEnabled` field exists on `rtc_admin_users`; enforce TOTP verification before production launch. |
| **Medium** | Node drain/disable in `rtc-admin-api` updates `rtc_nodes` DB status, but `rtc-signaling` does not yet query `rtc_nodes` across remote media nodes | **OPEN (Prod Blocker)** | Wire `rtc-signaling` node selection to filter out `draining`/`disabled` nodes and call `rtc-media-node` `/internal/drain`. |
| **Medium** | `apps/super-admin` & `apps/developer-portal` store short-lived access JWT in `sessionStorage` | **ACCEPTED (Dev)** | Better than `localStorage`; migrate to `HttpOnly; Secure; SameSite=Strict` cookies for production consoles. |
| **Low** | Default `CORS_ORIGINS` only includes `127.0.0.1:3204..3206` | **CONFIG** | Set `CORS_ORIGINS=https://rtc-admin.astitvainnovation.in,https://developers.astitvainnovation.in` in production `.env`. |
| **Low** | `dev-launcher.ts` uses `InMemoryDataStore` and seeds ephemeral dev accounts | **HARDENED** | Added explicit guard throwing if `NODE_ENV === 'production'`. |

---

## 3. API Endpoint Authorization Matrix

### `services/rtc-admin-api` (`:3203`)
| Endpoint | Auth | Allowed Roles | Confirmation / Audit |
|---|---|---|---|
| `GET /health` | Public | Any | Reports Mongo + Redis status |
| `POST /v1/admin/auth/login` | Public (rate-limited `10/min`) | Active `rtc_admin_users` | Argon2id verify; logs `admin.login` |
| `POST /v1/admin/auth/logout` | Admin Bearer JWT | Any active admin | Revokes `admin:{jti}`; logs `admin.logout` |
| `GET /v1/admin/overview` | Admin Bearer JWT | `super_admin`, `ops_admin`, `auditor` | Live `DataStore` counts |
| `GET /v1/admin/organizations` | Admin Bearer JWT | `super_admin`, `ops_admin`, `auditor` | Read-only |
| `POST /v1/admin/organizations/:orgId/suspend` | Admin Bearer JWT | `super_admin`, `ops_admin` (`auditor` -> `403`) | Requires `{ confirm: true }`; logs `admin.org.suspended` |
| `POST /v1/admin/organizations/:orgId/reactivate` | Admin Bearer JWT | `super_admin`, `ops_admin` (`auditor` -> `403`) | Logs `admin.org.reactivated` |
| `GET /v1/admin/projects` | Admin Bearer JWT | `super_admin`, `ops_admin`, `auditor` | Certificates redacted |
| `GET /v1/admin/nodes` | Admin Bearer JWT | `super_admin`, `ops_admin`, `auditor` | Lists `rtc_nodes` + `rtc_workers` |
| `POST /v1/admin/nodes/:nodeId/:action` | Admin Bearer JWT | `super_admin`, `ops_admin` (`auditor` -> `403`) | `enable`\|`disable`\|`drain`; logs `admin.node.*` |
| `GET /v1/admin/sessions` | Admin Bearer JWT | `super_admin`, `ops_admin`, `auditor` | Active rooms + participants |
| `GET /v1/admin/audit-logs` | Admin Bearer JWT | `super_admin`, `ops_admin`, `auditor` | Append-only (`DELETE`/`PATCH` -> `404`) |

### `services/rtc-api` (`:3201`)
- All org, member, project, credential, API key, and RTC token routes enforce `orgId` ownership (`assertOrgScope`) and role permissions (`org_owner`, `org_admin`, `developer`, `viewer`). App Certificates are AES-256-GCM encrypted at rest and returned **once** on generation/rotation.

---

## 4. Test Results & Unverified Items
- **`pnpm build` & `pnpm typecheck`:** **PASS** across all workspace packages, APIs, and both Vite React panels.
- **`pnpm test`:** **PASS** (**35/35 tests** across 11 test files), including:
  - `services/rtc-admin-api`: `2/2` passed (unauth `401`, secret redaction, `{ confirm: true }` guard, immutable audit logs, `logout` `jti` revocation -> `401 RTC_TOKEN_REVOKED`, `auditor` `403` negative RBAC, `429` login brute-force rate limit).
  - `services/rtc-api`: `6/6` passed (org isolation, secret redaction, cert rotation, RBAC, API key scoping/revocation, IP allowlist, refresh token reuse detection).
- **Unverified Items (Not Executed on Local Host):**
  - Live `MongoDataStore` + `IoRedisStateStore` integration (no `mongod`/`redis-server`/`docker` installed on Windows host).
  - Live `coturn` TURN relay test over cellular/symmetric NAT.
  - Browser E2E automation against `apps/super-admin` (`:3205`) and `apps/developer-portal` (`:3204`) UIs (Chrome DevTools remote debugging unavailable on host).
  - `super_admin` TOTP MFA flow.
