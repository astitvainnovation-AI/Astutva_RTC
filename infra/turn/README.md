# STUN / TURN Deployment & Security Guide (`coturn`)

## 1. Ephemeral Credentials
- `turnserver.conf` uses `use-auth-secret` (`lt-cred-mech`) so clients **never** receive permanent TURN passwords.
- Signaling (`rtc-signaling`) issues short-lived ICE server credentials using `generateTurnCredentials()` (`HMAC-SHA1` over `<expiryTimestamp>:<uid>`) upon successful `rtc:join`.

## 2. Firewall Configuration
Allow **only** the following public ports on `turn.yaroapp.in`:
- `3478/udp` and `3478/tcp` (STUN/TURN)
- `5349/tcp` (TURNS over TLS)
- `49152-65535/udp` (TURN media relay)

Block all internal ports (`27017`, `6379`, `3201`-`3211`) from public ingress.

## 3. Monitoring
- `prometheus` flag in `turnserver.conf` exposes coturn relay allocation, byte counters, and peer metrics on `:9641/metrics` (internal VPC only).
