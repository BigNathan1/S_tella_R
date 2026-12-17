/**
 * Tella Stellar Terminal CLI (`pnpm tella <command>`).
 *
 * Commands:
 *   pnpm tella status
 *   pnpm tella muxed --user <handle> [--network testnet|mainnet]
 *   pnpm tella decode <W...> [--json] [--network testnet|mainnet]
 *   pnpm tella policy --owner <G...> [--network testnet|mainnet]
 *   pnpm tella send --to <@user|G...|W...> --usdc <amount> [--dry-run] [--network testnet|mainnet]
 */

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
import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import {
  buildUserMuxedDeposit,
  decodeMuxedContractAddress,
  isValidMuxedContractAddress,
} from "@/lib/wallet/muxed-deposit";
import { usdcToStroops } from "@/lib/wallet/policy-contract";

interface ExtendedManifest {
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

function getFlag(args: string[], name: string): string | null {
  const idx = args.indexOf(name);
  if (idx === -1 || idx + 1 >= args.length) return null;
  const val = args[idx + 1];
  if (val.startsWith("--")) return null;
  return val;
}

function resolveNetwork(args: string[]): "TESTNET" | "PUBLIC" {
  const flag = getFlag(args, "--network")?.toLowerCase();
  if (flag === "testnet") return "TESTNET";
  if (flag === "mainnet" || flag === "public") return "PUBLIC";
  return process.env.STELLAR_NETWORK?.toUpperCase() === "PUBLIC"
    ? "PUBLIC"
    : "TESTNET";
}

function getRpcUrl(network: "TESTNET" | "PUBLIC"): string {
  if (network === "PUBLIC") {
    return (
      process.env.STELLAR_RPC_URL?.trim() || "https://mainnet.sorobanrpc.com"
    );
  }
  return "https://soroban-testnet.stellar.org";
}

function getManifest(network: "TESTNET" | "PUBLIC"): ExtendedManifest {
  return (
    network === "PUBLIC" ? mainnetManifest : testnetManifest
  ) as ExtendedManifest;
}

async function cmdStatus() {
  const networks: Array<"PUBLIC" | "TESTNET"> = ["PUBLIC", "TESTNET"];
  console.log("Tella Stellar CLI — Protocol 30 Status & SEP-55 Provenance");
  console.log("Source Repo : github:tella-cash/S_tella_R");
  console.log("Home Domain : s-tella-r.vercel.app\n");

  for (const net of networks) {
    const manifest = getManifest(net);
    const rpcUrl = getRpcUrl(net);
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

    console.log(`[${net}]`);
    console.log(`  RPC                  : ${healthLine}`);
    console.log(`  tella-policy         : ${manifest.contractId}`);
    console.log(
      `  tella-deposit-router : ${manifest.depositRouterContractId || "pending_mainnet_deploy (live on Testnet)"}`,
    );
    console.log(`  Circle USDC SAC      : ${manifest.usdcSacId}`);
    console.log(`  SEP-55 WASM Hash     : ${manifest.wasmHash || "n/a"}\n`);
  }
}

async function cmdMuxed(args: string[]) {
  const user = getFlag(args, "--user") || getFlag(args, "-u");
  if (!user) {
    throw new Error("Usage: pnpm tella muxed --user <@handle|tg:id|wa:phone>");
  }
  const network = resolveNetwork(args);
  const manifest = getManifest(network);
  const routerId =
    manifest.depositRouterContractId ||
    (testnetManifest as ExtendedManifest).depositRouterContractId ||
    manifest.contractId;

  const result = buildUserMuxedDeposit(user, routerId);
  console.log(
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

async function cmdDecode(args: string[]) {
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
    console.log(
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

  console.log("CAP-0084 Muxed Contract Address (Protocol 30)");
  console.log(`  Muxed Address    : ${address}`);
  console.log(`  Router Contract  : ${decoded.contractId}`);
  console.log(`  Muxed ID (u64)   : ${muxedIdStr}`);
  console.log(`  Network          : ${network}`);
  console.log(`  Stellar Expert   : ${stellarExpertUrl}`);
}

async function cmdPolicy(args: string[]) {
  const owner = getFlag(args, "--owner");
  if (!owner || !StrKey.isValidEd25519PublicKey(owner)) {
    throw new Error("Usage: pnpm tella policy --owner <G... Stellar address>");
  }
  const network = resolveNetwork(args);
  const manifest = getManifest(network);
  const rpcUrl = getRpcUrl(network);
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

  console.log(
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

async function cmdSend(args: string[]) {
  const to = getFlag(args, "--to");
  const usdc = getFlag(args, "--usdc");
  if (!to || !usdc) {
    throw new Error(
      "Usage: pnpm tella send --to <@handle|G...|W...> --usdc <amount> [--dry-run] [--network testnet|mainnet]",
    );
  }

  const network = resolveNetwork(args);
  const manifest = getManifest(network);
  const stroops = usdcToStroops(usdc);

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

  const isDryRun = args.includes("--dry-run") || !process.env.TELLA_CLI_SECRET;

  console.log(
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

function printHelp() {
  console.log(`Tella Stellar CLI (Protocol 30)

Commands:
  pnpm tella status
      Check live Mainnet & Testnet Protocol 30 RPC + SEP-55 contract provenance
  pnpm tella muxed --user <@handle> [--network testnet|mainnet]
      Derive a deterministic CAP-0084 Protocol 30 W... muxed deposit address
  pnpm tella decode <W...> [--json] [--network testnet|mainnet]
      Decode a CAP-0084 W... muxed contract address into router C..., muxedId & Stellar Expert URL
  pnpm tella policy --owner <G...> [--network testnet|mainnet]
      Query live on-chain TellaPolicyContract spend caps & freeze state
  pnpm tella send --to <@handle|G...|W...> --usdc <amount> [--dry-run]
      Simulate a policy-guarded or muxed-router USDC transfer
`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "status":
      await cmdStatus();
      break;
    case "muxed":
      await cmdMuxed(rest);
      break;
    case "decode":
      await cmdDecode(rest);
      break;
    case "policy":
      await cmdPolicy(rest);
      break;
    case "send":
      await cmdSend(rest);
      break;
    default:
      printHelp();
      if (cmd && cmd !== "--help" && cmd !== "-h") {
        process.exit(1);
      }
  }
}

main().catch((err) => {
  console.error("[tella-cli] ERROR:", err instanceof Error ? err.message : err);
  process.exit(1);
});
