# Phase 1 — Foundation Documentation

**Platform:** ASTITVA RTC CLOUD & YARO RTC  
**Service:** `services/rtc-api` (Port `3201`, API prefix `/v1`)  
**Date:** 2026-12-25  

---

## 1. Database Schema Documentation (`astitva_rtc_dev`)

All collections, JSON-schema validators, and indexes are created idempotently by `ensureIndexesAndValidation(db)` in `packages/db-models/src/collections.ts`:

| Collection | Key Fields | Indexes |
|---|---|---|
| `rtc_users` | `_id`, `email`, `name`, `passwordHash` (Argon2id), `status` | Unique: `{ email: 1 }` |
| `organizations` | `_id`, `name`, `slug`, `namespace` (`astitva`\|`yaro`), `status` (`active`\|`suspended`), `planId`, `settings` | Unique: `{ slug: 1 }`; `{ namespace: 1, status: 1 }` |
| `organization_members` | `_id`, `orgId`, `userId`, `email`, `role` (`org_owner`\|`org_admin`\|`developer`\|`viewer`), `status` | Unique: `{ orgId: 1, userId: 1 }`; `{ userId: 1, status: 1 }` |
| `projects` | `_id`, `orgId`, `name`, `environment` (`development`\|`production`), `appId` (32-hex), `status`, `allowedIps`, `limits` | Unique: `{ appId: 1 }`; `{ orgId: 1, environment: 1 }` |
| `project_credentials` | `_id`, `orgId`, `projectId`, `appId`, `certificateHash`, `certificateEncrypted` (AES-256-GCM), `version`, `status` | `{ projectId: 1, version: -1 }`; `{ orgId: 1, appId: 1, status: 1 }` |
| `api_keys` | `_id`, `orgId`, `projectId`, `name`, `keyPrefix`, `keyHash` (SHA-256), `scopes`, `expiresAt`, `revokedAt` | Unique: `{ keyHash: 1 }`; `{ orgId: 1, projectId: 1 }` |
| `rtc_admin_users` | `_id`, `email`, `name`, `passwordHash`, `role`, `mfaEnabled`, `status` | Unique: `{ email: 1 }` |
| `rtc_audit_logs` | `_id`, `orgId`, `actorId`, `actorType`, `action`, `targetType`, `targetId`, `ip`, `requestId`, `metadata`, `createdAt` | `{ orgId: 1, createdAt: -1 }`; `{ targetType: 1, targetId: 1 }` |

---

## 2. REST API v1 Documentation (`services/rtc-api`)

Base URL (dev): `http://127.0.0.1:3201`  
Authentication: `Authorization: Bearer <accessToken>` or `X-API-Key: <rawKey>`

| Method & Path | Auth / Permission | Purpose |
|---|---|---|
| `GET /health`, `GET /v1/health` | Public | Returns MongoDB & Redis connectivity health (`200` / `503`). |
| `POST /v1/auth/register` | Public | Registers user + organization (`astitva` or `yaro`), assigns `org_owner`, returns JWT + refresh token. |
| `POST /v1/auth/login` | Public | Verifies Argon2id password, returns JWT + refresh token. |
| `POST /v1/auth/refresh` | Public | Rotates refresh token; detects reuse and revokes entire token family. |
| `GET /v1/orgs/current` | `org:read` | Fetches caller's organization. |
| `PATCH /v1/orgs/current` | `org:update` | Updates caller's organization profile. |
| `GET /v1/orgs/members` | `org:members:read` | Lists active organization members. |
| `POST /v1/orgs/members` | `org:members:manage` | Adds member with role (`org_admin`, `developer`, `viewer`). |
| `PATCH /v1/orgs/members/:memberId` | `org:members:manage` | Updates non-owner member role. |
| `DELETE /v1/orgs/members/:memberId` | `org:members:manage` | Removes non-owner member. |
| `POST /v1/projects` | `project:create` | Creates project with unique 32-hex `appId`. |
| `GET /v1/projects` | `project:read` | Lists org-scoped projects (App Certificates redacted). |
| `GET /v1/projects/:projectId` | `project:read` | Gets single org-scoped project (App Certificate redacted). |
| `PATCH /v1/projects/:projectId` | `project:update` | Updates project name, description, status, or `allowedIps`. |
| `DELETE /v1/projects/:projectId` | `project:delete` | Deletes org-scoped project. |
| `POST /v1/projects/:projectId/credentials/generate` | `credentials:generate` | Generates 64-hex App Certificate, stores AES-256-GCM encrypted, returns plaintext ONCE. |
| `POST /v1/projects/:projectId/credentials/rotate` | `credentials:rotate` | Rotates App Certificate (increments version), returns new plaintext ONCE. |
| `POST /v1/projects/:projectId/api-keys` | `apikey:create` | Creates scoped API key, stores SHA-256 hash, returns raw key ONCE. |
| `GET /v1/projects/:projectId/api-keys` | `apikey:read` | Lists API key metadata (hashes never returned). |
| `DELETE /v1/projects/:projectId/api-keys/:keyId` | `apikey:revoke` | Revokes API key. |
| `POST /v1/tokens/rtc` | `token:rtc:generate` | Generates short-lived HMAC-SHA256 RTC token (`rtc_v1.<payload>.<sig>`). |
| `POST /v1/tokens/rtc/verify` | Authenticated (same org) | Verifies RTC token signature, App ID, expiry, and revocation status. |
| `GET /v1/audit-logs` | `audit:read` | Lists org-scoped immutable audit events. |

