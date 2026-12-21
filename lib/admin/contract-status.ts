import { Address, xdr } from "@stellar/stellar-sdk";
import { stellarNetwork, type StellarNetwork } from "@/lib/wallet/network";
import {
  getDeploymentManifest,
  getPolicyContractId,
} from "@/lib/wallet/policy-contract";
import { getDepositRouterContractId } from "@/lib/wallet/muxed-deposit";
import { getStellarRpc } from "@/lib/wallet/rpc";

/**
 * Which network this deployment runs on and which contracts it talks to,
 * for the /admin overview.
 *
 * Contract IDs come from the same resolvers the send path uses
 * (`getPolicyContractId`, `getDepositRouterContractId`), so the dashboard
 * shows the contracts the app actually calls — env override first, then the
 * committed `.deployments/*.json` manifest — rather than re-reading the
 * manifest on its own and drifting from what runs.
 *
 * Nothing here is substituted. An empty contract ID is reported as
 * `pending_deploy`, a hash the manifest does not record is `null`, and a
 * live lookup that fails says it failed instead of showing a stale number.
 */

export type ContractName = "tella-policy" | "tella-deposit-router";

export interface LiveContractState {
  /** Last ledger the contract instance stays live through without a TTL bump. */
  liveUntilLedger: number;
  /** Ledger the RPC answered at. */
  latestLedger: number;
  /** `liveUntilLedger - latestLedger`, floored at 0. */
  ttlLedgers: number;
  /** WASM hash the instance actually executes, read from the ledger. */
  onChainWasmHash: string | null;
}

export interface ContractCard {
  name: ContractName;
  role: string;
  status: "deployed" | "pending_deploy";
  contractId: string | null;
  /** SEP-55 build hash recorded in the deployment manifest. */
  wasmHash: string | null;
  explorerUrl: string | null;
  live: LiveContractState | null;
  /** Why `live` is null for a deployed contract. */
  liveError: string | null;
}

export interface NetworkStatus {
  network: StellarNetwork;
  /** Badge copy: the testnet deployment is the MVP, mainnet is production. */
  label: "Mainnet" | "Testnet MVP";
  /** Stellar protocol the manifest was deployed against. */
  protocol: number | null;
  contracts: ContractCard[];
}

interface ManifestLike {
  contractId?: string | null;
  protocol?: number | null;
  wasmHash?: string | null;
  depositRouterContractId?: string | null;
  depositRouterWasmHash?: string | null;
}

export function explorerContractUrl(network: StellarNetwork, contractId: string): string {
  const segment = network === "PUBLIC" ? "public" : "testnet";
  return `https://stellar.expert/explorer/${segment}/contract/${contractId}`;
}

/**
 * The cards without any network I/O — split out so the shape is testable.
 *
 * A manifest hash is only attached when the contract ID in use is the one
 * the manifest describes. With an env override pointing somewhere else, the
 * manifest's hash belongs to a different contract and showing it would be a
 * false claim; the live lookup still reports what the overridden contract
 * runs.
 */
export function buildContractCards({
  network,
  manifest,
  policyContractId,
  routerContractId,
}: {
  network: StellarNetwork;
  manifest: ManifestLike;
  policyContractId: string | null;
  routerContractId: string | null;
}): NetworkStatus {
  const card = (
    name: ContractName,
    role: string,
    contractId: string | null,
    manifestId: string | null | undefined,
    manifestHash: string | null | undefined,
  ): ContractCard => {
    const id = contractId?.trim() || null;
    const hash = manifestHash?.trim() || null;
    return {
      name,
      role,
      status: id ? "deployed" : "pending_deploy",
      contractId: id,
      wasmHash: id && hash && id === manifestId?.trim() ? hash : null,
      explorerUrl: id ? explorerContractUrl(network, id) : null,
      live: null,
      liveError: null,
    };
  };

  return {
    network,
    label: network === "PUBLIC" ? "Mainnet" : "Testnet MVP",
    protocol: typeof manifest.protocol === "number" ? manifest.protocol : null,
    contracts: [
      card(
        "tella-policy",
        "Spend caps, 24h timelock escrow, panic freeze",
        policyContractId,
        manifest.contractId,
        manifest.wasmHash,
      ),
      card(
        "tella-deposit-router",
        "CAP-0084 muxed W… deposit addresses",
        routerContractId,
        manifest.depositRouterContractId,
        manifest.depositRouterWasmHash,
      ),
    ],
  };
}

