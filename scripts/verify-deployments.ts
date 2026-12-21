/**
 * Verifies `.deployments/testnet.json` and `.deployments/mainnet.json` schema,
 * Stellar `C...` / `G...` StrKeys, and (with `--live`) live on-chain presence via Stellar RPC.
 *
 * Usage:
 *   npx tsx scripts/verify-deployments.ts
 *   npx tsx scripts/verify-deployments.ts --json
 *   npx tsx scripts/verify-deployments.ts --live
 *   npx tsx scripts/verify-deployments.ts --live --json
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { StrKey, rpc, xdr } from "@stellar/stellar-sdk";
import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import type { DeploymentManifest } from "@/lib/wallet/policy-contract";

export interface ExtendedDeploymentManifest extends DeploymentManifest {
  depositRouterContractId?: string | null;
  liveUserWallet?: string | null;
}

export interface LiveContractStatus {
  contractId: string;
  lastModifiedLedgerSeq?: number;
  liveUntilLedgerSeq?: number;
}

export interface ManifestCheckResult {
  name: string;
  ok: boolean;
  network: string | null;
  protocol: number | null;
  contractName: string | null;
  status: string | null;
  contractId: string | null;
  usdcSacId: string | null;
  depositRouterContractId: string | null;
  liveChecked: boolean;
  liveContract?: LiveContractStatus;
  liveRouter?: LiveContractStatus;
  errors: string[];
}

export interface VerificationSummary {
  ok: boolean;
  mode: "offline" | "live";
  checkedAt: string;
  manifests: ManifestCheckResult[];
}

const VALID_NETWORKS = new Set(["TESTNET", "PUBLIC"]);
const VALID_STATUSES = new Set(["deployed", "pending_deploy"]);
const HEX_64_RE = /^[0-9a-f]{64}$/i;

export function validateManifest(
  name: string,
  rawManifest: unknown,
): ManifestCheckResult {
  const errors: string[] = [];

  if (!rawManifest || typeof rawManifest !== "object" || Array.isArray(rawManifest)) {
    return {
      name,
      ok: false,
      network: null,
      protocol: null,
      contractName: null,
      status: null,
      contractId: null,
      usdcSacId: null,
      depositRouterContractId: null,
      liveChecked: false,
      errors: [`${name}: manifest must be a JSON object`],
    };
  }

  const manifest = rawManifest as Record<string, unknown>;
  const network = typeof manifest.network === "string" ? manifest.network.trim() : "";
  const protocol = typeof manifest.protocol === "number" ? manifest.protocol : null;
  const contractName =
    typeof manifest.contractName === "string" ? manifest.contractName.trim() : "";
  const status = typeof manifest.status === "string" ? manifest.status.trim() : "";
  const contractId =
    typeof manifest.contractId === "string" ? manifest.contractId.trim() : "";
  const usdcSacId =
    typeof manifest.usdcSacId === "string" ? manifest.usdcSacId.trim() : "";
  const depositRouterContractId =
    typeof manifest.depositRouterContractId === "string"
      ? manifest.depositRouterContractId.trim()
      : "";
  const admin = typeof manifest.admin === "string" ? manifest.admin.trim() : "";
  const wasmHash = typeof manifest.wasmHash === "string" ? manifest.wasmHash.trim() : "";
  const deployedAt =
    typeof manifest.deployedAt === "string" ? manifest.deployedAt.trim() : "";
  const liveUserWallet =
    typeof manifest.liveUserWallet === "string" ? manifest.liveUserWallet.trim() : "";

  if (!network || !VALID_NETWORKS.has(network)) {
    errors.push(
      `${name}: missing or invalid network "${String(manifest.network ?? "")}" (expected "TESTNET" or "PUBLIC")`,
    );
  }

  if (protocol !== null && (!Number.isInteger(protocol) || protocol <= 0)) {
    errors.push(`${name}: invalid protocol "${String(manifest.protocol)}" (expected positive integer)`);
  }

  if (!contractName) {
    errors.push(`${name}: missing required field "contractName"`);
  }

  if (!status || !VALID_STATUSES.has(status)) {
    errors.push(
      `${name}: missing or invalid status "${String(manifest.status ?? "")}" (expected "deployed" or "pending_deploy")`,
    );
  }

  if (!usdcSacId || !StrKey.isValidContract(usdcSacId)) {
    errors.push(`${name}: invalid or missing usdcSacId "${usdcSacId}"`);
  }

  if (admin && !StrKey.isValidEd25519PublicKey(admin)) {
    errors.push(`${name}: invalid admin Ed25519 public key "${admin}"`);
  }

  if (liveUserWallet && !StrKey.isValidEd25519PublicKey(liveUserWallet)) {
    errors.push(`${name}: invalid liveUserWallet Ed25519 public key "${liveUserWallet}"`);
  }

  if (!contractId) {
    if (status !== "pending_deploy") {
      errors.push(
        `${name}: empty contractId must have status "pending_deploy" (got "${status || "<missing>"}")`,
      );
    }
  } else {
    if (!StrKey.isValidContract(contractId)) {
      errors.push(`${name}: invalid contractId "${contractId}"`);
    }
    if (status === "deployed") {
      if (!wasmHash || !HEX_64_RE.test(wasmHash)) {
        errors.push(`${name}: deployed manifest requires 64-char hex wasmHash`);
      }
      if (!deployedAt) {
        errors.push(`${name}: deployed manifest requires non-empty deployedAt timestamp`);
      }
    }
  }

  if (depositRouterContractId && !StrKey.isValidContract(depositRouterContractId)) {
    errors.push(`${name}: invalid depositRouterContractId "${depositRouterContractId}"`);
  }

  return {
    name,
    ok: errors.length === 0,
    network: network || null,
    protocol,
    contractName: contractName || null,
    status: status || null,
    contractId: contractId || null,
    usdcSacId: usdcSacId || null,
    depositRouterContractId: depositRouterContractId || null,
    liveChecked: false,
    errors,
  };
}

export async function checkManifest(
  name: string,
  manifest: unknown,
  rpcUrl: string | null,
  options: { live?: boolean; quiet?: boolean } = {},
): Promise<ManifestCheckResult> {
  const result = validateManifest(name, manifest);
  const log = options.quiet ? () => {} : console.log;

  if (!result.ok) {
    return result;
  }

  if (!result.contractId) {
    log(`[verify] ${name}: pending_deploy (honest manifest OK)`);
    return result;
  }

  log(`[verify] ${name}: valid ${result.contractName} StrKey ${result.contractId}`);

  if (result.depositRouterContractId) {
    log(
      `[verify] ${name}: valid tella-deposit-router StrKey ${result.depositRouterContractId}`,
    );
  }

  if (options.live && rpcUrl) {
    try {
      const server = new rpc.Server(rpcUrl);
      const entry = await server.getContractData(
        result.contractId,
        xdr.ScVal.scvLedgerKeyContractInstance(),
        rpc.Durability.Persistent,
      );
      result.liveChecked = true;
      result.liveContract = {
        contractId: result.contractId,
        lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq,
        liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
      };
      log(
        `[verify] ${name}: LIVE ON-CHAIN CONFIRMED at ledger ${entry.lastModifiedLedgerSeq} (TTL=${entry.liveUntilLedgerSeq})`,
      );

      if (result.depositRouterContractId) {
        const routerEntry = await server.getContractData(
          result.depositRouterContractId,
          xdr.ScVal.scvLedgerKeyContractInstance(),
          rpc.Durability.Persistent,
        );
        result.liveRouter = {
          contractId: result.depositRouterContractId,
          lastModifiedLedgerSeq: routerEntry.lastModifiedLedgerSeq,
          liveUntilLedgerSeq: routerEntry.liveUntilLedgerSeq,
        };
        log(
          `[verify] ${name}: ROUTER LIVE ON-CHAIN CONFIRMED at ledger ${routerEntry.lastModifiedLedgerSeq} (TTL=${routerEntry.liveUntilLedgerSeq})`,
        );
      }
    } catch (err) {
      result.ok = false;
      result.errors.push(
        `${name}: live RPC check failed (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  return result;
}

export async function runVerification(options: {
  live?: boolean;
  json?: boolean;
} = {}): Promise<VerificationSummary> {
  const live = Boolean(options.live);
  const quiet = Boolean(options.json);

  const manifests = [
    await checkManifest(
      "testnet",
      testnetManifest as ExtendedDeploymentManifest,
      "https://soroban-testnet.stellar.org",
      { live, quiet },
    ),
    await checkManifest(
      "mainnet",
      mainnetManifest as ExtendedDeploymentManifest,
      process.env.STELLAR_RPC_URL?.trim() || null,
      { live, quiet },
    ),
  ];

  return {
    ok: manifests.every((m) => m.ok),
    mode: live ? "live" : "offline",
    checkedAt: new Date().toISOString(),
    manifests,
  };
}

async function main() {
  const live = process.argv.includes("--live");
  const json = process.argv.includes("--json");
  const summary = await runVerification({ live, json });

  if (json) {
    console.log(JSON.stringify(summary, null, 2));
  } else if (summary.ok) {
    console.log("[verify] all deployment manifests valid");
  } else {
    for (const m of summary.manifests) {
      for (const err of m.errors) {
        console.error(`[verify] ERROR: ${err}`);
      }
    }
  }

  if (!summary.ok) {
    process.exit(1);
  }
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main().catch((err) => {
    console.error("[verify] FAILED:", err);
    process.exit(1);
  });
}
