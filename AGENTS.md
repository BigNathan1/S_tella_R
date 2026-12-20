# AGENTS.md — Tella Stellar (`tella-cash/S_tella_R`)

> Judge-first & AI-agent-first guide to running, verifying, and inspecting Tella Stellar in one command.

## What This Repo Is

**Tella Stellar** is a production WhatsApp & Telegram **Stellar Mainnet USDC** wallet with:
- **Zero-XLM sponsored onboarding** (Fee-Bump + Sponsored Reserves + automatic USDC trustline)
- **Protocol 30 Soroban smart contracts** (`soroban-sdk 30.0.0`, `wasm32v1-none` ≤ 128 KB, SEP-46/SEP-55 `contractmeta!`):
  - `contracts/tella-policy` — On-chain spend caps, rolling 24h limits, timelocked large-send escrow, asymmetric guardian panic-freeze, and **CAP-71 bounded delegated agent spending policies** (`authorize_delegate`, `revoke_delegate`, `delegated_send`)
  - `contracts/tella-deposit-router` — **Protocol 30 ("Bell") CAP-0084 Muxed-Contract Deposit Router** ("one contract, a million deposit addresses") giving every Telegram/WhatsApp user a deterministic zero-reserve `W...` deposit address
- **WebAuthn Passkey (CAP-0051) + PIN confirmation** and **Varial (Freighter) / MetaMask Stellar** wallet kit adapter on `/demo`
- **Live Mainnet infra**: Next.js 16 on Vercel (`https://s-tella-r.vercel.app`), Telegram bot (`@TellaStellarBot`), Fly.io dual-stream indexer (`workers/stellar-stream-worker.ts`), and Supabase Postgres

## One-Command Verification

```bash
pnpm verify:all
```

This single command runs:
1. Next.js route typegen (`next typegen`) + TypeScript strict check (`tsc --noEmit`)
2. ESLint (`pnpm lint`)
3. Full TypeScript unit test suite (`pnpm test`, including CAP-0084 muxed `W...` round-trip tests)
4. Deployment manifest & StrKey verification (`scripts/verify-deployments.ts`)
5. Rust Clippy with `-D warnings` across both Protocol 30 contracts (`cargo clippy --workspace --lib -- -D warnings`)
6. Rust Soroban unit & property-based tests (`cargo test --workspace --lib`)

## Terminal CLI & Stellar CLI Plugin (`stellar tella` / `pnpm tella`)

`package.json` exposes a `stellar-tella` binary (`bin/stellar-tella.mjs`) so `stellar-cli` 30+ automatically discovers it as an official plugin (`stellar tella <command>`).

```bash
# Link the plugin globally on your PATH (once)
pnpm link --global      # or: npm link

# Invoke directly via stellar-cli 30+
stellar tella status                              # Live Mainnet/Testnet RPC + contract + SEP-55 status
stellar tella muxed --user @alice                 # Derive deterministic Protocol 30 W... deposit address
stellar tella policy --owner <G...>               # Inspect on-chain tella-policy state & freeze status
stellar tella send --to @alice --usdc 5 --dry-run # Simulate a policy-guarded transfer

# Or run from the repo without global installation
pnpm tella status
pnpm tella muxed --user @alice
pnpm tella policy --owner <G...>
pnpm tella send --to @alice --usdc 5 --dry-run
```

See [docs/CLI_PLUGIN.md](docs/CLI_PLUGIN.md) for installation, PATH setup, environment variables, and troubleshooting.

## Live Production & Sandbox Endpoints

| Resource | URL / ID |
|---|---|
| Live Web App | `https://s-tella-r.vercel.app` |
| Interactive Protocol 30 Judge Demo | `https://s-tella-r.vercel.app/demo` |
| Live RPC + SEP-55 Health JSON | `https://s-tella-r.vercel.app/api/health/stellar` |
| Telegram Bot (Live Mainnet) | `https://t.me/TellaStellarBot` |
| Mainnet `tella-policy` Contract | `CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5` |
| Testnet `tella-policy` Contract | `CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L` |
| Testnet `tella-deposit-router` (CAP-0084) | `CCNCWOFBLTFJALKCOLFWH2QHHQL7XH7FOVXQ7HGDWCE4L7WKZRUN3ATO` |
| Circle USDC SAC (Mainnet) | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` |
| Verified Live Mainnet User Wallet | `GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ` |

## Repository Map

- `contracts/tella-policy/src/lib.rs` — Protocol 30 spend policy, timelock escrow, panic-freeze, and CAP-71 delegated signer contract
- `contracts/tella-deposit-router/src/lib.rs` — Protocol 30 CAP-0084 muxed-contract (`W...`) deposit router
- `lib/wallet/muxed-deposit.ts` — Deterministic 64-bit `muxed_id` derivation + CAP-0084 `W...` StrKey encoder/decoder
- `lib/wallet/wallets-kit.ts` — Varial (Freighter), MetaMask Stellar Snap, LOBSTR, and Seedless Passkey (CAP-0051) connector
- `lib/wallet/policy-contract.ts` — Typed Stellar RPC client for `tella-policy`
- `app/demo/` — 15-second interactive judge sandbox (muxed `W...` generator, wallet connect, seedless passkey gasless demo)
- `app/api/demo/testnet-sandbox/route.ts` — Gasless Testnet sandbox endpoint for `/demo`
- `app/api/health/stellar/route.ts` — Live RPC + contract + SEP-55 Verified Source metadata
- `bin/stellar-tella.mjs` — Executable Stellar CLI plugin entrypoint (`stellar-tella`)
- `scripts/tella-cli.ts` — Terminal CLI & plugin implementation (`stellar tella` / `pnpm tella`)
- `docs/CLI_PLUGIN.md` — Stellar CLI plugin installation and usage guide
- `workers/stellar-stream-worker.ts` — Fly.io background worker streaming Soroban events + Horizon USDC deposits
- `.deployments/mainnet.json` & `.deployments/testnet.json` — Committed on-chain deployment manifests

## Security & Contribution Rules

- **Never** commit secrets (`S...`, `sb_secret_...`, `FlyV1`).
- **Never** add AI `Co-Authored-By` trailers to commits (see `CONTRIBUTING.md`).
- All Soroban contracts must compile to `wasm32v1-none` ≤ 128 KB (`131,072` bytes), pass `cargo clippy --workspace --lib -- -D warnings`, contain zero `unsafe` blocks, and enforce outer-layer `require_auth()` before nested SAC token transfers.
