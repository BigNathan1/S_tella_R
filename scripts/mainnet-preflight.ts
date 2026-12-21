/**
 * Mainnet Pre-Flight Readiness Verifier.
 *
 * Checks every required environment variable, Mainnet USDC issuer, live
 * Mainnet Stellar RPC connectivity, Protocol 30+ version, archival ledger
 * retention, `tella-policy` live instance TTL (> 30 days) and SEP-55 WASM hash,
 * Fly.io worker health, origin hygiene, funding/relayer mode, and
 * (with `--post-deploy`) `.deployments/mainnet.json` live on-chain presence.
 *
 * Usage:
 *   npx tsx scripts/mainnet-preflight.ts
 *   npx tsx scripts/mainnet-preflight.ts --post-deploy
 */

import { pathToFileURL } from "node:url";
import { StrKey, rpc, xdr } from "@stellar/stellar-sdk";
import mainnetManifest from "@/.deployments/mainnet.json";
import type { DeploymentManifest } from "@/lib/wallet/policy-contract";

export const OFFICIAL_MAINNET_USDC_ISSUER =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
export const OFFICIAL_MAINNET_USDC_SAC =
  "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

export const MIN_PROTOCOL_VERSION = 30;
export const LEDGERS_PER_DAY = 17_280;
export const MIN_INSTANCE_TTL_DAYS = 30;
export const MIN_INSTANCE_TTL_LEDGERS = MIN_INSTANCE_TTL_DAYS * LEDGERS_PER_DAY;
export const MIN_ARCHIVAL_RETENTION_LEDGERS = LEDGERS_PER_DAY; // >= 24h (17,280 ledgers)
export const DEFAULT_FLY_APP_NAME = "s-tella-r";

const SECRET_ENV_KEYS = [
  "STELLAR_SPONSOR_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "STELLAR_WALLET_MASTER_KEY_V1",
  "STELLAR_STREAM_WORKER_SECRET",
  "CRON_SECRET",
  "OZ_RELAYER_API_KEY",
  "FLY_API_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET",
  "META_WHATSAPP_ACCESS_TOKEN",
  "META_WHATSAPP_APP_SECRET",
  "TWILIO_AUTH_TOKEN",
  "ADMIN_SESSION_SECRET",
  "SUPABASE_PASSWORD",
  "SUPABASE_DB_URL",
] as const;

const REQUIRED_SECRETS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "STELLAR_WALLET_MASTER_KEY_V1",
  "STELLAR_STREAM_WORKER_SECRET",
  "CRON_SECRET",
  "ADMIN_GOOGLE_SUBS",
] as const;

const HEX_64_RE = /^[0-9a-f]{64}$/;

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
  remediation?: string;
}

export interface RpcHealthInfo {
  status: string;
  latestLedger: number;
  oldestLedger: number;
  ledgerRetentionWindow: number;
}

export interface RpcVersionInfo {
  protocolVersion: number;
  captiveCoreVersion?: string;
}

export interface ContractInstanceInfo {
  liveUntilLedgerSeq: number;
  lastModifiedLedgerSeq?: number;
  wasmHash: string | null;
}

export interface PreflightRpcClient {
  getHealth(): Promise<RpcHealthInfo>;
  getVersionInfo(): Promise<RpcVersionInfo>;
  getContractInstance(contractId: string): Promise<ContractInstanceInfo>;
}

export interface PreflightDeps {
  env: Record<string, string | undefined>;
  manifest: DeploymentManifest;
  postDeploy: boolean;
  createRpcClient?: (rpcUrl: string) => PreflightRpcClient;
  fetchImpl?: typeof fetch;
}

/**
 * Redacts secret env values and common credential patterns so preflight output
 * can never leak keys (even inside third-party HTTP/RPC error messages).
 */
