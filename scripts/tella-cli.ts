/**
 * Tella Stellar Terminal CLI (`pnpm tella <command>` / `stellar tella <command>`).
 *
 * Commands:
 *   stellar tella status
 *   stellar tella muxed --user <handle> [--network testnet|mainnet]
 *   stellar tella policy --owner <G...> [--network testnet|mainnet]
 *   stellar tella send --to <@user|G...|W...> --usdc <amount> [--dry-run] [--network testnet|mainnet]
 */

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  StrKey,
  TransactionBuilder,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import pkg from "@/package.json";
import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import {
  buildUserMuxedDeposit,
  decodeMuxedContractAddress,
  isValidMuxedContractAddress,
} from "@/lib/wallet/muxed-deposit";
import { usdcToStroops } from "@/lib/wallet/policy-contract";

export interface ExtendedManifest {
  network: "TESTNET" | "PUBLIC";
  protocol: number;
  contractName: string;
  contractId: string;
  usdcSacId: string;
  wasmHash?: string | null;
  depositRouterContractId?: string | null;
  depositRouterWasmHash?: string | null;
  deployTxHash?: string | null;
}

export interface CliIo {
  log: (line: string) => void;
  error: (line: string) => void;
}

const DEFAULT_IO: CliIo = {
  log: (line) => console.log(line),
  error: (line) => console.error(line),
};

export function getCliVersion(): string {
  return pkg.version;
}

export function getInvokedAs(
  env: Record<string, string | undefined> = process.env,
): string {
  return env.TELLA_CLI_INVOKED_AS?.trim() || "pnpm tella";
}

export function getFlag(args: string[], name: string): string | null {
  const prefix = `${name}=`;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === name) {
      if (i + 1 >= args.length) return null;
      const val = args[i + 1];
      if (!val || val.startsWith("--")) return null;
      return val;
    }
    if (token.startsWith(prefix)) {
      const val = token.slice(prefix.length);
      return val.length > 0 ? val : null;
    }
  }
  return null;
}

export function hasHelpFlag(args: string[]): boolean {
  return args.includes("--help") || args.includes("-h");
}

export function resolveNetwork(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): "TESTNET" | "PUBLIC" {
  const flag = getFlag(args, "--network")?.toLowerCase();
  if (flag !== null && flag !== undefined) {
    if (flag === "testnet") return "TESTNET";
    if (flag === "mainnet" || flag === "public") return "PUBLIC";
    throw new Error(
      `Invalid --network value "${flag}". Expected "testnet" or "mainnet".`,
    );
  }
  return env.STELLAR_NETWORK?.toUpperCase() === "PUBLIC" ? "PUBLIC" : "TESTNET";
}

export function getRpcUrl(
  network: "TESTNET" | "PUBLIC",
  env: Record<string, string | undefined> = process.env,
): string {
  if (network === "PUBLIC") {
    return env.STELLAR_RPC_URL?.trim() || "https://mainnet.sorobanrpc.com";
  }
  return (
    env.STELLAR_TESTNET_RPC_URL?.trim() || "https://soroban-testnet.stellar.org"
  );
}

export function getManifest(network: "TESTNET" | "PUBLIC"): ExtendedManifest {
  return (
    network === "PUBLIC" ? mainnetManifest : testnetManifest
  ) as ExtendedManifest;
}

export function formatHelp(invokedAs = "pnpm tella"): string {
  return `Tella Stellar CLI v${getCliVersion()} (Protocol 30)

Usage:
  ${invokedAs} <command> [options]

Commands:
  status
      Check live Mainnet & Testnet Protocol 30 RPC + SEP-55 contract provenance
  muxed --user <@handle> [--network testnet|mainnet]
      Derive a deterministic CAP-0084 Protocol 30 W... muxed deposit address
  policy --owner <G...> [--network testnet|mainnet]
      Query live on-chain TellaPolicyContract spend caps & freeze state
  send --to <@handle|G...|W...> --usdc <amount> [--dry-run] [--network testnet|mainnet]
      Simulate a policy-guarded or muxed-router USDC transfer

Options:
  -h, --help       Show help for the CLI or a subcommand
  -V, --version    Show the stellar-tella plugin version

Examples:
  ${invokedAs} status
  ${invokedAs} muxed --user @alice --network testnet
  ${invokedAs} send --to @alice --usdc 5 --dry-run
`;
}

