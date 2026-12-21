# Tella Stellar HTTP API Reference

Concise OpenAPI-style reference for all public, webhook, out-of-band confirmation, security, cron, and internal HTTP endpoints exposed by the Next.js App Router (`app/api/`).

- **Production Base URL:** `https://s-tella-r.vercel.app` (configured via `APP_BASE_URL`)
- **Content-Type:** `application/json` unless otherwise noted (e.g., Twilio form-urlencoded / TwiML XML, Meta plain-text challenge, SEP-0001 `text/plain`).
- **Fail-Closed Policy:** All authenticated endpoints reject missing or misconfigured secrets with `401` / `403` / `500` and never leak secret values in responses.

---

## Authentication Mechanisms

| Scheme | Header / Parameter | Used By |
|---|---|---|
| **None (Public Read / Sandbox)** | — | `/api/health/stellar`, `/api/stellar-toml`, `/api/demo/testnet-sandbox` |
| **Telegram Webhook Secret** | `X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>` (constant-time compare) | `POST /api/telegram` |
| **Twilio Request Signature** | `X-Twilio-Signature` (HMAC-SHA1 via `twilio.validateRequest` against `TWILIO_AUTH_TOKEN`) | `POST /api/whatsapp` |
| **Meta Cloud API Signature** | `X-Hub-Signature-256: sha256=<hex>` (HMAC-SHA256 over raw body using `META_WHATSAPP_APP_SECRET`) | `POST /api/whatsapp/meta` |
| **Meta Verify Token** | Query `hub.verify_token=<META_WHATSAPP_VERIFY_TOKEN>` | `GET /api/whatsapp/meta` |
| **Single-Use Confirm Token** | JSON body `token` (5-minute TTL `tella_pending_send` ID) | `POST /api/confirm/*` |
| **Panic Code (Zero-Login)** | JSON body `phone` + `code` (rate-limited, uniform 401 anti-enumeration) | `POST /api/panic/freeze` |
| **Single-Use Security Token** | JSON body `token` (`tella_security_token`, scoped by purpose) | `POST /api/security/*` |
| **Cron Bearer Token** | `Authorization: Bearer <CRON_SECRET>` | `GET /api/cron/*` |
| **Worker Bearer Token** | `Authorization: Bearer <STELLAR_STREAM_WORKER_SECRET>` | `GET/POST /api/internal/stellar-payment` |
| **Admin Session Cookie** | Signed `HttpOnly` cookie (`ADMIN_SESSION_SECRET`, allowlisted by `ADMIN_GOOGLE_SUBS`) | `GET /api/admin/stats` |

---