export function sanitizeDetail(
  text: string,
  env: Record<string, string | undefined>,
): string {
  let out = text;

  for (const key of SECRET_ENV_KEYS) {
    const val = env[key]?.trim();
    if (val && val.length >= 6) {
      out = out.split(val).join("[REDACTED]");
    }
  }

  // Redact any 56-char Stellar secret seed (S...), Supabase secret, or Fly token.
  out = out.replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_STELLAR_SECRET]");
  out = out.replace(/\bsb_secret_[A-Za-z0-9_\-.]+/g, "[REDACTED_SUPABASE_SECRET]");
  out = out.replace(/\bFlyV1\s+[A-Za-z0-9+/=._-]+/g, "[REDACTED_FLY_TOKEN]");

  // Strip query parameters or userinfo from URLs that might embed RPC API keys.
  out = out.replace(/(https?:\/\/)([^/\s:@]+:[^/\s@]+@)/g, "$1[REDACTED]@");
  out = out.replace(/(https?:\/\/[^\s?]+)\?[^\s)]+/g, "$1?[REDACTED]");

  return out;
}

/**
 * Extracts the 64-char lowercase hex WASM hash from a Soroban contract
 * instance `LedgerEntryData` returned by `server.getContractData(...)`.
 */
export function extractWasmHashFromContractData(
  val: xdr.LedgerEntryData,
): string | null {
  try {
    if (val.type !== "contractData") {
      return null;
    }
    const scVal = val.contractData.val;
    if (scVal.type !== "scvContractInstance") {
      return null;
    }
    const executable = scVal.instance.executable;
    if (executable.type !== "contractExecutableWasm") {
      return null;
    }
    const hex = Buffer.from(executable.wasmHash.value)
      .toString("hex")
      .toLowerCase();
    return HEX_64_RE.test(hex) ? hex : null;
  } catch {
    return null;
  }
}

function createDefaultRpcClient(rpcUrl: string): PreflightRpcClient {
  const server = new rpc.Server(rpcUrl);
  return {
    async getHealth(): Promise<RpcHealthInfo> {
      const h = await server.getHealth();
      return {
        status: h.status,
        latestLedger: h.latestLedger,
        oldestLedger: h.oldestLedger,
        ledgerRetentionWindow: h.ledgerRetentionWindow,
      };
    },
    async getVersionInfo(): Promise<RpcVersionInfo> {
      const v = await server.getVersionInfo();
      return {
        protocolVersion: v.protocolVersion,
        captiveCoreVersion: v.captiveCoreVersion,
      };
    },
    async getContractInstance(contractId: string): Promise<ContractInstanceInfo> {
      const entry = await server.getContractData(
        contractId,
        xdr.ScVal.scvLedgerKeyContractInstance(),
        rpc.Durability.Persistent,
      );
      return {
        liveUntilLedgerSeq: entry.liveUntilLedgerSeq ?? 0,
        lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq,
        wasmHash: extractWasmHashFromContractData(entry.val),
      };
    },
  };
}