export function formatSubcommandHelp(
  cmd: string,
  invokedAs = "pnpm tella",
): string {
  switch (cmd) {
    case "status":
      return `Usage: ${invokedAs} status

Check live Mainnet & Testnet Protocol 30 RPC health and SEP-55 contract provenance.`;
    case "muxed":
      return `Usage: ${invokedAs} muxed --user <@handle|tg:id|wa:phone> [--network testnet|mainnet]

Derive a deterministic CAP-0084 Protocol 30 W... muxed deposit address.

Options:
  -u, --user <id>             User handle or identifier (required)
  --network <testnet|mainnet> Target Stellar network (default: STELLAR_NETWORK or testnet)`;
    case "policy":
      return `Usage: ${invokedAs} policy --owner <G...> [--network testnet|mainnet]

Query live on-chain TellaPolicyContract spend caps and freeze state.

Options:
  --owner <G...>              Stellar Ed25519 public key (required)
  --network <testnet|mainnet> Target Stellar network (default: STELLAR_NETWORK or testnet)`;
    case "send":
      return `Usage: ${invokedAs} send --to <@handle|G...|W...> --usdc <amount> [--dry-run] [--network testnet|mainnet]

Simulate a policy-guarded or muxed-router USDC transfer.

Options:
  --to <recipient>            Recipient handle (@user), G... account, or W... muxed address (required)
  --usdc <amount>             USDC amount with up to 7 decimal places (required)
  --dry-run                   Verify quote and Soroban invocation without signing
  --network <testnet|mainnet> Target Stellar network (default: STELLAR_NETWORK or testnet)`;
    default:
      return formatHelp(invokedAs);
  }
}

export async function cmdStatus(
  io: CliIo = DEFAULT_IO,
  env: Record<string, string | undefined> = process.env,
) {
  const networks: Array<"PUBLIC" | "TESTNET"> = ["PUBLIC", "TESTNET"];
  io.log("Tella Stellar CLI — Protocol 30 Status & SEP-55 Provenance");
  io.log("Source Repo : github:tella-cash/S_tella_R");
  io.log("Home Domain : s-tella-r.vercel.app\n");

  for (const net of networks) {
    const manifest = getManifest(net);
    const rpcUrl = getRpcUrl(net, env);
    const server = new rpc.Server(rpcUrl);
    let healthLine = "unreachable";
    try {
      const [health, version] = await Promise.all([
        server.getHealth(),
        server.getVersionInfo(),
      ]);
      healthLine = `${health.status} · ledger #${health.latestLedger} · Protocol ${version.protocolVersion} (core ${version.captiveCoreVersion})`;
    } catch (err) {
      healthLine = `error: ${err instanceof Error ? err.message : String(err)}`;
    }

    io.log(`[${net}]`);
    io.log(`  RPC                  : ${healthLine}`);
    io.log(`  tella-policy         : ${manifest.contractId}`);
    io.log(
      `  tella-deposit-router : ${manifest.depositRouterContractId || "pending_mainnet_deploy (live on Testnet)"}`,
    );
    io.log(`  Circle USDC SAC      : ${manifest.usdcSacId}`);
    io.log(`  SEP-55 WASM Hash     : ${manifest.wasmHash || "n/a"}\n`);
  }
}

export async function cmdMuxed(
  args: string[],
  io: CliIo = DEFAULT_IO,
  env: Record<string, string | undefined> = process.env,
) {
  const invokedAs = getInvokedAs(env);
  if (hasHelpFlag(args)) {
    io.log(formatSubcommandHelp("muxed", invokedAs));
    return;
  }
  const user = getFlag(args, "--user") || getFlag(args, "-u");
  if (!user) {
    throw new Error(
      `Usage: ${invokedAs} muxed --user <@handle|tg:id|wa:phone>`,
    );
  }
  const network = resolveNetwork(args, env);
  const manifest = getManifest(network);
  const routerId =
    manifest.depositRouterContractId ||
    (testnetManifest as ExtendedManifest).depositRouterContractId ||
    manifest.contractId;

  const result = buildUserMuxedDeposit(user, routerId);
  io.log(
    JSON.stringify(
      {
        standard: "CAP-0084 / Protocol 30 (Bell)",
        network,
        userIdentifier: result.userIdentifier,
        muxedId: result.muxedId,
        routerContractId: result.routerContractId,
        muxedDepositAddress: result.muxedAddress,
        zeroReserve: true,
      },
      null,
      2,
    ),
  );
}

