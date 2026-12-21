# Tella Stellar — Technical Architecture

This document describes the architecture of `tella-cash/S_tella_R`, covering the Next.js conversational backend, the Protocol 27 Stellar Smart Contract (`contracts/tella-policy`), storage/TTL hygiene, authorization invariants, and the path to Stellar Mainnet.

---

## 1. High-Level System Flow

```mermaid
flowchart LR
    U[User on WhatsApp / Telegram] --> W[Next.js Webhooks<br/>/api/whatsapp · /api/telegram]
    W --> A[Intent Router<br/>fast-path + local fallback / sendam-ai]
    A --> DB[(Supabase Postgres<br/>Users, Pending Sends, Holds, RLS)]
    A --> C[Single-Use Confirm Page<br/>/confirm/:token<br/>WebAuthn / PIN]
    C --> EX[lib/sends/execute.ts<br/>Atomic Daily Reservation]
    EX -->|Policy Contract Path| RPC[Stellar RPC<br/>lib/wallet/rpc.ts]
    RPC --> SC[tella-policy Contract<br/>Protocol 27 · wasm32v1-none]
    SC --> SAC[Circle USDC SAC<br/>SEP-41 Token]
    EX -->|Classic Fallback Path| H[Stellar Horizon<br/>lib/wallet/stellar.ts]
    SW[workers/stellar-stream-worker.ts<br/>USDC-filtered SSE] --> INT[/api/internal/stellar-payment]
    INT --> U
```

---

## 2. Smart Contract Architecture (`contracts/tella-policy`)

`TellaPolicyContract` enforces Tella's consumer-protection model directly on-chain over the Circle USDC Stellar Asset Contract (SAC):

### Storage Tiers & TTL Policy
| Tier | Key | Contents | Why This Tier |
|------|-----|----------|---------------|
| `instance()` | `DataKey::Admin` | Admin `Address` | Small immutable global config pinned in `__constructor` |
| `instance()` | `DataKey::Token` | USDC SAC `Address` | Fixed at deploy so callers cannot pass a spoofed token |
| `instance()` | `DataKey::NextHoldId` | `u64` counter | Global monotonic hold ID |
| `persistent()` | `DataKey::Policy(Address)` | `SpendPolicy` | Fine-grained per-owner key (avoids 64 KB instance limit & CAP-63 write contention) |
| `persistent()` | `DataKey::DailySpend(Address)` | `DailySpendWindow` | Per-owner rolling 24h spend ledger |
| `persistent()` | `DataKey::Frozen(Address)` | `bool` | Per-owner panic-freeze flag |
| `persistent()` | `DataKey::Hold(u64)` | `HeldTransfer` | Per-hold timelocked escrow record |

- Every write extends TTL proactively (`threshold = 30 days`, `extend_to = 120 days` at 17,280 ledgers/day).
- **Timelocks never rely on TTL expiry**: `release_hold` checks `env.ledger().timestamp() >= hold.release_at`.

### Authorization Tree & Security Invariants
1. **Atomic Initialization (CAP-0058):** `__constructor(env, admin, token)` runs once at deploy time — zero front-runnable `initialize()`.
2. **Outer-Layer Re-Authorization:** `send_or_hold` calls `owner.require_auth()` at the outer contract boundary *before* invoking `token.transfer(&owner, ...)`, preventing middleware auth-tree replay.
3. **Asymmetric Panic Freeze:**
   - `freeze(owner, caller)` requires `caller.require_auth()` and accepts either `owner` or `policy.guardian`.
   - `unfreeze(owner)` requires `owner.require_auth()` strictly — a guardian can freeze a compromised phone immediately but can never spend or unfreeze.
   - `release_hold(hold_id)` rejects with `Error::AccountFrozen` while the owner is frozen, guaranteeing a panic freeze stops queued large sends on-chain.
   - `cancel_hold(owner, hold_id)` allows `owner` to reclaim escrowed USDC even while frozen.
