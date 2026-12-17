/**
 * Retry-wallets cron telemetry & stuck-wallet detection tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import {
  isSponsorLowBalanceError,
  isWalletStuckPastThreshold,
  summarizeRetryTelemetry,
} from "./provision";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");

const CHECKS: [string, () => boolean][] = [
  [
    "empty batch produces zeroed telemetry shape",
    () => {
      const t = summarizeRetryTelemetry(0, []);
      return (
        t.checked === 0 &&
        t.attempted === 0 &&
        t.succeeded === 0 &&
        t.failed === 0 &&
        t.skippedActive === 0 &&
        t.sponsorLowBalance === false &&
        t.stuckOver10m === 0
      );
    },
  ],
  [
    "already-active wallets are skipped without inflating attempted count",
    () => {
      const t = summarizeRetryTelemetry(3, [
        { status: "skipped_active", sponsorLowBalance: false, remainedStuckOver10m: false },
        { status: "succeeded", sponsorLowBalance: false, remainedStuckOver10m: false },
        { status: "failed", sponsorLowBalance: true, remainedStuckOver10m: true },
      ]);
      return (
        t.checked === 3 &&
        t.skippedActive === 1 &&
        t.attempted === 2 &&
        t.succeeded === 1 &&
        t.recovered === 1 &&
        t.failed === 1 &&
        t.stillFailing === 1 &&
        t.sponsorLowBalance === true &&
        t.stuckOver10m === 1
      );
    },
  ],
  [
    "detects Horizon op_low_reserve and tx_insufficient_balance sponsor errors",
    () =>
      isSponsorLowBalanceError(new Error("Transaction failed: op_low_reserve")) &&
      isSponsorLowBalanceError({ result_codes: { transaction: "tx_insufficient_balance" } }) &&
      !isSponsorLowBalanceError(new Error("Network timeout")),
  ],
  [
    "flags unactivated wallets older than 10 minutes and ignores active or fresh ones",
    () =>
      isWalletStuckPastThreshold(
        { wallet_status: "pending", updated_at: "2026-12-17T11:48:00.000Z" },
        NOW,
      ) &&
      !isWalletStuckPastThreshold(
        { wallet_status: "pending", updated_at: "2026-12-17T11:55:00.000Z" },
        NOW,
      ) &&
      !isWalletStuckPastThreshold(
        { wallet_status: "active", updated_at: "2026-12-17T10:00:00.000Z" },
        NOW,
      ),
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  try {
    if (fn()) passed++;
    else failures.push(`  ✗ ${name}`);
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
  }
}

console.log(`retry-telemetry: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