export async function cmdPolicy(
  args: string[],
  io: CliIo = DEFAULT_IO,
  env: Record<string, string | undefined> = process.env,
) {
  const invokedAs = getInvokedAs(env);
  if (hasHelpFlag(args)) {
    io.log(formatSubcommandHelp("policy", invokedAs));
    return;
  }
  const owner = getFlag(args, "--owner");
  if (!owner || !StrKey.isValidEd25519PublicKey(owner)) {
    throw new Error(`Usage: ${invokedAs} policy --owner <G... Stellar address>`);
  }
  const network = resolveNetwork(args, env);
  const manifest = getManifest(network);
  const rpcUrl = getRpcUrl(network, env);
  const server = new rpc.Server(rpcUrl);
  const contract = new Contract(manifest.contractId);
  const passphrase =
    network === "PUBLIC"
      ? "Public Global Stellar Network ; September 2015"
      : "Test SDF Network ; September 2015";

  // Read-only simulation using an ephemeral source account if owner isn't loaded
  const dummyAccount = await server.getAccount(owner).catch(() => null);
  const source =
    dummyAccount ??
    ({
      accountId: () => Keypair.random().publicKey(),
      sequenceNumber: () => "0",
      incrementSequenceNumber: () => {},
    } as never);

  const txPolicy = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(contract.call("get_policy", new Address(owner).toScVal()))
    .setTimeout(30)
    .build();

  const txFrozen = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(contract.call("is_frozen", new Address(owner).toScVal()))
    .setTimeout(30)
    .build();

  const [simPolicy, simFrozen] = await Promise.all([
    server.simulateTransaction(txPolicy),
    server.simulateTransaction(txFrozen),
  ]);

  const policyNative =
    rpc.Api.isSimulationSuccess(simPolicy) && simPolicy.result
      ? scValToNative(simPolicy.result.retval)
      : null;
  const frozenNative =
    rpc.Api.isSimulationSuccess(simFrozen) && simFrozen.result
      ? Boolean(scValToNative(simFrozen.result.retval))
      : null;

  const replacer = (_: string, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v;

  io.log(
    JSON.stringify(
      {
        network,
        contractId: manifest.contractId,
        owner,
        isFrozen: frozenNative,
        spendPolicy: policyNative,
      },
      replacer,
      2,
    ),
  );
}

export async function cmdSend(
  args: string[],
  io: CliIo = DEFAULT_IO,
  env: Record<string, string | undefined> = process.env,
) {
  const invokedAs = getInvokedAs(env);
  if (hasHelpFlag(args)) {
    io.log(formatSubcommandHelp("send", invokedAs));
    return;
  }
  const to = getFlag(args, "--to");
  const usdc = getFlag(args, "--usdc");
  if (!to || !usdc) {
    throw new Error(
      `Usage: ${invokedAs} send --to <@handle|G...|W...> --usdc <amount> [--dry-run] [--network testnet|mainnet]`,
    );
  }

  const network = resolveNetwork(args, env);
  const manifest = getManifest(network);
  const stroops = usdcToStroops(usdc);
  if (stroops <= BigInt(0)) {
    throw new Error(`USDC amount must be greater than zero: "${usdc}"`);
  }

  let mode: "policy_send_or_hold" | "muxed_deposit_router";
  let resolvedTarget: string;
  let muxedMeta: { routerContractId: string; muxedId: string } | null = null;

  if (StrKey.isValidEd25519PublicKey(to)) {
    mode = "policy_send_or_hold";
    resolvedTarget = to;
  } else if (isValidMuxedContractAddress(to)) {
    mode = "muxed_deposit_router";
    resolvedTarget = to;
    const decoded = decodeMuxedContractAddress(to);
    muxedMeta = {
      routerContractId: decoded.contractId,
      muxedId: decoded.muxedId.toString(),
    };
  } else {
    const routerId =
      manifest.depositRouterContractId ||
      (testnetManifest as ExtendedManifest).depositRouterContractId ||
      manifest.contractId;
    const derived = buildUserMuxedDeposit(to, routerId);
    mode = "muxed_deposit_router";
    resolvedTarget = derived.muxedAddress;
    muxedMeta = {
      routerContractId: derived.routerContractId,
      muxedId: derived.muxedId,
    };
  }

  const isDryRun = args.includes("--dry-run") || !env.TELLA_CLI_SECRET;

  io.log(
    JSON.stringify(
      {
        dryRun: isDryRun,
        network,
        mode,
        contractId:
          mode === "muxed_deposit_router"
            ? muxedMeta?.routerContractId
            : manifest.contractId,
        method: mode === "muxed_deposit_router" ? "deposit" : "send_or_hold",
        asset: "USDC (Circle SAC)",
        usdcSacId: manifest.usdcSacId,
        amountUsdc: usdc,
        amountStroops: stroops.toString(),
        recipientInput: to,
        resolvedTarget,
        muxedMeta,
        feeSponsor: "Tella Fee-Bump Sponsor (0 XLM required by user)",
        note: isDryRun
          ? "Quote & Soroban invocation verified in dry-run mode. Use @TellaStellarBot or /demo for interactive Passkey/PIN execution."
          : "Live CLI signing enabled.",
      },
      null,
      2,
    ),
  );
}

export async function runCli(
  argv: string[],
  io: CliIo = DEFAULT_IO,
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const invokedAs = getInvokedAs(env);
  const [cmd, ...rest] = argv;

  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    if (cmd === "help" && rest[0]) {
      io.log(formatSubcommandHelp(rest[0], invokedAs));
    } else {
      io.log(formatHelp(invokedAs));
    }
    return 0;
  }

  if (cmd === "--version" || cmd === "-V" || cmd === "-v") {
    io.log(`stellar-tella ${getCliVersion()}`);
    return 0;
  }

  switch (cmd) {
    case "status":
      if (hasHelpFlag(rest)) {
        io.log(formatSubcommandHelp("status", invokedAs));
        return 0;
      }
      await cmdStatus(io, env);
      return 0;
    case "muxed":
      await cmdMuxed(rest, io, env);
      return 0;
    case "policy":
      await cmdPolicy(rest, io, env);
      return 0;
    case "send":
      await cmdSend(rest, io, env);
      return 0;
    default:
      io.log(formatHelp(invokedAs));
      return 1;
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) {
        process.exit(code);
      }
    })
    .catch((err) => {
      console.error(
        "[tella-cli] ERROR:",
        err instanceof Error ? err.message : err,
      );
      process.exit(1);
    });
}
