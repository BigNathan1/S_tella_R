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
// Exposes a lightweight HTTP `/healthz` readiness endpoint (default port 8080)
// for Fly.io health checks and handles graceful SIGTERM/SIGINT shutdown.
//
// Run with: npx tsx workers/stellar-stream-worker.ts

import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Horizon } from "@stellar/stellar-sdk";
import { horizonUrl, usdcAsset } from "@/lib/wallet/network";
import { getPolicyContractId } from "@/lib/wallet/policy-contract";
import {
  pollContractEvents,
  redactUrl,
  sanitizeRpcError,
} from "@/lib/wallet/rpc";
import {
  decodeMuxedDepositEvent,
  type IncomingPayment,
} from "@/lib/wallet/stellar-stream";

export const DEFAULT_HEALTH_PORT = 8080;
export const RPC_POLL_STALE_THRESHOLD_MS = 120_000;

export type HorizonStreamState = "disabled" | "starting" | "connected" | "error" | "closed";

export interface WorkerHealthState {
  rpcPollerEnabled: boolean;
  lastRpcPollSuccessAt: number | null;
  lastRpcPollErrorAt: number | null;
  horizonStreamState: HorizonStreamState;
  lastHorizonEventAt: number | null;
  startedAt: number;
  shuttingDown: boolean;
}

export interface HealthEvaluation {
  statusCode: 200 | 503;
  body: {
    ok: boolean;
    status: "ok" | "unhealthy" | "shutting_down";
    rpcPollerEnabled: boolean;
    lastRpcPollSuccessAt: string | null;
    lastRpcPollAgeMs: number | null;
    lastRpcPollErrorAt: string | null;
    horizonStreamState: HorizonStreamState;
    lastHorizonEventAt: string | null;
    uptimeMs: number;
  };
}

