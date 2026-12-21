/**
 * Worker health server and graceful shutdown tests. Runner-free — run with
 * `pnpm test`. Exits non-zero on any failure.
 */

import type { AddressInfo } from "node:net";
import {
  DEFAULT_HEALTH_PORT,
  RPC_POLL_STALE_THRESHOLD_MS,
  abortableSleep,
  createHealthServer,
  createShutdownController,
  createWorkerHealthState,
  evaluateWorkerHealth,
} from "./stellar-stream-worker";

type Check = [string, () => boolean | Promise<boolean>];

function assert(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(message);
  }
}

async function startEphemeralHealthServer(
  getState: Parameters<typeof createHealthServer>[0],
  opts?: Parameters<typeof createHealthServer>[1],
) {
  const server = createHealthServer(getState, opts);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

const CHECKS: Check[] = [
  [
    "constants match Fly.io defaults (port 8080, 120s stale window)",
    () => DEFAULT_HEALTH_PORT === 8080 && RPC_POLL_STALE_THRESHOLD_MS === 120_000,
  ],

  [
    "RPC mode returns 503 before the first successful poll",
    () => {
      const t0 = 1_700_000_000_000;
      const state = createWorkerHealthState({ rpcPollerEnabled: true, now: t0 });
      const res = evaluateWorkerHealth(state, t0 + 1_000);
      return (
        res.statusCode === 503 &&
        res.body.ok === false &&
        res.body.status === "unhealthy" &&
        res.body.lastRpcPollSuccessAt === null &&
        res.body.lastRpcPollAgeMs === null &&
        res.body.uptimeMs === 1_000
      );
    },
  ],

  [
    "RPC mode returns 200 when last RPC poll succeeded within 120s",
    () => {
      const t0 = 1_700_000_000_000;
      const state = createWorkerHealthState({ rpcPollerEnabled: true, now: t0 });
      state.lastRpcPollSuccessAt = t0 + 10_000;
      state.horizonStreamState = "connected";
      state.lastHorizonEventAt = t0 + 12_000;

      const res = evaluateWorkerHealth(state, t0 + 15_000);
      return (
        res.statusCode === 200 &&
        res.body.ok === true &&
        res.body.status === "ok" &&
        res.body.lastRpcPollSuccessAt === new Date(t0 + 10_000).toISOString() &&
        res.body.lastRpcPollAgeMs === 5_000 &&
        res.body.horizonStreamState === "connected" &&
        res.body.lastHorizonEventAt === new Date(t0 + 12_000).toISOString()
      );
    },
  ],

  [
    "RPC mode returns 200 at exact 120s boundary and 503 at 120s + 1ms",
    () => {
      const t0 = 1_700_000_000_000;
      const state = createWorkerHealthState({ rpcPollerEnabled: true, now: t0 });
      state.lastRpcPollSuccessAt = t0;

      const atBoundary = evaluateWorkerHealth(state, t0 + RPC_POLL_STALE_THRESHOLD_MS);
      const pastBoundary = evaluateWorkerHealth(state, t0 + RPC_POLL_STALE_THRESHOLD_MS + 1);

      return (
        atBoundary.statusCode === 200 &&
        atBoundary.body.ok === true &&
        pastBoundary.statusCode === 503 &&
        pastBoundary.body.ok === false &&
        pastBoundary.body.status === "unhealthy"
      );
    },
  ],

  [
    "shutting down forces 503 even with a fresh RPC poll",
    () => {
      const t0 = 1_700_000_000_000;
      const state = createWorkerHealthState({ rpcPollerEnabled: true, now: t0 });
      state.lastRpcPollSuccessAt = t0;
      state.shuttingDown = true;

      const res = evaluateWorkerHealth(state, t0 + 100);
      return (
        res.statusCode === 503 &&
        res.body.ok === false &&
        res.body.status === "shutting_down"
      );
    },
  ],

  [
    "Horizon-only mode returns 200 when connected and 503 when starting/error/closed",
    () => {
      const t0 = 1_700_000_000_000;
      const state = createWorkerHealthState({ rpcPollerEnabled: false, now: t0 });

      state.horizonStreamState = "starting";
      const starting = evaluateWorkerHealth(state, t0 + 100);

      state.horizonStreamState = "connected";
      const connected = evaluateWorkerHealth(state, t0 + 200);

      state.horizonStreamState = "error";
      const errored = evaluateWorkerHealth(state, t0 + 300);

      state.horizonStreamState = "closed";
      const closed = evaluateWorkerHealth(state, t0 + 400);

      return (
        starting.statusCode === 503 &&
        connected.statusCode === 200 &&
        errored.statusCode === 503 &&
        closed.statusCode === 503
      );
    },
  ],

  [
    "HTTP /healthz serves 503 -> 200 -> 503 transitions, HEAD, 405, and 404",
    async () => {
      let currentNow = 1_700_000_000_000;
      const state = createWorkerHealthState({ rpcPollerEnabled: true, now: currentNow });
      state.horizonStreamState = "connected";

      const { server, baseUrl } = await startEphemeralHealthServer(() => state, {
        now: () => currentNow,
      });

      try {
        // Before first RPC poll -> 503
        const resInitial = await fetch(`${baseUrl}/healthz`);
        assert(resInitial.status === 503, `expected 503, got ${resInitial.status}`);
        assert(
          resInitial.headers.get("content-type") === "application/json; charset=utf-8",
          "missing json content-type",
        );
        assert(resInitial.headers.get("cache-control") === "no-store", "missing no-store header");
        const bodyInitial = (await resInitial.json()) as {
          ok: boolean;
          lastRpcPollSuccessAt: string | null;
          horizonStreamState: string;
        };
        assert(bodyInitial.ok === false, "expected ok=false");
        assert(bodyInitial.lastRpcPollSuccessAt === null, "expected null timestamp");
        assert(bodyInitial.horizonStreamState === "connected", "expected connected horizon state");

        // After fresh RPC poll -> 200 (including with query string)
        state.lastRpcPollSuccessAt = currentNow;
        currentNow += 15_000;
        const resOk = await fetch(`${baseUrl}/healthz?probe=fly`);
        assert(resOk.status === 200, `expected 200, got ${resOk.status}`);
        const bodyOk = (await resOk.json()) as {
          ok: boolean;
          lastRpcPollAgeMs: number;
          horizonStreamState: string;
        };
        assert(bodyOk.ok === true, "expected ok=true");
        assert(bodyOk.lastRpcPollAgeMs === 15_000, `expected age 15000, got ${bodyOk.lastRpcPollAgeMs}`);

        // HEAD /healthz -> 200 with empty body
        const resHead = await fetch(`${baseUrl}/healthz`, { method: "HEAD" });
        assert(resHead.status === 200, `expected 200 on HEAD, got ${resHead.status}`);
        const headText = await resHead.text();
        assert(headText === "", "expected empty body for HEAD");

        // Stale past 120s -> 503
        currentNow = state.lastRpcPollSuccessAt + RPC_POLL_STALE_THRESHOLD_MS + 500;
        const resStale = await fetch(`${baseUrl}/healthz`);
        assert(resStale.status === 503, `expected 503 when stale, got ${resStale.status}`);

        // Unsupported method -> 405
        const resPost = await fetch(`${baseUrl}/healthz`, { method: "POST" });
        assert(resPost.status === 405, `expected 405 on POST, got ${resPost.status}`);
        assert(resPost.headers.get("allow") === "GET, HEAD", "missing allow header");

        // Unknown path -> 404
        const resNotFound = await fetch(`${baseUrl}/unknown`);
        assert(resNotFound.status === 404, `expected 404, got ${resNotFound.status}`);

        return true;
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  ],

  [
    "abortableSleep resolves immediately on abort and clears long timers",
    async () => {
      const alreadyAborted = new AbortController();
      alreadyAborted.abort();
      const tStartImmediate = Date.now();
      await abortableSleep(60_000, alreadyAborted.signal);
      assert(Date.now() - tStartImmediate < 100, "already-aborted sleep should resolve immediately");

      const controller = new AbortController();
      const tStartCancel = Date.now();
      const sleepPromise = abortableSleep(60_000, controller.signal);
      setTimeout(() => controller.abort(), 15);
      await sleepPromise;
      const elapsed = Date.now() - tStartCancel;
      assert(elapsed < 500, `aborted sleep took too long: ${elapsed}ms`);

      // Normal short sleep completes cleanly
      const normalController = new AbortController();
      await abortableSleep(10, normalController.signal);
      return true;
    },
  ],

  [
    "graceful shutdown closes HTTP server, aborts timers, closes Horizon stream, and is idempotent",
    async () => {
      const state = createWorkerHealthState({ rpcPollerEnabled: true });
      state.lastRpcPollSuccessAt = Date.now();
      state.horizonStreamState = "connected";
      const abortController = new AbortController();

      const { server } = await startEphemeralHealthServer(() => state);
      let horizonCloseCalls = 0;
      let completeCalls = 0;

      const pendingSleep = abortableSleep(60_000, abortController.signal);

      const shutdown = createShutdownController({
        abortController,
        healthState: state,
        getServer: () => server,
        getCloseHorizonStream: () => () => {
          horizonCloseCalls++;
        },
        onComplete: () => {
          completeCalls++;
        },
      });

      // Trigger twice concurrently to verify idempotency
      await Promise.all([shutdown("SIGTERM"), shutdown("SIGTERM")]);
      await pendingSleep;

      const postShutdown = evaluateWorkerHealth(state);
      return (
        state.shuttingDown === true &&
        abortController.signal.aborted === true &&
        postShutdown.statusCode === 503 &&
        postShutdown.body.status === "shutting_down" &&
        postShutdown.body.horizonStreamState === "closed" &&
        server.listening === false &&
        horizonCloseCalls === 1 &&
        completeCalls === 1
      );
    },
  ],

  [
    "graceful shutdown still closes HTTP server if Horizon stream close throws",
    async () => {
      const state = createWorkerHealthState({ rpcPollerEnabled: true });
      const abortController = new AbortController();
      const { server } = await startEphemeralHealthServer(() => state);

      const shutdown = createShutdownController({
        abortController,
        healthState: state,
        getServer: () => server,
        getCloseHorizonStream: () => () => {
          throw new Error("simulated close failure");
        },
      });

      await shutdown("SIGTERM");
      const postShutdown = evaluateWorkerHealth(state);
      return (
        state.shuttingDown === true &&
        postShutdown.body.horizonStreamState === "closed" &&
        server.listening === false
      );
    },
  ],
];

async function run() {
  let passed = 0;
  const failures: string[] = [];

  for (const [name, check] of CHECKS) {
    let ok = false;
    try {
      ok = await check();
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
      continue;
    }
    if (ok) passed++;
    else failures.push(`  ✗ ${name}`);
  }

  console.log(`stellar-stream-worker: ${passed}/${CHECKS.length} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

void run();