4. **Checks-Effects-Interactions:** Daily spend, hold creation, hold release, and hold cancellation persist state updates *before* invoking `token_client.transfer(...)`.
5. **Structured Events (CAP-0067):** All state transitions emit `#[contractevent]` structs (`PolicyUpdated`, `AccountFrozenEvent`, `AccountUnfrozenEvent`, `SendExecuted`, `SendHeld`, `HoldReleased`, `HoldCancelled`).

---

## 3. Off-Chain Concurrency & Failure-Mode Discipline

- **Idempotency before broadcast:** Signed Stellar XDR envelopes are persisted to `tella_transactions` before `submitTransaction` so a crash mid-flight retries the exact sequence-numbered envelope instead of double-sending.
- **Definite vs. ambiguous failures:** `isAmbiguousFailure` distinguishes Horizon `TransactionFailedError` (safe to release reservation) from network/5xx timeouts (keeps reservation & raises alert for reconciliation).
- **Atomic daily spend reservation:** `tella_reserve_daily_spend` uses `pg_advisory_xact_lock` to close race conditions across concurrent confirm-link taps.
- **Local contributor loop:** When `SENDAM_AI_BASE_URL` is unset, `lib/sendam-ai/client.ts` routes to `lib/sendam-ai/local-fallback.ts`, enabling full local testing without external private AI credentials.

---

## 4. Roadmap to Stellar Mainnet (Band B/A & SCF Readiness)

1. **Testnet Deployment & E2E Wiring:** Deploy `contracts/tella-policy` to Stellar Testnet via `scripts/deploy-policy-contract.sh`, commit the `C...` ID into `.deployments/testnet.json`, and wire `/confirm/[token]` to invoke `invokePolicySendOrHold`.
2. **Non-Custodial Passkey Smart Accounts:** Migrate from server-encrypted Ed25519 keys (`STELLAR_WALLET_MASTER_KEY_V1`) to `smart-account-kit` (OpenZeppelin context rules + `secp256r1` passkeys) + **OpenZeppelin Relayer** for gasless USDC SAC transfers and sponsored reserves.
3. **RPC Event Indexing:** Replace the Horizon SSE worker with Stellar RPC `getEvents` (or Mercury/Zephyr) scoped to the `tella-policy` contract ID.
4. **Static Analysis & Mainnet Cutover:** Run `cargo scout-audit` + OpenZeppelin Security Detectors + `proptest` invariants, deploy `tella-policy` to Stellar Mainnet, commit `.deployments/mainnet.json`, and launch on a dedicated Stellar production domain.

## CAP-51 Passkey Smart Accounts & OpenZeppelin Relayer

Tella's non-custodial smart-account adapter (`lib/wallet/smart-account.ts`) pairs **CAP-51 `secp256r1` WebAuthn passkeys** with **OpenZeppelin Relayer** (`@openzeppelin/relayer-plugin-channels`, never deprecated Launchtube):

1. `buildCap51AuthChallenge()` encodes a Soroban authorization preimage into a WebAuthn `base64url` challenge so the browser passkey signs a real on-chain authorization entry.
2. `derToCompactSecp256r1()` normalizes the browser's ASN.1 DER P-256 signature into the low-S 64-byte `(r || s)` format required by Stellar's `secp256r1_verify` host function.
3. `submitViaOzRelayer()` submits the signed XDR / Soroban host function + auth entries to `OZ_RELAYER_URL/api/v1/relayers/stellar/transactions` for gasless fee-sponsored execution.

## Contract Snapshots & Stellar Fork Rehearsal

`contracts/tella-policy/test_snapshots/` commits deterministic Soroban test snapshots generated by `cargo test -p tella-policy --lib` so PR diffs surface state, TTL, and event regressions immediately.

To rehearse `tella-policy` against a live Testnet USDC SAC ledger snapshot:

```bash
stellar snapshot create --network testnet --address CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L --output contracts/tella-policy/test_snapshots/testnet_fork.json
cargo test -p tella-policy --lib fork_rehearsal_from_testnet_ledger_snapshot -- --ignored
```
