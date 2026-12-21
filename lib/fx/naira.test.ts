/**
 * Deterministic unit tests for lib/fx/naira.ts.
 * Covers exchange-rate caching, stale-cache fallback, upstream HTTP 500 &
 * timeout errors, invalid payload handling, and NGN/USDC conversion/formatting.
 *
 * Runner-free — executed by `pnpm test`. Exits non-zero on any failure.
 */

import assert from "node:assert/strict";
import {
  CACHE_TTL_MS,
  FALLBACK_RATE,
  FALLBACK_URL,
  PRIMARY_URL,
  formatNaira,
  getUsdToNgnRate,
  ngnToUsd,
  resetUsdToNgnRateCache,
  usdToNgn,
} from "./naira";

const originalFetch = globalThis.fetch;
const originalDateNow = Date.now;
const originalConsoleWarn = console.warn;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function errorResponse(status = 500): Response {
  return new Response("upstream error", { status });
}

function timeoutError(): Error {
  return new DOMException("The operation was aborted due to timeout", "TimeoutError");
}

async function withMockEnv(
  fn: (env: {
    setNow: (ms: number) => void;
    setFetch: (impl: typeof fetch) => void;
    warnCalls: unknown[][];
  }) => Promise<void>,
): Promise<void> {
  let fakeNow = 1_700_000_000_000;
  const warnCalls: unknown[][] = [];

  resetUsdToNgnRateCache();
  Date.now = () => fakeNow;
  console.warn = (...args: unknown[]) => {
    warnCalls.push(args);
  };

  try {
    await fn({
      setNow: (ms: number) => {
        fakeNow = ms;
      },
      setFetch: (impl: typeof fetch) => {
        globalThis.fetch = impl;
      },
      warnCalls,
    });
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
    console.warn = originalConsoleWarn;
    resetUsdToNgnRateCache();
  }
}

type TestCase = [string, () => Promise<void> | void];

