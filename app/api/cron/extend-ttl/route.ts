import { NextResponse } from "next/server";
import { rpc, xdr } from "@stellar/stellar-sdk";
import { isAuthorizedCron } from "@/lib/cron/auth";
import { stellarRpcUrl } from "@/lib/wallet/network";
import { getPolicyContractId } from "@/lib/wallet/policy-contract";
import { getDepositRouterContractId } from "@/lib/wallet/muxed-deposit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const LEDGERS_PER_DAY = 17_280;
const MIN_TTL_LEDGERS = LEDGERS_PER_DAY * 30; // ~30 days threshold

interface ContractTtlReport {
  name: string;
  contractId: string;
  liveUntilLedgerSeq: number | null;
  remainingLedgers: number | null;
  needsBump: boolean;
  action: "ok" | "dry_run_would_bump" | "bump_recommended" | "error";
  error?: string;
}

/**
 * GET /api/cron/extend-ttl
 *
 * Weekly maintenance cron that inspects `tella-policy` and `tella-deposit-router`
 * Soroban contract instance TTLs before archival.
 * Protected by `CRON_SECRET`; supports `?dryRun=true` for safe verification.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const dryRun = searchParams.get("dryRun") === "true";

  const targets: Array<{ name: string; contractId: string }> = [];
  const policyId = getPolicyContractId();
  if (policyId) targets.push({ name: "tella-policy", contractId: policyId });
  const routerId = getDepositRouterContractId();
  if (routerId) targets.push({ name: "tella-deposit-router", contractId: routerId });

  if (targets.length === 0) {
    return NextResponse.json({
      ok: true,
      dryRun,
      latestLedger: null,
      minTtlLedgers: MIN_TTL_LEDGERS,
      contracts: [],
    });
  }

  const server = new rpc.Server(stellarRpcUrl());
  const latest = await server.getLatestLedger();
  const latestLedger = latest.sequence;

  const contracts: ContractTtlReport[] = await Promise.all(
    targets.map(async ({ name, contractId }): Promise<ContractTtlReport> => {
      try {
        const entry = await server.getContractData(
          contractId,
          xdr.ScVal.scvLedgerKeyContractInstance(),
          rpc.Durability.Persistent,
        );
        const liveUntil = entry.liveUntilLedgerSeq ?? null;
        const remaining = liveUntil !== null ? liveUntil - latestLedger : null;
        const needsBump = remaining !== null && remaining < MIN_TTL_LEDGERS;

        const action: ContractTtlReport["action"] = !needsBump
          ? "ok"
          : dryRun
            ? "dry_run_would_bump"
            : "bump_recommended";

        console.log("[cron:extend-ttl]", {
          name,
          contractId,
          latestLedger,
          liveUntil,
          remaining,
          needsBump,
          action,
        });

        return {
          name,
          contractId,
          liveUntilLedgerSeq: liveUntil,
          remainingLedgers: remaining,
          needsBump,
          action,
        };
      } catch (err) {
        return {
          name,
          contractId,
          liveUntilLedgerSeq: null,
          remainingLedgers: null,
          needsBump: false,
          action: "error",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }),
  );

  return NextResponse.json({
    ok: contracts.every((c) => c.action !== "error"),
    dryRun,
    latestLedger,
    minTtlLedgers: MIN_TTL_LEDGERS,
    contracts,
  });
}