## Endpoint Summary

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/health/stellar` | Public | Live Stellar RPC health, deployed contracts, and SEP-55 provenance |
| `GET` | `/api/stellar-toml` | Public | Dynamic SEP-0001 `/.well-known/stellar.toml` |
| `POST` | `/api/demo/testnet-sandbox` | Public | Interactive `/demo` CAP-0084 `W...` derivation & optional Testnet Friendbot funding |
| `POST` | `/api/telegram` | Telegram Secret | Telegram Bot API inbound message & inline-button webhook |
| `POST` | `/api/whatsapp` | Twilio Signature | Twilio WhatsApp inbound webhook |
| `GET` | `/api/whatsapp/meta` | Meta Verify Token | Meta WhatsApp Cloud API webhook subscription handshake |
| `POST` | `/api/whatsapp/meta` | Meta HMAC-SHA256 | Meta WhatsApp Cloud API inbound message webhook |
| `POST` | `/api/confirm/pin/setup` | Confirm Token | First-time PIN setup when account has no existing factor |
| `POST` | `/api/confirm/pin/verify` | Confirm Token + PIN | Verify PIN and execute pending USDC transfer |
| `POST` | `/api/confirm/webauthn/register/options` | Confirm Token | Generate WebAuthn passkey registration options |
| `POST` | `/api/confirm/webauthn/register/verify` | Confirm Token + Attestation | Enroll first passkey and execute pending USDC transfer |
| `POST` | `/api/confirm/webauthn/authenticate/options` | Confirm Token | Generate WebAuthn passkey authentication challenge |
| `POST` | `/api/confirm/webauthn/authenticate/verify` | Confirm Token + Assertion | Verify passkey assertion and execute pending USDC transfer |
| `POST` | `/api/panic/freeze` | Phone + Panic Code | Zero-login emergency account freeze |
| `POST` | `/api/security/pin/reset` | Security Token | Set/replace PIN (and optionally remove passkeys) |
| `POST` | `/api/security/unfreeze/options` | Security Token | Generate WebAuthn challenge for unfreeze ceremony |
| `POST` | `/api/security/unfreeze` | Security Token + Pre-Freeze Factor | Lift account freeze using a factor predating `frozen_at` |
| `GET` | `/api/auth/google/start` | Public / Link Token | Start PKCE Google OAuth (`freeze`, `unfreeze`, `link`, `admin`) |
| `GET` | `/api/auth/google/callback` | Signed OAuth State | Complete Google OAuth and redirect to `/security/result` or `/admin` |
| `GET` | `/api/cron/release-holds` | Bearer `CRON_SECRET` | Release matured 24h timelocked holds (max 25/run) |
| `GET` | `/api/cron/retry-wallets` | Bearer `CRON_SECRET` | Retry failed/stuck sponsored wallet provisioning |
| `GET` | `/api/cron/cleanup` | Bearer `CRON_SECRET` | Purge expired tokens, challenges, dedupe keys, and terminal holds |
| `GET` | `/api/internal/stellar-payment` | Bearer Worker Secret | Fetch persisted stream cursor for worker startup |
| `POST` | `/api/internal/stellar-payment` | Bearer Worker Secret | Process incoming USDC deposit / contract event (idempotent) |
| `GET` | `/api/admin/stats` | Admin Cookie | Return aggregated operational metrics for `/admin` |

---

## 1. Public Status, Discovery & Sandbox

### `GET /api/health/stellar`

Returns the active Stellar network, live Soroban RPC ledger health, deployed `tella-policy` and `tella-deposit-router` contracts, and SEP-55 verified source metadata.

- **Auth:** None (public read-only, zero secrets).
- **Status Codes:**
  - `200 OK` — RPC reachable and healthy.
  - `503 Service Unavailable` — Stellar RPC unreachable (`ok: false`, `rpc: null`).

**Response `200 OK`:**
```json
{
  "ok": true,
  "network": "PUBLIC",
  "rpc": {
    "status": "healthy",
    "latestLedger": 60123456,
    "oldestLedger": 60002496,
    "ledgerRetentionWindow": 120960
  },
  "usdcSacId": "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
  "verifiedSource": {
    "standard": "SEP-55 / SEP-46",
    "protocol": 30,
    "sorobanSdk": "30.0.0",
    "sourceRepo": "github:tella-cash/S_tella_R",
    "homeDomain": "s-tella-r.vercel.app",
    "wasmTarget": "wasm32v1-none",
    "attestationWorkflow": "https://github.com/tella-cash/S_tella_R/actions/workflows/ci.yml"
  },
  "policyContract": {
    "name": "tella-policy",
    "status": "deployed",
    "contractId": "CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5",
    "wasmHash": "dee05105aff34198a4d7307685eb79cfccf2dcba7648e5505af632653ee6e20a",
    "delegatedAuth": "CAP-71",
    "deployedAt": "2026-12-04T00:07:52Z",
    "deployTxHash": "b5dd323a0d571244af75053d64801638424522e3c610d60f76a835cc7742f2d2",
    "explorerUrl": "https://stellar.expert/explorer/public/contract/CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5"
  },
  "depositRouter": {
    "name": "tella-deposit-router",
    "standard": "CAP-0084 (Protocol 30 Muxed Contract)",
    "status": "testnet_live",
    "contractId": null,
    "wasmHash": null,
    "deployTxHash": null,
    "explorerUrl": null
  }
}
```

**Response `503 Service Unavailable`:**
Same shape with `"ok": false`, `"rpc": null`, and `"error": "Stellar RPC unreachable"`.

---

### `GET /api/stellar-toml`

Serves the dynamic SEP-0001 Stellar Info File (also exposed at `/.well-known/stellar.toml` via Next.js rewrite) with `Access-Control-Allow-Origin: *` and `Cache-Control: public, max-age=300`.

- **Auth:** None.
- **Status Codes:** `200 OK` (`Content-Type: text/plain; charset=utf-8`).

---

### `POST /api/demo/testnet-sandbox`

Powers the `/demo` Protocol 30 interactive sandbox. Derives a deterministic CAP-0084 `W...` muxed deposit address against Testnet `tella-deposit-router`, queries live Testnet RPC Protocol 30 status and contract TTL, and optionally provisions and Friendbot-funds an ephemeral Testnet account.

- **Auth:** None (Testnet-only sandbox).
- **Request Body:**
```json
{
  "handle": "@judge_demo",
  "walletAddress": "G... (optional valid Ed25519 public key)",
  "passkeyCredentialId": "optional-credential-id",
  "provisionDemoAccount": true
}
```
- **Status Codes:**
  - `200 OK` — Sandbox payload returned.
  - `500 Internal Server Error` — `{ "ok": false, "error": "<message>" }`.

**Response `200 OK`:**
```json
{
  "ok": true,
  "network": "TESTNET",
  "protocolVersion": 30,
  "captiveCoreVersion": "v30.0.0",
  "latestLedger": 1234567,
  "passkeyCredentialId": null,
  "muxedDeposit": {
    "userIdentifier": "@judge_demo",
    "muxedId": "1162690160",
    "routerContractId": "CCNCWOFBLTFJALKCOLFWH2QHHQL7XH7FOVXQ7HGDWCE4L7WKZRUN3ATO",
    "muxedAddress": "W...",
    "standard": "CAP-0084 (Protocol 30 Bell)",
    "routerLiveOnChain": true,
    "routerLiveUntilLedger": 2500000,
    "routerExplorerUrl": "https://stellar.expert/explorer/testnet/contract/CCNCWOFBLTFJALKCOLFWH2QHHQL7XH7FOVXQ7HGDWCE4L7WKZRUN3ATO"
  },
  "policyContract": {
    "contractId": "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L",
    "explorerUrl": "https://stellar.expert/explorer/testnet/contract/CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L"
  },
  "demoAccount": {
    "publicKey": "G...",
    "fundedViaFriendbot": true,
    "friendbotTxHash": "<64-hex-hash>",
    "explorerAccountUrl": "https://stellar.expert/explorer/testnet/account/G...",
    "explorerTxUrl": "https://stellar.expert/explorer/testnet/tx/<64-hex-hash>"
  }
}
```

---

## 2. Messaging Webhooks

All three messaging webhooks verify authenticity synchronously, acknowledge `200` immediately, and process conversational turns asynchronously inside Next.js `after()` (up to `maxDuration = 60` seconds).

### `POST /api/telegram`

Receives Telegram Bot API updates (`message` in private chats and `callback_query` inline button taps). Group chats and non-text updates are ignored safely. Supports `/start <token>` account-linking handshakes.

- **Auth:** `X-Telegram-Bot-Api-Secret-Token` header verified in constant time against `TELEGRAM_WEBHOOK_SECRET` (fails closed when unset).
- **Request Body:** Standard Telegram `Update` JSON (`update_id`, `message?`, `callback_query?`).
- **Status Codes:**
  - `200 OK` — `{ "ok": true }`
  - `400 Bad Request` — `{ "error": "Invalid JSON" }`
  - `401 Unauthorized` — `{ "error": "Invalid secret" }` (also triggers `webhook_signature_failed` alert).

---

### `POST /api/whatsapp`

Twilio WhatsApp inbound webhook.

- **Auth:** `X-Twilio-Signature` validated via `twilio.validateRequest` using `TWILIO_AUTH_TOKEN` against candidate URLs (live request URL, `x-forwarded-proto`/`x-forwarded-host`, and `TWILIO_WEBHOOK_URL`). Bypassed only when `WHATSAPP_ALLOW_UNSIGNED` is enabled outside production.
- **Request Body:** `application/x-www-form-urlencoded` (`From`, `To`, `Body`, `MessageSid`, `NumMedia`, `ProfileName?`, `ButtonText?`).
- **Status Codes:**
  - `200 OK` — `text/xml`: `<?xml version="1.0" encoding="UTF-8"?><Response></Response>`
  - `403 Forbidden` — `{ "error": "Invalid signature" }`

---

### `GET /api/whatsapp/meta`

Meta WhatsApp Cloud API webhook verification handshake.

- **Auth:** Query parameters `hub.mode=subscribe`, `hub.verify_token` matching `META_WHATSAPP_VERIFY_TOKEN`, and `hub.challenge`.
- **Status Codes:**
  - `200 OK` — `text/plain` echoing `hub.challenge`.
  - `403 Forbidden` — `{ "error": "Forbidden" }`
  - `500 Internal Server Error` — `{ "error": "Server is missing META_WHATSAPP_VERIFY_TOKEN" }`

### `POST /api/whatsapp/meta`

Meta WhatsApp Cloud API inbound webhook for `text` and `interactive` (`button_reply` / `list_reply`) messages. Delivery/read status events are acknowledged silently.

- **Auth:** `X-Hub-Signature-256: sha256=<hmac>` verified in constant time over the raw request body using `META_WHATSAPP_APP_SECRET`.
- **Request Body:** Standard Meta WhatsApp webhook JSON (`object`, `entry[].changes[].value.messages[]`).
- **Status Codes:**
  - `200 OK` — Empty body.
  - `400 Bad Request` — `{ "error": "Invalid JSON" }`
  - `403 Forbidden` — `{ "error": "Invalid signature" }`

---

## 3. Out-of-Band Send Confirmation (`/api/confirm/*`)

Outbound transfers never execute from chat text alone. Each send creates a single-use, 5-minute `tella_pending_send` token consumed by the confirmation endpoints below.

### `POST /api/confirm/pin/setup`

Lazily sets a 4-8 digit PIN during a user's first send confirmation. Refused (`409`) if the account already has *any* confirmation factor (PIN or passkey).

- **Auth:** Valid, unexpired `tella_pending_send` `token`.
- **Request Body:**
```json
{ "token": "<confirm-token>", "pin": "1234" }
```
- **Status Codes:**
  - `200 OK` — `{ "ok": true }`
  - `400 Bad Request` — `{ "error": "Missing token or pin" }` or `{ "error": "PIN must be 4–8 digits" }`
  - `404 Not Found` — `{ "error": "Confirmation link is invalid or expired" }`
  - `409 Conflict` — `{ "error": "This account already has a confirmation method set up." }`

---

### `POST /api/confirm/pin/verify`

Verifies the user's scrypt-hashed PIN (rate-limited via `tella_auth_attempts`) and executes or holds the pending USDC transfer, then sends the chat receipt.

- **Auth:** Valid `token` + user PIN.
- **Request Body:**
```json
{ "token": "<confirm-token>", "pin": "1234" }
```
- **Status Codes:**
  - `200 OK` — `{ "ok": true, "transactionId": "<uuid>", "amount": "5.00", "token": "USDC", "recipientLabel": "@alice" }`
  - `400 Bad Request` — `{ "error": "Missing token or pin" }`
  - `401 Unauthorized` — `{ "error": "Incorrect PIN" }`
  - `404 Not Found` — `{ "error": "Confirmation link is invalid or expired" }`
  - `409 Conflict` — `{ "error": "No PIN set" }` or send execution conflict (`{ "ok": false, "reason": "<reason>", "error": "<message>" }`)
  - `429 Too Many Requests` — `{ "error": "Too many attempts...", "retryAfter": 900 }` (with `Retry-After` header)
  - `422` / `500` — Transfer limit, hold, or execution failure (`{ "ok": false, "reason": "<reason>", "error": "<message>" }`).

---

### `POST /api/confirm/webauthn/register/options`

Begins first-time WebAuthn passkey enrollment tied to an active confirm token. Refused (`409`) if any factor already exists.

- **Auth:** Valid `token`.
- **Request Body:** `{ "token": "<confirm-token>" }`
- **Status Codes:**
  - `200 OK` — `PublicKeyCredentialCreationOptionsJSON` (`@simplewebauthn/server`).
  - `400 Bad Request` — `{ "error": "Missing token" }`
  - `404 Not Found` — `{ "error": "Confirmation link is invalid or expired" }`
  - `409 Conflict` — `{ "error": "This account already has a confirmation method set up." }`

---

### `POST /api/confirm/webauthn/register/verify`

Verifies the WebAuthn registration attestation, persists the passkey credential, notifies the user in chat, and executes the pending USDC transfer in one gesture.

- **Auth:** Valid `token` + WebAuthn `RegistrationResponseJSON`.
- **Request Body:**
```json
{ "token": "<confirm-token>", "response": { /* RegistrationResponseJSON */ } }
```
- **Status Codes:**
  - `200 OK` — `{ "ok": true, "transactionId": "<uuid>", "amount": "5.00" }`
  - `400 Bad Request` — Missing fields, expired challenge, or invalid attestation.
  - `401 Unauthorized` — `{ "error": "Passkey verification failed." }`
  - `404 Not Found` — `{ "error": "Confirmation link is invalid or expired" }`
  - `409 Conflict` — Account already has a factor, or send execution failure (`{ "ok": false, "reason": "<reason>", "error": "<message>" }`).

---

### `POST /api/confirm/webauthn/authenticate/options`

Starts a WebAuthn passkey assertion ceremony for a returning user.

- **Auth:** Valid `token`.
- **Request Body:** `{ "token": "<confirm-token>" }`
- **Status Codes:**
  - `200 OK` — `PublicKeyCredentialRequestOptionsJSON`.
  - `400 Bad Request` — `{ "error": "Missing token" }`
  - `404 Not Found` — `{ "error": "Confirmation link is invalid or expired" }`

---

### `POST /api/confirm/webauthn/authenticate/verify`

Verifies the WebAuthn assertion (rate-limited via `tella_auth_attempts`), updates the credential signature counter, and executes the pending USDC transfer.

- **Auth:** Valid `token` + WebAuthn `AuthenticationResponseJSON`.
- **Request Body:**
```json
{ "token": "<confirm-token>", "response": { /* AuthenticationResponseJSON */ } }
```
- **Status Codes:**
  - `200 OK` — `{ "ok": true, "transactionId": "<uuid>", "amount": "5.00" }`
  - `400 Bad Request` — Missing fields, expired challenge, or verification error.
  - `401 Unauthorized` — `{ "error": "Passkey verification failed." }`
  - `404 Not Found` — Invalid/expired token or unrecognized passkey credential ID.
  - `429 Too Many Requests` — `{ "error": "Too many attempts...", "retryAfter": 900 }` (with `Retry-After` header).
  - `409` / `422` / `500` — Transfer limit, hold, or execution failure (`{ "ok": false, "reason": "<reason>", "error": "<message>" }`).

---

## 4. Panic Freeze, Security Recovery & Google OAuth

### `POST /api/panic/freeze`

Zero-login emergency freeze endpoint for a user who has lost their phone. Returns an identical `401` for unknown phone numbers and incorrect panic codes to prevent phone-number enumeration.

- **Auth:** E.164 phone number + user's freeze-only panic code (rate-limited per user).
- **Request Body:**
```json
{ "phone": "+2348012345678", "code": "PANIC-CODE" }
```
- **Status Codes:**
  - `200 OK` — `{ "ok": true, "alreadyFrozen": false, "cancelledSends": 1 }` (idempotent: returns `alreadyFrozen: true, cancelledSends: 0` if already frozen).
  - `400 Bad Request` — `{ "error": "Enter your phone number and your panic code." }`
  - `401 Unauthorized` — `{ "error": "That phone number and panic code don't match. Check both and try again." }`
  - `429 Too Many Requests` — `{ "error": "Too many attempts. Try again in <duration>." }`

---

### `POST /api/security/pin/reset`

Sets or replaces the user's PIN using a single-use recovery token (`tella_security_token`), optionally removing enrolled passkeys. Deliberately never unfreezes a frozen account.

- **Auth:** Single-use `token` (consumed atomically before writing the new PIN).
- **Request Body:**
```json
{ "token": "<reset-token>", "pin": "5678", "removePasskeys": false }
```
- **Status Codes:**
  - `200 OK` — `{ "ok": true, "removedPasskeys": 0 }`
  - `400 Bad Request` — Missing fields or PIN not 4-8 digits.
  - `404 Not Found` — Invalid, used, or expired token.
  - `409 Conflict` — Token already consumed by a concurrent request.
  - `500 Internal Server Error` — Failed to persist PIN.

---

### `POST /api/security/unfreeze/options`

Generates WebAuthn authentication options for an active `unfreeze` security token minted after Google OAuth verification.

- **Auth:** Single-use `unfreeze` token.
- **Request Body:** `{ "token": "<unfreeze-token>" }`
- **Status Codes:** `200 OK` (`PublicKeyCredentialRequestOptionsJSON`), `400`, `404`.

---

### `POST /api/security/unfreeze`

Lifts an account freeze after proving a second factor (PIN or WebAuthn assertion) that existed *before* `frozen_at`.

- **Auth:** Single-use `unfreeze` token + pre-freeze `pin` or WebAuthn `assertion`.
- **Request Body:**
```json
{ "token": "<unfreeze-token>", "pin": "1234" }
```
or
```json
{ "token": "<unfreeze-token>", "assertion": { /* AuthenticationResponseJSON */ } }
```
- **Status Codes:**
  - `200 OK` — `{ "ok": true }` (or `{ "ok": true, "alreadyActive": true }` if not frozen).
  - `400 Bad Request` — `{ "error": "Missing token" }`
  - `401 Unauthorized` — `{ "error": "That didn't match. Try again." }`
  - `404 Not Found` — Invalid, used, or expired token.
  - `409 Conflict` — Account has no PIN or passkey predating the freeze.
  - `429 Too Many Requests` — Rate limit exceeded.

---

### `GET /api/auth/google/start` & `GET /api/auth/google/callback`

- `GET /api/auth/google/start?purpose=freeze|unfreeze|link|admin[&token=<link-token>]`: Redirects (`302`) to Google OAuth with signed PKCE state. Returns `400` on invalid `purpose` or missing `token` (when `purpose=link`), `500` if Google OAuth is not configured.
- `GET /api/auth/google/callback?code=...&state=...`: Completes OAuth exchange and redirects (`302`) to `/admin` (setting `HttpOnly` admin cookie for allowlisted `ADMIN_GOOGLE_SUBS`), `/security/unfreeze/<token>`, or `/security/result?r=<status>&n=<count>`.

---

## 5. Scheduled Cron Jobs (`/api/cron/*`)

Invoked on schedule by GitHub Actions (`.github/workflows/cron.yml`) or Vercel Cron (`maxDuration = 300`). All routes fail closed when `CRON_SECRET` is unset or does not match `Authorization: Bearer <CRON_SECRET>`.

### `GET /api/cron/release-holds`

Processes up to 25 matured 24-hour timelocked sends sequentially. Re-verifies account freeze state, send limits, and atomic spend reservation before executing each transfer.

- **Auth:** `Authorization: Bearer <CRON_SECRET>`
- **Status Codes:**
  - `200 OK` — `{ "due": 2, "sent": 1, "cancelled": 1, "failed": 0, "unknown": 0, "skipped": 0 }`
  - `401 Unauthorized` — `{ "error": "Unauthorized" }`
  - `500 Internal Server Error` — `{ "error": "lookup failed" }`

---

### `GET /api/cron/retry-wallets`

Retries sponsored Stellar wallet provisioning for users stuck in `wallet_status = 'failed'` or stale `'pending'`, notifying recovered users in chat and raising `wallet_provisioning_stuck` alerts if any remain unrecovered.

- **Auth:** `Authorization: Bearer <CRON_SECRET>`
- **Status Codes:**
  - `200 OK` — `{ "checked": 3, "recovered": 2, "stillFailing": 1 }` (or `{ "checked": 0, "recovered": 0 }`)
  - `401 Unauthorized` — `{ "error": "Unauthorized" }`
  - `500 Internal Server Error` — `{ "error": "Lookup failed" }`

---

### `GET /api/cron/cleanup`

Purges expired unclaimed `tella_pending_send`, `tella_webauthn_challenges`, `tella_pending_action`, 30-day-old `tella_security_token` and terminal `tella_held_send` rows, 7-day-old dedupe keys, and elapsed `tella_auth_attempts`. Never deletes unresolved `outcome = 'unknown'` sends or active holds.

- **Auth:** `Authorization: Bearer <CRON_SECRET>`
- **Status Codes:**
  - `200 OK` — Map of table names to deleted row counts (or `"error: <message>"` per isolated table):
```json
{
  "pending_sends": 4,
  "webauthn_challenges": 12,
  "pending_actions": 1,
  "security_tokens": 0,
  "processed_notifications": 20,
  "processed_messages": 55,
  "held_sends": 0,
  "auth_attempts": 3
}
```
  - `401 Unauthorized` — `{ "error": "Unauthorized" }`

---

## 6. Internal Payment Worker & Admin APIs

### `GET /api/internal/stellar-payment`

Returns the persisted Horizon/stream cursor so `workers/stellar-stream-worker.ts` (Fly.io) can resume cleanly across restarts.

- **Auth:** `Authorization: Bearer <STELLAR_STREAM_WORKER_SECRET>` (constant-time compare, fails closed).
- **Status Codes:**
  - `200 OK` — `{ "cursor": "now" }` (or last persisted paging token string).
  - `401 Unauthorized` — `{ "error": "Unauthorized" }`

### `POST /api/internal/stellar-payment`

Receives incoming USDC deposits (from Horizon SSE) and `tella-policy` `SendExecuted` / `HoldReleased` events (from Soroban RPC `getEvents`) forwarded by the Fly.io worker. Deduplicates atomically by `operationId`, credits `tella_transactions`, and notifies recipients on their verified channels.

- **Auth:** `Authorization: Bearer <STELLAR_STREAM_WORKER_SECRET>`
- **Request Body (`IncomingPayment`):**
```json
{
  "operationId": "256412345678901248",
  "pagingToken": "256412345678901248",
  "txHash": "4df895f24ab37ca297d3c958b0c3f71877c08ee4b3fb1b94f6556eaf409f442f",
  "from": "GAGV...",
  "to": "GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ",
  "assetType": "credit_alphanum4",
  "assetCode": "USDC",
  "assetIssuer": "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  "amount": "0.50"
}
```
- **Status Codes:**
  - `200 OK` — `{ "received": true }`
  - `400 Bad Request` — `{ "error": "Invalid JSON" }`
  - `401 Unauthorized` — `{ "error": "Unauthorized" }`
  - `500 Internal Server Error` — `{ "error": "Processing failed" }` (cursor is deliberately not advanced so the worker retries).

---

### `GET /api/admin/stats`

Returns operational dashboard statistics for `/admin`.

- **Auth:** Signed `HttpOnly` admin session cookie issued via Google OAuth for a subject in `ADMIN_GOOGLE_SUBS`.
- **Status Codes:**
  - `200 OK` — Aggregated dashboard JSON from `loadDashboard()`.
  - `401 Unauthorized` — `{ "error": "Not signed in" }`
  - `500 Internal Server Error` — `{ "error": "Couldn't load stats" }`
