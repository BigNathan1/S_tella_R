# Tella Stellar CLI Plugin (`stellar tella`)

Tella exposes its Protocol 30 CLI as a `stellar-tella` executable (`bin/stellar-tella.mjs`). Because `stellar-cli` (v30+) discovers plugins by looking for `stellar-<name>` binaries on your `PATH`, installing or linking this package lets you run `stellar tella <command>` directly alongside built-in Stellar CLI commands.

## Prerequisites

- **Node.js** 20+ (22+ recommended)
- **pnpm** (or npm)
- **Stellar CLI** 30+ (`stellar --version`) for `stellar tella ...` plugin invocation

## Installation

### Option 1: Link globally with pnpm (recommended for local development)

From the repository root:

```bash
pnpm install
pnpm link --global
```

Verify that `stellar-tella` is on your `PATH` and discovered by `stellar-cli`:

```bash
stellar-tella --version
stellar plugin ls
stellar tella --help
```

### Option 2: Link or install globally with npm

```bash
npm link
# or
npm install -g .
```

### Option 3: Run without global installation

You can invoke the CLI directly from the repository at any time:

```bash
pnpm tella --help
# or directly via the executable entrypoint
./bin/stellar-tella.mjs --help
```

## Usage

```bash
stellar tella <command> [options]
```

### Commands

#### `stellar tella status`

Checks live Mainnet and Testnet Protocol 30 Soroban RPC health, latest ledger, protocol version, contract IDs (`tella-policy`, `tella-deposit-router`, Circle USDC SAC), and SEP-55 WASM hashes.

```bash
stellar tella status
```

#### `stellar tella muxed`

Derives a deterministic Protocol 30 CAP-0084 muxed-contract (`W...`) deposit address for any Telegram handle, WhatsApp number, or custom user identifier.

```bash
stellar tella muxed --user @alice
stellar tella muxed --user tg:1162690160 --network testnet
stellar tella muxed -u @alice --network mainnet
```

#### `stellar tella policy`

Simulates read-only `get_policy` and `is_frozen` calls against `TellaPolicyContract` for a given Stellar `G...` account.

```bash
stellar tella policy --owner GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ --network mainnet
```

#### `stellar tella send`

Builds and verifies a policy-guarded (`send_or_hold`) or muxed-router (`deposit`) USDC transfer quote. Supports `@handle` identifiers, `G...` Ed25519 accounts, and `W...` CAP-0084 muxed contract addresses.

```bash
stellar tella send --to @alice --usdc 5 --dry-run
stellar tella send --to @alice --usdc 12.50 --dry-run --network mainnet
stellar tella send --to GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ --usdc 10 --dry-run
```

### Global Options

| Option | Description |
| --- | --- |
| `-h`, `--help` | Show CLI or subcommand help (`stellar tella send --help`) |
| `-V`, `--version` | Print the `stellar-tella` plugin version |
| `--network <testnet\|mainnet>` | Override the target Stellar network (`public` is accepted as an alias for `mainnet`) |

Both `--flag value` and `--flag=value` syntax are supported.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `STELLAR_NETWORK` | `TESTNET` | Default network when `--network` is not passed (`PUBLIC` or `TESTNET`) |
| `STELLAR_RPC_URL` | `https://mainnet.sorobanrpc.com` | Mainnet Soroban RPC endpoint |
| `STELLAR_TESTNET_RPC_URL` | `https://soroban-testnet.stellar.org` | Testnet Soroban RPC endpoint |
| `TELLA_CLI_SECRET` | _(unset)_ | Optional signing secret; when unset, `send` stays in dry-run mode |

## Uninstalling

```bash
pnpm unlink --global tella
# or, if installed with npm:
npm unlink -g tella
```

## Troubleshooting

- **`stellar: no such subcommand: tella`**: Ensure your pnpm or npm global bin directory is in your shell `PATH` (`pnpm bin -g` or `npm prefix -g`), then verify `which stellar-tella` resolves.
- **Permission denied on `./bin/stellar-tella.mjs`**: Run `chmod +x bin/stellar-tella.mjs`.
- **Missing `tsx` dependency**: Run `pnpm install` inside the cloned `S_tella_R` repository so the bundled `tsx` runtime is present.