---

## 3. Environment Variable Documentation

Validated by `@yarortc/rtc-config` (`packages/rtc-config/src/index.ts`):

| Variable | Default (Dev) | Constraints |
|---|---|---|
| `NODE_ENV` | `development` | `development` \| `test` \| `production` |
| `RTC_API_PORT` | `3201` | Must NOT be `3100`, `3101`, `3102`, or `3105`. |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/astitva_rtc_dev` | Isolated from Yaro production DB. |
| `MONGODB_DB_NAME` | `astitva_rtc_dev` | Non-empty string. |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis connection URL. |
| `REDIS_NAMESPACE_ASTITVA` | `astitva:rtc` | Must start with `astitva:rtc`. |
| `REDIS_NAMESPACE_YARO` | `yaro:rtc` | Must start with `yaro:rtc`. |
| `JWT_SECRET` | *(required)* | Minimum 32 characters. |
| `CREDENTIALS_ENCRYPTION_KEY` | *(required)* | Minimum 32 characters (AES-256-GCM key derivation). |
| `RTC_TOKEN_TTL_SECONDS` | `3600` | `30`–`86400`. |
| `JWT_ACCESS_TTL_SECONDS` | `900` | `60`–`3600`. |
| `JWT_REFRESH_TTL_SECONDS` | `604800` | `300`–`2592000`. |
| `CORS_ORIGINS` | `http://127.0.0.1:3204,http://127.0.0.1:3205,http://127.0.0.1:3206` | Comma-separated origins. |
| `RATE_LIMIT_MAX` | `120` | `1`–`10000` requests per window. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | `1000`–`3600000` ms. |

---

## 4. Security Test Report & Limitations

### Verified Controls (25 automated tests passing)
- **Argon2id Password Hashing:** Verified `$argon2id$` hash generation and invalid-password rejection.
- **At-Rest Secret Encryption:** App Certificates encrypted via AES-256-GCM; tampered ciphertexts rejected; plaintext certificates never appear in `GET /v1/projects` or `GET /v1/projects/:id`.
- **Refresh Token Rotation & Reuse Detection:** Replaying a rotated refresh token triggers `RTC_TOKEN_REUSE_DETECTED` and revokes the entire token family.
- **Multi-Tenant Isolation:** Cross-organization project read, credential generation, and RTC token generation are blocked (`404`/`403`).
- **RBAC & API Key Scoping:** `viewer` blocked from project creation (`403`); API key restricted to its own project & scopes; revoked API key rejected (`401`).
- **IP Allowlisting & Rate Limiting:** Non-allowlisted IP blocked (`403 RTC_IP_NOT_ALLOWED`); HTTP flood blocked (`429 RTC_RATE_LIMITED`).

### Remaining Issues & Limitations
- Local Windows host does not have `mongod`, `redis-server`, or `docker` installed, so Phase 1 automated tests ran against `InMemoryDataStore` and `MemoryRedisStateStore` (which implement the exact same `DataStore` and `RedisStateStore` interfaces as `MongoDataStore` and `IoRedisStateStore`). Live MongoDB/Redis integration testing will run once Docker/MongoDB/Redis are provisioned.
- `POST /v1/auth/logout` and `POST /v1/tokens/rtc/revoke` convenience endpoints can be added alongside Phase 2 signaling session revocation.