interface WorkerConfig {
  endpoint: string;
  workerSecret: string;
  rpcPollIntervalMs: number;
  healthPort: number;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} environment variable`);
  return value;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function loadWorkerConfig(): WorkerConfig {
  const appBaseUrl = requireEnv("APP_BASE_URL");
  const workerSecret = requireEnv("STELLAR_STREAM_WORKER_SECRET");
  return {
    endpoint: `${appBaseUrl.replace(/\/$/, "")}/api/internal/stellar-payment`,
    workerSecret,
    rpcPollIntervalMs: parsePositiveInt(process.env.STELLAR_RPC_POLL_MS, 5000),
    healthPort: parsePositiveInt(process.env.HEALTH_PORT ?? process.env.PORT, DEFAULT_HEALTH_PORT),
  };
}

export function createWorkerHealthState(opts?: {
  rpcPollerEnabled?: boolean;
  now?: number;
}): WorkerHealthState {
  return {
    rpcPollerEnabled: opts?.rpcPollerEnabled ?? false,
    lastRpcPollSuccessAt: null,
    lastRpcPollErrorAt: null,
    horizonStreamState: "disabled",
    lastHorizonEventAt: null,
    startedAt: opts?.now ?? Date.now(),
    shuttingDown: false,
  };
}

export function evaluateWorkerHealth(
  state: WorkerHealthState,
  nowMs: number = Date.now(),
  maxRpcStaleMs: number = RPC_POLL_STALE_THRESHOLD_MS,
): HealthEvaluation {
  const lastRpcPollAgeMs =
    state.lastRpcPollSuccessAt === null ? null : Math.max(0, nowMs - state.lastRpcPollSuccessAt);
  const uptimeMs = Math.max(0, nowMs - state.startedAt);

  if (state.shuttingDown) {
    return {
      statusCode: 503,
      body: {
        ok: false,
        status: "shutting_down",
        rpcPollerEnabled: state.rpcPollerEnabled,
        lastRpcPollSuccessAt:
          state.lastRpcPollSuccessAt === null
            ? null
            : new Date(state.lastRpcPollSuccessAt).toISOString(),
        lastRpcPollAgeMs,
        lastRpcPollErrorAt:
          state.lastRpcPollErrorAt === null
            ? null
            : new Date(state.lastRpcPollErrorAt).toISOString(),
        horizonStreamState: state.horizonStreamState,
        lastHorizonEventAt:
          state.lastHorizonEventAt === null
            ? null
            : new Date(state.lastHorizonEventAt).toISOString(),
        uptimeMs,
      },
    };
  }

  const ok = state.rpcPollerEnabled
    ? state.lastRpcPollSuccessAt !== null && nowMs - state.lastRpcPollSuccessAt <= maxRpcStaleMs
    : state.horizonStreamState === "connected";

  return {
    statusCode: ok ? 200 : 503,
    body: {
      ok,
      status: ok ? "ok" : "unhealthy",
      rpcPollerEnabled: state.rpcPollerEnabled,
      lastRpcPollSuccessAt:
        state.lastRpcPollSuccessAt === null
          ? null
          : new Date(state.lastRpcPollSuccessAt).toISOString(),
      lastRpcPollAgeMs,
      lastRpcPollErrorAt:
        state.lastRpcPollErrorAt === null
          ? null
          : new Date(state.lastRpcPollErrorAt).toISOString(),
      horizonStreamState: state.horizonStreamState,
      lastHorizonEventAt:
        state.lastHorizonEventAt === null
          ? null
          : new Date(state.lastHorizonEventAt).toISOString(),
      uptimeMs,
    },
  };
}

export function createHealthServer(
  getState: () => WorkerHealthState,
  opts?: {
    now?: () => number;
    maxRpcStaleMs?: number;
  },
): http.Server {
  const now = opts?.now ?? Date.now;
  const maxRpcStaleMs = opts?.maxRpcStaleMs ?? RPC_POLL_STALE_THRESHOLD_MS;

  return http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    const method = (req.method ?? "GET").toUpperCase();

    if (pathname !== "/healthz") {
      res.writeHead(404, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }

    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        allow: "GET, HEAD",
      });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }

    const evaluation = evaluateWorkerHealth(getState(), now(), maxRpcStaleMs);
    res.writeHead(evaluation.statusCode, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });

    if (method === "HEAD") {
      res.end();
      return;
    }

    res.end(JSON.stringify(evaluation.body));
  });
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function createShutdownController(deps: {
  abortController: AbortController;
  healthState: WorkerHealthState;
  getServer: () => http.Server | null;
  getCloseHorizonStream: () => (() => void) | null;
  onComplete?: () => void;
}): (signalName: string) => Promise<void> {
  let inFlight: Promise<void> | null = null;

  return (signalName: string): Promise<void> => {
    if (inFlight) {
      return inFlight;
    }

    inFlight = (async () => {
      console.log("[stellar-stream-worker] shutting down cleanly", { signal: signalName });
      deps.healthState.shuttingDown = true;
      deps.abortController.abort();

      const closeHorizon = deps.getCloseHorizonStream();
      if (closeHorizon) {
        try {
          closeHorizon();
        } catch (err) {
          console.error("[stellar-stream-worker] error closing Horizon stream", err);
        }
        deps.healthState.horizonStreamState = "closed";
      }

      const server = deps.getServer();
      if (server && server.listening) {
        server.closeIdleConnections?.();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
      }

      deps.onComplete?.();
    })();

    return inFlight;
  };
}

async function fetchStartingCursor(config: WorkerConfig): Promise<string> {
  const res = await fetch(config.endpoint, {
    headers: { authorization: `Bearer ${config.workerSecret}` },
  });
  if (!res.ok) {
    throw new Error(`Fetching starting cursor failed: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { cursor: string };
  return body.cursor;
}