const TESTS: TestCase[] = [
  [
    "fetches primary URL with an AbortSignal and caches result within TTL",
    async () => {
      await withMockEnv(async ({ setNow, setFetch }) => {
        const calls: Array<{ url: string; hasSignal: boolean }> = [];
        setFetch(async (input, init) => {
          calls.push({
            url: String(input),
            hasSignal: init?.signal instanceof AbortSignal,
          });
          return jsonResponse({ date: "2026-01-01", ngn: 1525.5 });
        });

        const first = await getUsdToNgnRate();
        assert.equal(first, 1525.5);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, PRIMARY_URL);
        assert.equal(calls[0].hasSignal, true);

        // Within TTL: must serve from cache without hitting fetch again.
        setNow(1_700_000_000_000 + CACHE_TTL_MS - 1);
        const second = await getUsdToNgnRate();
        assert.equal(second, 1525.5);
        assert.equal(calls.length, 1);
      });
    },
  ],
  [
    "refetches after cache TTL expires",
    async () => {
      await withMockEnv(async ({ setNow, setFetch }) => {
        let count = 0;
        setFetch(async () => {
          count += 1;
          return jsonResponse({ ngn: count === 1 ? 1500 : 1580 });
        });

        assert.equal(await getUsdToNgnRate(), 1500);

        setNow(1_700_000_000_000 + CACHE_TTL_MS);
        assert.equal(await getUsdToNgnRate(), 1580);
        assert.equal(count, 2);
      });
    },
  ],
  [
    "falls back to mirror URL when primary returns HTTP 500",
    async () => {
      await withMockEnv(async ({ setFetch }) => {
        const requestedUrls: string[] = [];
        setFetch(async (input) => {
          const url = String(input);
          requestedUrls.push(url);
          if (url === PRIMARY_URL) return errorResponse(500);
          if (url === FALLBACK_URL) return jsonResponse({ ngn: 1540 });
          throw new Error(`unexpected URL: ${url}`);
        });

        const rate = await getUsdToNgnRate();
        assert.equal(rate, 1540);
        assert.deepEqual(requestedUrls, [PRIMARY_URL, FALLBACK_URL]);
      });
    },
  ],
  [
    "falls back to mirror URL when primary times out",
    async () => {
      await withMockEnv(async ({ setFetch, warnCalls }) => {
        const requestedUrls: string[] = [];
        setFetch(async (input) => {
          const url = String(input);
          requestedUrls.push(url);
          if (url === PRIMARY_URL) throw timeoutError();
          if (url === FALLBACK_URL) return jsonResponse({ ngn: 1565 });
          throw new Error(`unexpected URL: ${url}`);
        });

        const rate = await getUsdToNgnRate();
        assert.equal(rate, 1565);
        assert.deepEqual(requestedUrls, [PRIMARY_URL, FALLBACK_URL]);
        assert.equal(warnCalls.length, 1);
      });
    },
  ],
  [
    "falls back to hardcoded rate on cold cache when both upstreams return 500",
    async () => {
      await withMockEnv(async ({ setFetch }) => {
        const requestedUrls: string[] = [];
        setFetch(async (input) => {
          requestedUrls.push(String(input));
          return errorResponse(500);
        });

        const rate = await getUsdToNgnRate();
        assert.equal(rate, FALLBACK_RATE);
        assert.deepEqual(requestedUrls, [PRIMARY_URL, FALLBACK_URL]);
      });
    },
  ],
  [
    "falls back to hardcoded rate on cold cache when both upstreams time out",
    async () => {
      await withMockEnv(async ({ setFetch, warnCalls }) => {
        setFetch(async () => {
          throw timeoutError();
        });

        const rate = await getUsdToNgnRate();
        assert.equal(rate, FALLBACK_RATE);
        assert.equal(warnCalls.length, 2);
      });
    },
  ],
  [
    "returns stale cached rate when cache expires and both upstreams fail, then recovers",
    async () => {
      await withMockEnv(async ({ setNow, setFetch }) => {
        let mode: "initial" | "outage" | "recovered" = "initial";
        setFetch(async () => {
          if (mode === "initial") return jsonResponse({ ngn: 1495 });
          if (mode === "outage") return errorResponse(500);
          return jsonResponse({ ngn: 1610 });
        });

        // Populate live cache
        assert.equal(await getUsdToNgnRate(), 1495);

        // Expire cache during an upstream outage -> must keep stale 1495, not 1600
        mode = "outage";
        setNow(1_700_000_000_000 + CACHE_TTL_MS + 1_000);
        assert.equal(await getUsdToNgnRate(), 1495);

        // Upstream recovers -> because fetchedAt wasn't refreshed on stale fallback,
        // the next call immediately picks up the fresh live rate.
        mode = "recovered";
        setNow(1_700_000_000_000 + CACHE_TTL_MS + 2_000);
        assert.equal(await getUsdToNgnRate(), 1610);
      });
    },
  ],
  [
    "rejects non-positive, non-finite, and malformed upstream payloads",
    async () => {
      const badPayloads: unknown[] = [
        { ngn: 0 },
        { ngn: -1500 },
        { ngn: "1550" },
        { ngn: null },
        {},
      ];

      for (const payload of badPayloads) {
        await withMockEnv(async ({ setFetch }) => {
          setFetch(async (input) => {
            if (String(input) === PRIMARY_URL) return jsonResponse(payload);
            return jsonResponse({ ngn: 1575 });
          });

          assert.equal(await getUsdToNgnRate(), 1575);
        });
      }

      // Malformed JSON triggers catch path and falls back to mirror.
      await withMockEnv(async ({ setFetch, warnCalls }) => {
        setFetch(async (input) => {
          if (String(input) === PRIMARY_URL) {
            return new Response("not-json", { status: 200 });
          }
          return jsonResponse({ ngn: 1590 });
        });

        assert.equal(await getUsdToNgnRate(), 1590);
        assert.equal(warnCalls.length, 1);
      });
    },
  ],
  [
    "usdToNgn and ngnToUsd convert cleanly across integer and fractional amounts",
    () => {
      assert.equal(usdToNgn(10, 1550), 15500);
      assert.equal(usdToNgn(0.5, 1600), 800);
      assert.equal(usdToNgn(0, 1600), 0);

      assert.equal(ngnToUsd(16000, 1600), 10);
      assert.equal(ngnToUsd(2400, 1600), 1.5);
      assert.equal(ngnToUsd(0, 1600), 0);
    },
  ],
  [
    "formatNaira formats NGN currency with grouping and whole-Naira rounding",
    () => {
      assert.equal(formatNaira(0), "₦0");
      assert.equal(formatNaira(1600), "₦1,600");
      assert.equal(formatNaira(1599.6), "₦1,600");
      assert.equal(formatNaira(1599.4), "₦1,599");
      assert.equal(formatNaira(1250000), "₦1,250,000");
    },
  ],
];

async function run() {
  let passed = 0;
  const failures: string[] = [];

  for (const [name, fn] of TESTS) {
    try {
      await fn();
      passed += 1;
    } catch (err) {
      failures.push(
        `  FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  console.log(`fx/naira: ${passed}/${TESTS.length} passed`);
  if (failures.length > 0) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

run();
