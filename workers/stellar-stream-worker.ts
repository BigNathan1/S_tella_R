// workers/stellar-stream-worker.ts
//
// Standalone always-on payment listener (Fly.io / Railway / Render).
// Supports two modes:
//   1. `STELLAR_EVENT_SOURCE=rpc` (recommended for Mainnet / Soroban):
//      Polls Stellar RPC `getEvents` scoped strictly to `TellaPolicyContract`
//      (`SendExecuted` & `HoldReleased` events), avoiding Horizon's global feed.
//   2. Default (`horizon`):
//      Holds a Horizon SSE `/payments` stream pre-filtered to the configured
//      USDC (code, issuer) pair before forwarding to `/api/internal/stellar-payment`.
//
// Run with: npx tsx workers/stellar-stream-worker.ts

export {};

import { Horizon } from "@stellar/stellar-sdk";
import { horizonUrl, usdcAsset } from "@/lib/wallet/network";
import { getPolicyContractId } from "@/lib/wallet/policy-contract";
import {
  pollContractEvents,
  redactUrl,
  sanitizeRpcError,
} from "@/lib/wallet/rpc";
import type { IncomingPayment } from "@/lib/wallet/stellar-stream";

const APP_BASE_URL = requireEnv("APP_BASE_URL");
const WORKER_SECRET = requireEnv("STELLAR_STREAM_WORKER_SECRET");
const ENDPOINT = `${APP_BASE_URL.replace(/\/$/, "")}/api/internal/stellar-payment`;
const RPC_POLL_INTERVAL_MS = Number(process.env.STELLAR_RPC_POLL_MS || "5000");

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} environment variable`);
  return value;
}

async function fetchStartingCursor(): Promise<string> {
  const res = await fetch(ENDPOINT, {
    headers: { authorization: `Bearer ${WORKER_SECRET}` },
  });
  if (!res.ok) {
    throw new Error(`Fetching starting cursor failed: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { cursor: string };
  return body.cursor;
}

async function forwardPayment(payment: IncomingPayment): Promise<void> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      authorization: `Bearer ${WORKER_SECRET}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payment),
  });

  if (!res.ok) {
    console.error("[stellar-stream-worker] delivery failed", {
      operationId: payment.operationId,
      status: res.status,
    });
  }
}

function stroopsToUsdcString(raw: unknown): string | null {
  if (typeof raw !== "bigint" && typeof raw !== "number" && typeof raw !== "string") {
    return null;
  }
  const n = BigInt(raw);
  if (n <= BigInt(0)) return null;
  const whole = n / BigInt(10_000_000);
  const frac = (n % BigInt(10_000_000)).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

async function runRpcEventPoller(contractId: string): Promise<void> {
  const configuredUsdc = usdcAsset();
  let cursor: string | undefined;
  let nextLedger: number | undefined;

  console.log("[stellar-stream-worker] starting Stellar RPC getEvents poller", {
    contractId,
    pollMs: RPC_POLL_INTERVAL_MS,
  });

  for (;;) {
    try {
      const batch = await pollContractEvents({
        contractId,
        cursor,
        startLedger: nextLedger,
      });

      for (const ev of batch.events) {
        if (ev.topicName !== "send_executed" && ev.topicName !== "hold_released") {
          continue;
        }
        const from = typeof ev.topics[1] === "string" ? ev.topics[1] : "";
        const to = typeof ev.topics[2] === "string" ? ev.topics[2] : "";
        const val = ev.value as { amount?: unknown } | null;
        const amount = stroopsToUsdcString(val?.amount);
        if (!from || !to || !amount) continue;

        await forwardPayment({
          operationId: ev.id,
          pagingToken: ev.id,
          txHash: ev.txHash,
          from,
          to,
          assetType: "credit_alphanum4",
          assetCode: configuredUsdc.code,
          assetIssuer: configuredUsdc.issuer,
          amount,
        });
      }

      if (batch.nextCursor) {
        cursor = batch.nextCursor;
      } else {
        nextLedger = batch.latestLedger + 1;
      }
    } catch (err) {
      console.error("[stellar-stream-worker] RPC poll error", {
        error: sanitizeRpcError(err),
      });
    }

    await new Promise((resolve) => setTimeout(resolve, RPC_POLL_INTERVAL_MS));
  }
}

async function runHorizonStream(): Promise<void> {
  const server = new Horizon.Server(horizonUrl());
  const configuredUsdc = usdcAsset();
  const cursor = await fetchStartingCursor();

  console.log("[stellar-stream-worker] starting Horizon USDC-filtered stream", {
    cursor,
    horizon: redactUrl(horizonUrl()),
    asset: `${configuredUsdc.code}:${configuredUsdc.issuer.slice(0, 6)}…`,
  });

  server
    .payments()
    .cursor(cursor)
    .stream({
      onmessage: (record) => {
        if (!("type" in record) || record.type !== "payment") {
          return;
        }

        if (
          record.asset_type === "native" ||
          record.asset_code !== configuredUsdc.code ||
          record.asset_issuer !== configuredUsdc.issuer
        ) {
          return;
        }

        const payment: IncomingPayment = {
          operationId: record.id,
          pagingToken: record.paging_token,
          txHash: record.transaction_hash,
          from: record.from,
          to: record.to,
          assetType: record.asset_type,
          assetCode: record.asset_code,
          assetIssuer: record.asset_issuer,
          amount: record.amount,
        };

        void forwardPayment(payment);
      },
      onerror: (event) => {
        console.error("[stellar-stream-worker] stream error", {
          horizon: redactUrl(horizonUrl()),
          error: sanitizeRpcError(event),
        });
      },
    });
}

async function main() {
  const eventSource = process.env.STELLAR_EVENT_SOURCE?.trim().toLowerCase();
  const contractId = getPolicyContractId();

  if (eventSource === "horizon") {
    await runHorizonStream();
    return;
  }

  if (
    contractId &&
    (eventSource === "both" ||
      eventSource === "rpc" ||
      process.env.STELLAR_USE_POLICY_CONTRACT === "true")
  ) {
    await Promise.all([runRpcEventPoller(contractId), runHorizonStream()]);
    return;
  }

  await runHorizonStream();
}

main().catch((err) => {
  console.error("[stellar-stream-worker] fatal", {
    error: sanitizeRpcError(err),
  });
  process.exit(1);
});