export async function runPreflight(deps: PreflightDeps): Promise<CheckResult[]> {
  const {
    env,
    manifest,
    postDeploy,
    createRpcClient = createDefaultRpcClient,
    fetchImpl = fetch,
  } = deps;

  const results: CheckResult[] = [];

  function record(
    name: string,
    ok: boolean,
    detail: string,
    remediation?: string,
  ) {
    results.push({
      name,
      ok,
      detail: sanitizeDetail(detail, env),
      ...(ok || !remediation
        ? {}
        : { remediation: sanitizeDetail(remediation, env) }),
    });
  }

  // 1. Network flags
  const net = env.STELLAR_NETWORK?.trim();
  record(
    "STELLAR_NETWORK",
    net === "PUBLIC",
    net === "PUBLIC"
      ? "PUBLIC (Mainnet)"
      : `got "${net ?? "(unset)"}" — must be PUBLIC`,
    "Set STELLAR_NETWORK=PUBLIC in your Mainnet environment.",
  );

  const pubNet = env.NEXT_PUBLIC_STELLAR_NETWORK?.trim();
  record(
    "NEXT_PUBLIC_STELLAR_NETWORK",
    pubNet === "PUBLIC",
    pubNet === "PUBLIC"
      ? "PUBLIC"
      : `got "${pubNet ?? "(unset)"}" — must be PUBLIC`,
    "Set NEXT_PUBLIC_STELLAR_NETWORK=PUBLIC in your Mainnet environment.",
  );

  // 2. Mainnet Circle USDC issuer
  const issuer = env.STELLAR_USDC_ISSUER?.trim();
  record(
    "STELLAR_USDC_ISSUER",
    issuer === OFFICIAL_MAINNET_USDC_ISSUER,
    issuer === OFFICIAL_MAINNET_USDC_ISSUER
      ? "Official Circle Mainnet USDC"
      : `got "${issuer ?? "(unset)"}" — expected ${OFFICIAL_MAINNET_USDC_ISSUER}`,
    `Set STELLAR_USDC_ISSUER=${OFFICIAL_MAINNET_USDC_ISSUER}.`,
  );

  // 3. Dedicated HTTPS origin hygiene
  const appUrl = env.APP_BASE_URL?.trim() || "";
  const validOrigin =
    appUrl.startsWith("https://") &&
    !appUrl.includes("localhost") &&
    !appUrl.includes("127.0.0.1") &&
    !/^https:\/\/(www\.)?tella\.cash\/?$/i.test(appUrl);
  record(
    "APP_BASE_URL",
    validOrigin,
    validOrigin
      ? appUrl
      : `got "${appUrl || "(unset)"}" — must be a dedicated HTTPS Stellar domain (not localhost or Circle/Arc tella.cash)`,
    "Set APP_BASE_URL to a dedicated HTTPS domain (e.g. https://s-tella-r.vercel.app) before enrolling WebAuthn passkeys.",
  );

  // 4. Stellar RPC live health, Protocol 30+ version, archival retention,
  //    tella-policy instance TTL (> 30 days), and SEP-55 WASM hash.
  const rpcUrl = env.STELLAR_RPC_URL?.trim() || "";
  const hasDeployedContract =
    manifest.status === "deployed" && StrKey.isValidContract(manifest.contractId);

  if (!rpcUrl.startsWith("https://")) {
    record(
      "STELLAR_RPC_URL",
      false,
      "unset or non-HTTPS — paid Mainnet RPC URL required",
      "Set STELLAR_RPC_URL to a paid HTTPS Mainnet Soroban RPC endpoint (e.g. Validation Cloud or QuickNode).",
    );
  } else {
    const rpcClient = createRpcClient(rpcUrl);
    let latestLedger: number | null = null;

    // 4a. Live RPC health + archival retention
    try {
      const health = await rpcClient.getHealth();
      latestLedger = health.latestLedger;
      record(
        "STELLAR_RPC_URL (live health)",
        health.status === "healthy",
        `status=${health.status}, latestLedger=${health.latestLedger}`,
        "Verify STELLAR_RPC_URL is reachable and healthy with your RPC provider.",
      );

      const ledgerSpan = Math.max(0, health.latestLedger - health.oldestLedger);
      const retentionDays = (health.ledgerRetentionWindow / LEDGERS_PER_DAY).toFixed(1);
      const archivalOk =
        health.oldestLedger > 0 &&
        health.latestLedger >= health.oldestLedger &&
        health.ledgerRetentionWindow >= MIN_ARCHIVAL_RETENTION_LEDGERS;
      record(
        "STELLAR_RPC_URL (archival retention)",
        archivalOk,
        `retentionWindow=${health.ledgerRetentionWindow} ledgers (~${retentionDays}d), oldestLedger=${health.oldestLedger}, span=${ledgerSpan}`,
        `Provision a Mainnet RPC tier with at least ${MIN_ARCHIVAL_RETENTION_LEDGERS} ledgers (~24h) of archival retention so getEvents cursor resumes never fail.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      record(
        "STELLAR_RPC_URL (live health)",
        false,
        `unreachable: ${msg}`,
        "Check STELLAR_RPC_URL connectivity, API key quota, and network firewall rules.",
      );
      record(
        "STELLAR_RPC_URL (archival retention)",
        false,
        "skipped because RPC health check failed",
        "Restore STELLAR_RPC_URL connectivity so archival ledger retention can be verified.",
      );
    }

    // 4b. Protocol 30+ version check
    try {
      const version = await rpcClient.getVersionInfo();
      const protocolOk =
        Number.isFinite(version.protocolVersion) &&
        version.protocolVersion >= MIN_PROTOCOL_VERSION;
      record(
        "STELLAR_RPC_URL (Protocol 30+)",
        protocolOk,
        `protocolVersion=${version.protocolVersion}${version.captiveCoreVersion ? `, core=${version.captiveCoreVersion}` : ""}`,
        `Upgrade STELLAR_RPC_URL to a Stellar Protocol ${MIN_PROTOCOL_VERSION}+ (Bell) RPC endpoint.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      record(
        "STELLAR_RPC_URL (Protocol 30+)",
        false,
        `getVersionInfo failed: ${msg}`,
        `Ensure STELLAR_RPC_URL supports getVersionInfo and runs Stellar Protocol ${MIN_PROTOCOL_VERSION}+.`,
      );
    }

    // 4c. tella-policy live instance TTL > 30 days & SEP-55 WASM hash
    if (hasDeployedContract) {
      try {
        const instance = await rpcClient.getContractInstance(manifest.contractId);

        if (latestLedger !== null && instance.liveUntilLedgerSeq > 0) {
          const remainingLedgers = instance.liveUntilLedgerSeq - latestLedger;
          const remainingDays = (remainingLedgers / LEDGERS_PER_DAY).toFixed(1);
          const ttlOk = remainingLedgers > MIN_INSTANCE_TTL_LEDGERS;
          record(
            "tella-policy instance TTL (> 30d)",
            ttlOk,
            `liveUntil=${instance.liveUntilLedgerSeq}, remaining=${remainingLedgers} ledgers (~${remainingDays}d)`,
            `Extend tella-policy instance TTL on Mainnet: stellar contract extend --id ${manifest.contractId} --network mainnet --ledgers-to-extend 2073600.`,
          );
        } else {
          record(
            "tella-policy instance TTL (> 30d)",
            false,
            `unable to compute TTL (latestLedger=${latestLedger ?? "unknown"}, liveUntil=${instance.liveUntilLedgerSeq})`,
            `Verify tella-policy (${manifest.contractId}) exists on Mainnet and extend its instance TTL beyond ${MIN_INSTANCE_TTL_DAYS} days.`,
          );
        }

        const expectedHash = manifest.wasmHash?.trim().toLowerCase() ?? "";
        const expectedValid = HEX_64_RE.test(expectedHash);
        const liveHash = instance.wasmHash?.trim().toLowerCase() ?? null;
        const hashMatches = expectedValid && liveHash === expectedHash;
        record(
          "tella-policy SEP-55 WASM hash",
          hashMatches,
          hashMatches
            ? `verified ${expectedHash}`
            : `expected=${expectedValid ? expectedHash : "(invalid/missing in manifest)"}, onChain=${liveHash ?? "(unavailable)"}`,
          "Verify SEP-55 provenance: rebuild contracts with soroban-sdk 30.0.0 (wasm32v1-none) and align .deployments/mainnet.json wasmHash with the live on-chain executable hash.",
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        record(
          "tella-policy instance TTL (> 30d)",
          false,
          `failed to read contract instance: ${msg}`,
          `Confirm tella-policy (${manifest.contractId}) is deployed on Mainnet and reachable via STELLAR_RPC_URL.`,
        );
        record(
          "tella-policy SEP-55 WASM hash",
          false,
          `failed to read contract instance: ${msg}`,
          `Confirm tella-policy (${manifest.contractId}) is deployed on Mainnet so its SEP-55 WASM hash can be verified.`,
        );
      }
    }
  }

  // 5. Onboarding rail (Sponsor OR OZ Relayer) — never print secret values
  const hasSponsor = Boolean(env.STELLAR_SPONSOR_SECRET_KEY?.trim());
  const hasOzRelayer =
    Boolean(env.OZ_RELAYER_URL?.trim()) &&
    Boolean(env.OZ_RELAYER_API_KEY?.trim());
  record(
    "Mainnet Onboarding Rail (Sponsor OR OZ Relayer)",
    hasSponsor || hasOzRelayer,
    hasSponsor && hasOzRelayer
      ? "Both STELLAR_SPONSOR_SECRET_KEY and OpenZeppelin Relayer configured"
      : hasSponsor
        ? "STELLAR_SPONSOR_SECRET_KEY configured"
        : hasOzRelayer
          ? "OpenZeppelin Relayer configured"
          : "Missing both STELLAR_SPONSOR_SECRET_KEY and OZ_RELAYER_URL/OZ_RELAYER_API_KEY",
    "Configure a funded Mainnet STELLAR_SPONSOR_SECRET_KEY or set OZ_RELAYER_URL + OZ_RELAYER_API_KEY.",
  );

  // 6. Required secrets presence (never print values)
  for (const key of REQUIRED_SECRETS) {
    const ok = Boolean(env[key]?.trim());
    record(
      `Env ${key}`,
      ok,
      ok ? "set" : "MISSING",
      `Set ${key} in your Mainnet deployment environment (Vercel / Fly.io).`,
    );
  }

  // 7. Deployment manifest checks
  record(
    "Mainnet USDC SAC in .deployments/mainnet.json",
    manifest.usdcSacId === OFFICIAL_MAINNET_USDC_SAC,
    manifest.usdcSacId,
    `Update usdcSacId in .deployments/mainnet.json to ${OFFICIAL_MAINNET_USDC_SAC}.`,
  );

  if (postDeploy) {
    record(
      ".deployments/mainnet.json deployed contractId",
      hasDeployedContract,
      hasDeployedContract
        ? manifest.contractId
        : `status=${manifest.status}, contractId="${manifest.contractId}"`,
      "Deploy tella-policy to Mainnet and commit the verified contractId and wasmHash to .deployments/mainnet.json.",
    );
  } else {
    record(
      ".deployments/mainnet.json pre-deploy check",
      true,
      `status=${manifest.status} (re-run with --post-deploy after Mainnet deploy)`,
    );
  }

  // 8. Fly.io worker health
  await checkFlyWorkerHealth(env, appUrl, validOrigin, fetchImpl, record);

  return results;
}

async function checkFlyWorkerHealth(
  env: Record<string, string | undefined>,
  appUrl: string,
  validOrigin: boolean,
  fetchImpl: typeof fetch,
  record: (name: string, ok: boolean, detail: string, remediation?: string) => void,
): Promise<void> {
  const flyAppName = env.FLY_APP_NAME?.trim() || DEFAULT_FLY_APP_NAME;
  const flyApiToken = env.FLY_API_TOKEN?.trim();
  const flyHealthUrl = env.FLY_HEALTH_URL?.trim();
  const workerSecret = env.STELLAR_STREAM_WORKER_SECRET?.trim();

  if (flyApiToken) {
    try {
      const res = await fetchImpl(
        `https://api.machines.dev/v1/apps/${encodeURIComponent(flyAppName)}/machines`,
        {
          headers: {
            authorization: `Bearer ${flyApiToken}`,
            accept: "application/json",
          },
        },
      );
      if (!res.ok) {
        record(
          "Fly.io worker health",
          false,
          `Fly Machines API returned HTTP ${res.status} for app "${flyAppName}"`,
          `Verify FLY_API_TOKEN permissions and run: fly status -a ${flyAppName}.`,
        );
        return;
      }
      const machines = (await res.json()) as Array<{
        id?: string;
        state?: string;
        region?: string;
      }>;
      const started = Array.isArray(machines)
        ? machines.filter((m) => m.state === "started")
        : [];
      record(
        "Fly.io worker health",
        started.length > 0,
        started.length > 0
          ? `app=${flyAppName}, startedMachines=${started.length}/${machines.length}`
          : `app=${flyAppName}, 0 started machines (total=${Array.isArray(machines) ? machines.length : 0})`,
        `Deploy or restart the Fly.io payment worker: fly deploy -c fly.toml && fly status -a ${flyAppName}.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      record(
        "Fly.io worker health",
        false,
        `Fly Machines API error: ${msg}`,
        `Check Fly.io API reachability and verify worker status with: fly status -a ${flyAppName}.`,
      );
    }
    return;
  }

  if (flyHealthUrl) {
    if (!flyHealthUrl.startsWith("https://")) {
      record(
        "Fly.io worker health",
        false,
        "FLY_HEALTH_URL must use HTTPS",
        "Set FLY_HEALTH_URL to an HTTPS health endpoint or configure FLY_API_TOKEN.",
      );
      return;
    }
    try {
      const res = await fetchImpl(flyHealthUrl);
      record(
        "Fly.io worker health",
        res.ok,
        `HTTP ${res.status} from FLY_HEALTH_URL`,
        `Inspect Fly worker logs (fly logs -a ${flyAppName}) and redeploy with fly deploy -c fly.toml.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      record(
        "Fly.io worker health",
        false,
        `FLY_HEALTH_URL unreachable: ${msg}`,
        `Inspect Fly worker logs (fly logs -a ${flyAppName}) and redeploy with fly deploy -c fly.toml.`,
      );
    }
    return;
  }

  // Fallback: verify the worker-to-app authenticated cursor rail on APP_BASE_URL.
  if (!validOrigin || !workerSecret) {
    record(
      "Fly.io worker health",
      false,
      "cannot verify worker rail without valid APP_BASE_URL and STELLAR_STREAM_WORKER_SECRET (or FLY_API_TOKEN)",
      `Set FLY_API_TOKEN (for Fly Machines API) or configure APP_BASE_URL + STELLAR_STREAM_WORKER_SECRET so /api/internal/stellar-payment can be probed.`,
    );
    return;
  }

  try {
    const endpoint = `${appUrl.replace(/\/$/, "")}/api/internal/stellar-payment`;
    const res = await fetchImpl(endpoint, {
      headers: {
        authorization: `Bearer ${workerSecret}`,
        accept: "application/json",
      },
    });
    if (!res.ok) {
      record(
        "Fly.io worker health",
        false,
        `worker cursor endpoint returned HTTP ${res.status}`,
        `Verify STELLAR_STREAM_WORKER_SECRET matches between Vercel and Fly.io (fly secrets list -a ${flyAppName}).`,
      );
      return;
    }
    const body = (await res.json()) as { cursor?: unknown };
    const cursorOk = typeof body.cursor === "string" && body.cursor.length > 0;
    record(
      "Fly.io worker health",
      cursorOk,
      cursorOk
        ? `worker cursor rail healthy (cursor=${body.cursor})`
        : "worker cursor endpoint returned empty or non-string cursor",
      `Verify /api/internal/stellar-payment and Supabase stream cursor table, or set FLY_API_TOKEN to inspect Fly machines directly.`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    record(
      "Fly.io worker health",
      false,
      `worker cursor endpoint unreachable: ${msg}`,
      `Ensure ${appUrl} is deployed and reachable, and check fly logs -a ${flyAppName}.`,
    );
  }
}

export function formatPreflightReport(results: CheckResult[]): string {
  const lines: string[] = [];
  for (const r of results) {
    lines.push(`${r.ok ? "✓" : "✗"} ${r.name}: ${r.detail}`);
    if (!r.ok && r.remediation) {
      lines.push(`  → Remediation: ${r.remediation}`);
    }
  }
  const failed = results.filter((r) => !r.ok);
  lines.push(
    `\nSummary: ${results.length - failed.length}/${results.length} checks passed.`,
  );
  return lines.join("\n");
}

async function main() {
  const postDeploy = process.argv.includes("--post-deploy");
  const results = await runPreflight({
    env: process.env,
    manifest: mainnetManifest as DeploymentManifest,
    postDeploy,
  });

  console.log(formatPreflightReport(results));

  if (results.some((r) => !r.ok)) {
    process.exit(1);
  }
}

const isMainModule =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  main().catch((err) => {
    const msg = sanitizeDetail(
      err instanceof Error ? err.message : String(err),
      process.env,
    );
    console.error("[mainnet-preflight] fatal:", msg);
    process.exit(1);
  });
}