/** `liveUntilLedger - latestLedger`, never negative. */
export function ttlLedgers(liveUntilLedger: number, latestLedger: number): number {
  return Math.max(0, liveUntilLedger - latestLedger);
}

/**
 * Rough wall-clock reading of a TTL, at Stellar's ~5 second ledger close.
 * Labelled approximate in the UI; the ledger count is the exact figure.
 */
export function approxTtlDays(ledgers: number): number {
  return Math.floor((ledgers * 5) / 86_400);
}

const LIVE_TIMEOUT_MS = 4000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** Reads the contract instance entry: its TTL and the WASM it executes. */
async function readLiveState(contractId: string): Promise<LiveContractState> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );

  const res = await withTimeout(getStellarRpc().getLedgerEntries(key), LIVE_TIMEOUT_MS);
  const entry = res.entries[0];
  if (!entry) throw new Error("contract instance not found on this network");
  if (typeof entry.liveUntilLedgerSeq !== "number") {
    throw new Error("RPC did not report a TTL for the contract instance");
  }

  return liveStateFromEntry(entry.val, entry.liveUntilLedgerSeq, res.latestLedger);
}

/**
 * The ledger-entry half of readLiveState, separate so it can be exercised
 * with a constructed entry instead of a live RPC.
 */
export function liveStateFromEntry(
  data: xdr.LedgerEntryData,
  liveUntilLedger: number,
  latestLedger: number,
): LiveContractState {
  // A Stellar Asset Contract has no WASM; anything that is not a contract
  // instance entry has no executable to report either. Both stay null.
  let onChainWasmHash: string | null = null;
  if (data.type === "contractData" && data.contractData.val.type === "scvContractInstance") {
    const executable = data.contractData.val.instance.executable;
    if (executable.type === "contractExecutableWasm") {
      onChainWasmHash = Buffer.from(executable.wasmHash.toBytes()).toString("hex");
    }
  }

  return {
    liveUntilLedger,
    latestLedger,
    ttlLedgers: ttlLedgers(liveUntilLedger, latestLedger),
    onChainWasmHash,
  };
}

/**
 * A fixed, display-safe reason. The raw error stays in the server log only:
 * an RPC failure can echo the provider URL, and a paid provider's URL often
 * carries its API key.
 */
export function liveErrorReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("STELLAR_RPC_URL")) return "STELLAR_RPC_URL is not set";
  if (msg.includes("timed out")) return "RPC timed out";
  if (msg.includes("not found on this network")) return "Contract instance not found";
  return "RPC lookup failed";
}

/**
 * The cards plus a live TTL read for each deployed contract.
 *
 * A failed read degrades that one card to "TTL unavailable" with the reason;
 * it never fails the dashboard, which is mostly database figures that are
 * still worth seeing while an RPC is down. Mainnet without STELLAR_RPC_URL
 * lands here too, since `stellarRpcUrl()` refuses to guess a provider.
 */
export async function loadContractStatus(): Promise<NetworkStatus> {
  const status = buildContractCards({
    network: stellarNetwork(),
    manifest: getDeploymentManifest() as ManifestLike,
    policyContractId: getPolicyContractId(),
    routerContractId: getDepositRouterContractId(),
  });

  await Promise.all(
    status.contracts.map(async (c) => {
      if (!c.contractId) return;
      try {
        c.live = await readLiveState(c.contractId);
      } catch (err) {
        c.liveError = liveErrorReason(err);
        console.error(`[admin] live state for ${c.name} failed`, err);
      }
    }),
  );

  return status;
}