async function forwardPayment(config: WorkerConfig, payment: IncomingPayment): Promise<void> {
  const res = await fetch(config.endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.workerSecret}`,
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

async function runRpcEventPoller(
  contractId: string,
  healthState: WorkerHealthState,
  signal: AbortSignal,
  config: WorkerConfig,
): Promise<void> {
  const configuredUsdc = usdcAsset();
  let cursor: string | undefined;
  let nextLedger: number | undefined;

  console.log("[stellar-stream-worker] starting Stellar RPC getEvents poller", {
    contractId,
    pollMs: config.rpcPollIntervalMs,
  });

  while (!signal.aborted) {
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

        await forwardPayment(config, {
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

      healthState.lastRpcPollSuccessAt = Date.now();
    } catch (err) {
      healthState.lastRpcPollErrorAt = Date.now();
      console.error("[stellar-stream-worker] RPC poll error", {
        error: sanitizeRpcError(err),
      });
    }

    if (!signal.aborted) {
      await abortableSleep(config.rpcPollIntervalMs, signal);
    }
  }
}

async function runDepositRouterPoller(
  routerContractId: string,
  signal: AbortSignal,
  config: WorkerConfig,
): Promise<void> {
  const configuredUsdc = usdcAsset();
  let cursor: string | undefined;
  let nextLedger: number | undefined;

  console.log("[stellar-stream-worker] starting TellaDepositRouter getEvents poller", {
    routerContractId,
    pollMs: config.rpcPollIntervalMs,
  });

  while (!signal.aborted) {
    try {
      const batch = await pollContractEvents({
        contractId: routerContractId,
        cursor,
        startLedger: nextLedger,
      });

      for (const ev of batch.events) {
        const payment = decodeMuxedDepositEvent(ev, configuredUsdc);
        if (!payment) continue;
        await forwardPayment(config, payment);
      }

      if (batch.nextCursor) {
        cursor = batch.nextCursor;
      } else {
        nextLedger = batch.latestLedger + 1;
      }
    } catch (err) {
      console.error("[stellar-stream-worker] router RPC poll error", {
        error: sanitizeRpcError(err),
      });
    }

    if (!signal.aborted) {
      await abortableSleep(config.rpcPollIntervalMs, signal);
    }
  }
}

async function runHorizonStream(
  healthState: WorkerHealthState,
  config: WorkerConfig,
): Promise<() => void> {
  healthState.horizonStreamState = "starting";
  const server = new Horizon.Server(horizonUrl());
  const configuredUsdc = usdcAsset();
  const cursor = await fetchStartingCursor(config);

  console.log("[stellar-stream-worker] starting Horizon USDC-filtered stream", {
    cursor,
    horizon: redactUrl(horizonUrl()),
    asset: `${configuredUsdc.code}:${configuredUsdc.issuer.slice(0, 6)}…`,
  });

  const closeStream = server
    .payments()
    .cursor(cursor)
    .stream({
      onmessage: (record) => {
        healthState.horizonStreamState = "connected";
        healthState.lastHorizonEventAt = Date.now();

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

        void forwardPayment(config, payment);
      },
      onerror: (event) => {
<<<<<<< HEAD
        console.error("[stellar-stream-worker] stream error", {
          horizon: redactUrl(horizonUrl()),
          error: sanitizeRpcError(event),
        });
=======
        healthState.horizonStreamState = "error";
        console.error("[stellar-stream-worker] stream error", event);
>>>>>>> pr/233
      },
    });

  healthState.horizonStreamState = "connected";
  return closeStream;
}

async function main() {
  const config = loadWorkerConfig();
  const eventSource = process.env.STELLAR_EVENT_SOURCE?.trim().toLowerCase();
  const contractId = getPolicyContractId();
  const routerContractId =
    process.env.STELLAR_DEPOSIT_ROUTER_CONTRACT_ID?.trim() || null;
  const useRpcPoller =
    eventSource !== "horizon" &&
    Boolean(
      contractId &&
        (eventSource === "both" ||
          eventSource === "rpc" ||
          process.env.STELLAR_USE_POLICY_CONTRACT === "true"),
    );

  const healthState = createWorkerHealthState({ rpcPollerEnabled: useRpcPoller });
  const abortController = new AbortController();
  let closeHorizonStream: (() => void) | null = null;

  const healthServer = createHealthServer(() => healthState);
  await new Promise<void>((resolve, reject) => {
    healthServer.once("error", reject);
    healthServer.listen(config.healthPort, "0.0.0.0", () => {
      healthServer.off("error", reject);
      console.log("[stellar-stream-worker] health server listening", {
        port: config.healthPort,
        path: "/healthz",
      });
      resolve();
    });
  });

  const shutdown = createShutdownController({
    abortController,
    healthState,
    getServer: () => healthServer,
    getCloseHorizonStream: () => closeHorizonStream,
    onComplete: () => {
      process.exit(0);
    },
  });

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });

  const tasks: Promise<void>[] = [
    runHorizonStream(healthState, config).then((close) => {
      closeHorizonStream = close;
    }),
  ];

  if (useRpcPoller && contractId) {
    tasks.push(
      runRpcEventPoller(contractId, healthState, abortController.signal, config),
    );
  }

  if (routerContractId && eventSource !== "horizon") {
    tasks.push(
      runDepositRouterPoller(routerContractId, abortController.signal, config),
    );
  }

  await Promise.all(tasks);
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectExecution()) {
  main().catch((err) => {
    console.error("[stellar-stream-worker] fatal", {
      error: sanitizeRpcError(err),
    });
    process.exit(1);
  });
}
