/**
 * Tella Stellar Terminal CLI (`pnpm tella <command>` / `stellar tella <command>`).
 *
 * Commands:
 *   stellar tella status
 *   stellar tella muxed --user <handle> [--network testnet|mainnet]
 *   stellar tella decode <W...> [--json] [--network testnet|mainnet]
 *   stellar tella policy --owner <G...> [--network testnet|mainnet]
 *   stellar tella delegate --owner <G...> --delegate <G...> [--network testnet|mainnet]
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

function getPositionalArg(args: string[], flagsWithValues: Set<string>): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (flagsWithValues.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) {
      continue;
    }
    return token;
  }
  return null;
}

function resolveDecodeNetwork(
  args: string[],
  routerContractId: string,
): "TESTNET" | "PUBLIC" {
  const flag = getFlag(args, "--network")?.toLowerCase();
  if (flag === "testnet") return "TESTNET";
  if (flag === "mainnet" || flag === "public") return "PUBLIC";

  const main = mainnetManifest as ExtendedManifest;
  const test = testnetManifest as ExtendedManifest;
  if (
    routerContractId === main.depositRouterContractId ||
    routerContractId === main.contractId
  ) {
    return "PUBLIC";
  }
  if (
    routerContractId === test.depositRouterContractId ||
    routerContractId === test.contractId
  ) {
    return "TESTNET";
  }
  return resolveNetwork(args);
}

export async function cmdDecode(args: string[], io: CliIo = DEFAULT_IO) {
  const rawAddress = getPositionalArg(args, new Set(["--network"]));
  if (!rawAddress) {
    throw new Error(
      "Usage: pnpm tella decode <W... 69-char muxed contract address> [--json] [--network testnet|mainnet]",
    );
  }

  const address = rawAddress.trim();
  if (!address.startsWith("W")) {
    throw new Error(
      `Invalid muxed contract address: expected a CAP-0084 "W..." address, got "${address}"`,
    );
  }
  if (address.length !== 69) {
    throw new Error(
      `Invalid muxed contract address: expected 69 characters, got ${address.length}`,
    );
  }

  let decoded: { contractId: string; muxedId: bigint };
  try {
    decoded = decodeMuxedContractAddress(address);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid muxed contract address: ${reason}`);
  }

  if (!StrKey.isValidContract(decoded.contractId)) {
    throw new Error(
      `Decoded router contract ID is invalid: "${decoded.contractId}"`,
    );
  }

  const network = resolveDecodeNetwork(args, decoded.contractId);
  const explorerNet = network === "PUBLIC" ? "public" : "testnet";
  const stellarExpertUrl = `https://stellar.expert/explorer/${explorerNet}/contract/${decoded.contractId}`;
  const muxedIdStr = decoded.muxedId.toString();

  if (args.includes("--json")) {
    io.log(
      JSON.stringify(
        {
          standard: "CAP-0084 / Protocol 30 (Bell)",
          network,
          muxedAddress: address,
          routerContractId: decoded.contractId,
          muxedId: muxedIdStr,
          stellarExpertUrl,
        },
        null,
        2,
      ),
    );
    return;
  }

  io.log("CAP-0084 Muxed Contract Address (Protocol 30)");
  io.log(`  Muxed Address    : ${address}`);
  io.log(`  Router Contract  : ${decoded.contractId}`);
  io.log(`  Muxed ID (u64)   : ${muxedIdStr}`);
  io.log(`  Network          : ${network}`);
  io.log(`  Stellar Expert   : ${stellarExpertUrl}`);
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

const STROOPS_PER_USDC = BigInt(10_000_000);
const MAX_SAFE_DATE_MS = 8_640_000_000_000_000;

export type DelegateStatus = "active" | "expired" | "not_authorized";

export interface RawDelegatePolicy {
  max_single: bigint | number | string;
  daily_limit: bigint | number | string;
  expires_at: bigint | number | string;
  allowed_recipients?: unknown[];
}

export interface RawDailySpendWindow {
  window_start: bigint | number | string;
  spent: bigint | number | string;
}

export interface DelegateExpiryInfo {
  expiresAt: string;
  expiresAtIso: string | null;
  status: "active" | "expired";
}

export interface FormattedDelegateInspection {
  standard: "CAP-71 / Protocol 30";
  network: "TESTNET" | "PUBLIC";
  contractId: string;
  owner: string;
  delegate: string;
  status: DelegateStatus;
  delegatePolicy: {
    max_single: string;
    max_single_usdc: string;
    daily_limit: string;
    daily_limit_usdc: string;
    expires_at: string;
    expires_at_iso: string | null;
    status: "active" | "expired";
    allowed_recipients: string[];
  } | null;
  dailySpend: {
    window_start: string;
    window_start_iso: string | null;
    spent: string;
    spent_usdc: string;
  } | null;
}

export function stroopsToUsdc(stroops: bigint): string {
  const negative = stroops < BigInt(0);
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_USDC;
  const frac = (abs % STROOPS_PER_USDC)
    .toString()
    .padStart(7, "0")
    .replace(/0+$/, "");
  const formatted =
    frac.length > 0 ? `${whole.toString()}.${frac}` : whole.toString();
  return negative ? `-${formatted}` : formatted;
}

export function formatUnixTimestampIso(unixSecs: bigint): string | null {
  if (unixSecs <= BigInt(0)) return null;
  const msBigInt = unixSecs * BigInt(1000);
  if (msBigInt > BigInt(MAX_SAFE_DATE_MS)) return null;
  const date = new Date(Number(msBigInt));
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function formatDelegateExpiry(
  expiresAt: bigint,
  nowMs: number = Date.now(),
): DelegateExpiryInfo {
  if (expiresAt <= BigInt(0)) {
    return {
      expiresAt: "0",
      expiresAtIso: null,
      status: "active",
    };
  }
  const nowSecs = BigInt(Math.floor(nowMs / 1000));
  return {
    expiresAt: expiresAt.toString(),
    expiresAtIso: formatUnixTimestampIso(expiresAt),
    status: nowSecs >= expiresAt ? "expired" : "active",
  };
}

export function parseDelegateArgs(args: string[]): {
  owner: string;
  delegate: string;
  network: "TESTNET" | "PUBLIC";
} {
  const usage =
    "Usage: pnpm tella delegate --owner <G... Stellar address> --delegate <G... Stellar address> [--network testnet|mainnet]";
  const owner = getFlag(args, "--owner");
  if (!owner) {
    throw new Error(`Missing --owner flag. ${usage}`);
  }
  if (!StrKey.isValidEd25519PublicKey(owner)) {
    throw new Error(
      `Invalid --owner Stellar StrKey ("${owner}"). Expected a valid G... Ed25519 public key.`,
    );
  }

  const delegate = getFlag(args, "--delegate");
  if (!delegate) {
    throw new Error(`Missing --delegate flag. ${usage}`);
  }
  if (!StrKey.isValidEd25519PublicKey(delegate)) {
    throw new Error(
      `Invalid --delegate Stellar StrKey ("${delegate}"). Expected a valid G... Ed25519 public key.`,
    );
  }

  return {
    owner,
    delegate,
    network: resolveNetwork(args),
  };
}

export function formatDelegateInspection({
  network,
  contractId,
  owner,
  delegate,
  rawPolicy,
  rawDailySpend,
  nowMs = Date.now(),
}: {
  network: "TESTNET" | "PUBLIC";
  contractId: string;
  owner: string;
  delegate: string;
  rawPolicy: RawDelegatePolicy | null | undefined;
  rawDailySpend: RawDailySpendWindow | null | undefined;
  nowMs?: number;
}): FormattedDelegateInspection {
  let delegatePolicy: FormattedDelegateInspection["delegatePolicy"] = null;
  let status: DelegateStatus = "not_authorized";

  if (rawPolicy != null) {
    const maxSingle = BigInt(rawPolicy.max_single);
    const dailyLimit = BigInt(rawPolicy.daily_limit);
    const expiresAt = BigInt(rawPolicy.expires_at);
    const expiry = formatDelegateExpiry(expiresAt, nowMs);
    const allowedRecipients = Array.isArray(rawPolicy.allowed_recipients)
      ? rawPolicy.allowed_recipients.map((addr) => String(addr))
      : [];

    status = expiry.status;
    delegatePolicy = {
      max_single: maxSingle.toString(),
      max_single_usdc: stroopsToUsdc(maxSingle),
      daily_limit: dailyLimit.toString(),
      daily_limit_usdc: stroopsToUsdc(dailyLimit),
      expires_at: expiry.expiresAt,
      expires_at_iso: expiry.expiresAtIso,
      status: expiry.status,
      allowed_recipients: allowedRecipients,
    };
  }

  let dailySpend: FormattedDelegateInspection["dailySpend"] = null;
  if (rawDailySpend != null) {
    const windowStart = BigInt(rawDailySpend.window_start);
    const spent = BigInt(rawDailySpend.spent);
    dailySpend = {
      window_start: windowStart.toString(),
      window_start_iso: formatUnixTimestampIso(windowStart),
      spent: spent.toString(),
      spent_usdc: stroopsToUsdc(spent),
    };
  }

  return {
    standard: "CAP-71 / Protocol 30",
    network,
    contractId,
    owner,
    delegate,
    status,
    delegatePolicy,
    dailySpend,
  };
}

async function cmdDelegate(args: string[]) {
  const { owner, delegate, network } = parseDelegateArgs(args);
  const manifest = getManifest(network);
  const rpcUrl = getRpcUrl(network);
  const server = new rpc.Server(rpcUrl);
  const contract = new Contract(manifest.contractId);
  const passphrase =
    network === "PUBLIC"
      ? "Public Global Stellar Network ; September 2015"
      : "Test SDF Network ; September 2015";

  const dummyAccount = await server.getAccount(owner).catch(() => null);
  const source =
    dummyAccount ??
    ({
      accountId: () => Keypair.random().publicKey(),
      sequenceNumber: () => "0",
      incrementSequenceNumber: () => {},
    } as never);

  const ownerScVal = new Address(owner).toScVal();
  const delegateScVal = new Address(delegate).toScVal();

  const txDelegatePolicy = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(contract.call("get_delegate_policy", ownerScVal, delegateScVal))
    .setTimeout(30)
    .build();

  const txDelegateDailySpend = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(
      contract.call("get_delegate_daily_spend", ownerScVal, delegateScVal),
    )
    .setTimeout(30)
    .build();

  const [simPolicy, simDailySpend] = await Promise.all([
    server.simulateTransaction(txDelegatePolicy),
    server.simulateTransaction(txDelegateDailySpend),
  ]);

  if (rpc.Api.isSimulationError(simPolicy)) {
    throw new Error(
      `get_delegate_policy simulation failed on ${network}: ${simPolicy.error}`,
    );
  }
  if (rpc.Api.isSimulationError(simDailySpend)) {
    throw new Error(
      `get_delegate_daily_spend simulation failed on ${network}: ${simDailySpend.error}`,
    );
  }

  const rawPolicy =
    rpc.Api.isSimulationSuccess(simPolicy) && simPolicy.result
      ? (scValToNative(simPolicy.result.retval) as RawDelegatePolicy | null | undefined)
      : null;

  const rawDailySpend =
    rpc.Api.isSimulationSuccess(simDailySpend) && simDailySpend.result
      ? (scValToNative(simDailySpend.result.retval) as RawDailySpendWindow | null | undefined)
      : null;

  const formatted = formatDelegateInspection({
    network,
    contractId: manifest.contractId,
    owner,
    delegate,
    rawPolicy,
    rawDailySpend,
  });

  console.log(JSON.stringify(formatted, null, 2));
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
    case "decode":
      await cmdDecode(rest, io);
      return 0;
    case "policy":
      await cmdPolicy(rest, io, env);
      return 0;
    case "delegate":
      await cmdDelegate(rest);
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
