/**
 * Unit tests for the Tella Stellar CLI CAP-71 delegate inspector (`scripts/tella-cli.ts`).
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import { Keypair } from "@stellar/stellar-sdk";
import {
  formatDelegateExpiry,
  formatDelegateInspection,
  formatUnixTimestampIso,
  parseDelegateArgs,
  stroopsToUsdc,
} from "./tella-cli";

const OWNER = Keypair.random().publicKey();
const DELEGATE = Keypair.random().publicKey();
const RECIPIENT = Keypair.random().publicKey();
const SAMPLE_CONTRACT =
  "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L";
const SAMPLE_SECRET = Keypair.random().secret();

function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    saved[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function throwsMatching(fn: () => unknown, pattern: RegExp): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return pattern.test(msg);
  }
}

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "parses valid --owner and --delegate with default TESTNET network",
    () =>
      withEnv({ STELLAR_NETWORK: undefined }, () => {
        const parsed = parseDelegateArgs([
          "--owner",
          OWNER,
          "--delegate",
          DELEGATE,
        ]);
        return (
          parsed.owner === OWNER &&
          parsed.delegate === DELEGATE &&
          parsed.network === "TESTNET"
        );
      }),
  ],
  [
    "parses --network mainnet as PUBLIC",
    () => {
      const parsed = parseDelegateArgs([
        "--owner",
        OWNER,
        "--delegate",
        DELEGATE,
        "--network",
        "mainnet",
      ]);
      return parsed.network === "PUBLIC";
    },
  ],
  [
    "parses --network public as PUBLIC and testnet as TESTNET",
    () =>
      parseDelegateArgs([
        "--owner",
        OWNER,
        "--delegate",
        DELEGATE,
        "--network",
        "public",
      ]).network === "PUBLIC" &&
      parseDelegateArgs([
        "--owner",
        OWNER,
        "--delegate",
        DELEGATE,
        "--network",
        "testnet",
      ]).network === "TESTNET",
  ],
  [
    "honors STELLAR_NETWORK=PUBLIC when --network flag is omitted",
    () =>
      withEnv({ STELLAR_NETWORK: "PUBLIC" }, () => {
        const parsed = parseDelegateArgs([
          "--owner",
          OWNER,
          "--delegate",
          DELEGATE,
        ]);
        return parsed.network === "PUBLIC";
      }),
  ],
  [
    "rejects missing --owner flag",
    () =>
      throwsMatching(
        () => parseDelegateArgs(["--delegate", DELEGATE]),
        /Missing --owner flag/,
      ),
  ],
  [
    "rejects missing --delegate flag",
    () =>
      throwsMatching(
        () => parseDelegateArgs(["--owner", OWNER]),
        /Missing --delegate flag/,
      ),
  ],
  [
    "rejects --owner followed immediately by another flag",
    () =>
      throwsMatching(
        () => parseDelegateArgs(["--owner", "--delegate", DELEGATE]),
        /Missing --owner flag/,
      ),
  ],
  [
    "rejects malformed --owner StrKey",
    () =>
      throwsMatching(
        () => parseDelegateArgs(["--owner", "not-a-key", "--delegate", DELEGATE]),
        /Invalid --owner Stellar StrKey/,
      ),
  ],
  [
    "rejects C... contract ID as --owner",
    () =>
      throwsMatching(
        () =>
          parseDelegateArgs([
            "--owner",
            SAMPLE_CONTRACT,
            "--delegate",
            DELEGATE,
          ]),
        /Invalid --owner Stellar StrKey/,
      ),
  ],
  [
    "rejects S... secret key as --delegate",
    () =>
      throwsMatching(
        () =>
          parseDelegateArgs(["--owner", OWNER, "--delegate", SAMPLE_SECRET]),
        /Invalid --delegate Stellar StrKey/,
      ),
  ],
  [
    "rejects malformed --delegate StrKey",
    () =>
      throwsMatching(
        () => parseDelegateArgs(["--owner", OWNER, "--delegate", "GBADKEY"]),
        /Invalid --delegate Stellar StrKey/,
      ),
  ],
  [
    "formats expires_at=0 as active with null ISO timestamp (no expiry)",
    () => {
      const info = formatDelegateExpiry(BigInt(0), Date.UTC(2026, 11, 20));
      return (
        info.expiresAt === "0" &&
        info.expiresAtIso === null &&
        info.status === "active"
      );
    },
  ],
  [
    "formats future expires_at as ISO-8601 UTC + active",
    () => {
      const nowMs = Date.UTC(2026, 11, 20, 10, 0, 0);
      const expiresAt = BigInt(Date.UTC(2026, 11, 21, 10, 0, 0) / 1000);
      const info = formatDelegateExpiry(expiresAt, nowMs);
      return (
        info.expiresAt === expiresAt.toString() &&
        info.expiresAtIso === "2026-12-21T10:00:00.000Z" &&
        info.status === "active"
      );
    },
  ],
  [
    "formats exact boundary now === expires_at as expired (matches contract now >= expires_at)",
    () => {
      const tsMs = Date.UTC(2026, 11, 20, 10, 0, 0);
      const expiresAt = BigInt(tsMs / 1000);
      const info = formatDelegateExpiry(expiresAt, tsMs);
      return (
        info.expiresAtIso === "2026-12-20T10:00:00.000Z" &&
        info.status === "expired"
      );
    },
  ],
  [
    "formats past expires_at as ISO-8601 UTC + expired",
    () => {
      const nowMs = Date.UTC(2026, 11, 20, 10, 0, 0);
      const expiresAt = BigInt(Date.UTC(2026, 11, 19, 23, 59, 59) / 1000);
      const info = formatDelegateExpiry(expiresAt, nowMs);
      return (
        info.expiresAtIso === "2026-12-19T23:59:59.000Z" &&
        info.status === "expired"
      );
    },
  ],
  [
    "handles huge u64 expires_at beyond JS Date range without throwing",
    () => {
      const maxU64 = BigInt("18446744073709551615");
      const info = formatDelegateExpiry(maxU64, Date.UTC(2026, 11, 20));
      return (
        info.expiresAt === "18446744073709551615" &&
        info.expiresAtIso === null &&
        info.status === "active"
      );
    },
  ],
  [
    "formatUnixTimestampIso returns null for 0 and UTC ISO string for positive unix seconds",
    () =>
      formatUnixTimestampIso(BigInt(0)) === null &&
      formatUnixTimestampIso(BigInt(1_700_000_000)) ===
        "2023-11-14T22:13:20.000Z",
  ],
  [
    "stroopsToUsdc formats zero, whole, fractional, large BigInt, and negative stroops",
    () =>
      stroopsToUsdc(BigInt(0)) === "0" &&
      stroopsToUsdc(BigInt(250_000_000)) === "25" &&
      stroopsToUsdc(BigInt(12_500_000)) === "1.25" &&
      stroopsToUsdc(BigInt(1)) === "0.0000001" &&
      stroopsToUsdc(BigInt("900719925474099312")) ===
        "90071992547.4099312" &&
      stroopsToUsdc(BigInt(-5_000_000)) === "-0.5",
  ],
  [
    "formatDelegateInspection formats active policy and daily spend window",
    () => {
      const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
      const expiresAt = BigInt(Date.UTC(2026, 11, 25, 0, 0, 0) / 1000);
      const windowStart = BigInt(Date.UTC(2026, 11, 20, 0, 0, 0) / 1000);
      const res = formatDelegateInspection({
        network: "TESTNET",
        contractId: SAMPLE_CONTRACT,
        owner: OWNER,
        delegate: DELEGATE,
        rawPolicy: {
          max_single: BigInt(50_000_000),
          daily_limit: BigInt(200_000_000),
          expires_at: expiresAt,
          allowed_recipients: [RECIPIENT],
        },
        rawDailySpend: {
          window_start: windowStart,
          spent: BigInt(15_500_000),
        },
        nowMs,
      });
      return (
        res.standard === "CAP-71 / Protocol 30" &&
        res.status === "active" &&
        res.delegatePolicy !== null &&
        res.delegatePolicy.max_single === "50000000" &&
        res.delegatePolicy.max_single_usdc === "5" &&
        res.delegatePolicy.daily_limit === "200000000" &&
        res.delegatePolicy.daily_limit_usdc === "20" &&
        res.delegatePolicy.expires_at_iso === "2026-12-25T00:00:00.000Z" &&
        res.delegatePolicy.status === "active" &&
        res.delegatePolicy.allowed_recipients.length === 1 &&
        res.delegatePolicy.allowed_recipients[0] === RECIPIENT &&
        res.dailySpend !== null &&
        res.dailySpend.window_start_iso === "2026-12-20T00:00:00.000Z" &&
        res.dailySpend.spent === "15500000" &&
        res.dailySpend.spent_usdc === "1.55"
      );
    },
  ],
  [
    "formatDelegateInspection marks expired delegate policy as expired",
    () => {
      const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
      const expiresAt = BigInt(Date.UTC(2026, 11, 19, 12, 0, 0) / 1000);
      const res = formatDelegateInspection({
        network: "PUBLIC",
        contractId: SAMPLE_CONTRACT,
        owner: OWNER,
        delegate: DELEGATE,
        rawPolicy: {
          max_single: BigInt(0),
          daily_limit: BigInt(0),
          expires_at: expiresAt,
          allowed_recipients: [],
        },
        rawDailySpend: {
          window_start: BigInt(0),
          spent: BigInt(0),
        },
        nowMs,
      });
      return (
        res.status === "expired" &&
        res.delegatePolicy?.status === "expired" &&
        res.delegatePolicy?.expires_at_iso === "2026-12-19T12:00:00.000Z" &&
        res.dailySpend?.window_start_iso === null &&
        res.dailySpend?.spent_usdc === "0"
      );
    },
  ],
  [
    "formatDelegateInspection handles unauthorized delegate (null/undefined policy)",
    () => {
      const res = formatDelegateInspection({
        network: "TESTNET",
        contractId: SAMPLE_CONTRACT,
        owner: OWNER,
        delegate: DELEGATE,
        rawPolicy: undefined,
        rawDailySpend: {
          window_start: BigInt(0),
          spent: BigInt(0),
        },
      });
      return (
        res.status === "not_authorized" &&
        res.delegatePolicy === null &&
        res.dailySpend !== null &&
        res.dailySpend.window_start === "0" &&
        res.dailySpend.window_start_iso === null &&
        res.dailySpend.spent === "0" &&
        res.dailySpend.spent_usdc === "0"
      );
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  let ok = false;
  try {
    ok = fn();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`tella-cli: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
