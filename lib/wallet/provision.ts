import {
  generateWallet,
  fundTestnetAccountIfNeeded,
  establishUsdcTrustline,
} from "@/lib/wallet/stellar";
import {
  markWalletPending,
  saveWalletKeys,
  setWalletActive,
  markWalletFailed,
  findUserById,
} from "@/lib/users/repository";

export const STUCK_PENDING_WALLET_THRESHOLD_MS = 10 * 60 * 1000;

export interface WalletProvisionAttemptResult {
  status: "skipped_active" | "succeeded" | "failed";
  sponsorLowBalance: boolean;
}

export interface RetryWalletsTelemetry {
  checked: number;
  skippedActive: number;
  attempted: number;
  succeeded: number;
  failed: number;
  sponsorLowBalance: boolean;
  stuckOver10m: number;
  recovered: number;
  stillFailing: number;
}

/**
 * Detects Horizon / Soroban sponsor reserve or balance exhaustion errors so
 * `/api/cron/retry-wallets` can flag `sponsorLowBalance` explicitly.
 */
export function isSponsorLowBalanceError(err: unknown): boolean {
  const parts: string[] = [];
  if (err instanceof Error) {
    parts.push(err.message);
  } else if (typeof err === "string") {
    parts.push(err);
  }
  if (err && typeof err === "object") {
    try {
      parts.push(JSON.stringify(err));
    } catch {
      // Ignore circular references on opaque SDK errors.
    }
  }
  const haystack = parts.join(" ").toLowerCase();
  return (
    haystack.includes("op_low_reserve") ||
    haystack.includes("tx_insufficient_balance") ||
    haystack.includes("op_underfunded") ||
    haystack.includes("insufficient_balance") ||
    haystack.includes("sponsor_low_balance")
  );
}

/**
 * Returns true when an unactivated user record has remained in `pending` or
 * `failed` longer than 10 minutes (`STUCK_PENDING_WALLET_THRESHOLD_MS`).
 */
export function isWalletStuckPastThreshold(
  user: {
    wallet_status: string;
    created_at?: string | null;
    updated_at?: string | null;
  },
  nowMs: number = Date.now(),
): boolean {
  if (user.wallet_status === "active") return false;
  const tsRaw = user.updated_at || user.created_at;
  if (!tsRaw) return false;
  const parsed = Date.parse(tsRaw);
  if (!Number.isFinite(parsed)) return false;
  return nowMs - parsed > STUCK_PENDING_WALLET_THRESHOLD_MS;
}

export function summarizeRetryTelemetry(
  checked: number,
  outcomes: readonly {
    status: "skipped_active" | "succeeded" | "failed";
    sponsorLowBalance: boolean;
    remainedStuckOver10m: boolean;
  }[],
): RetryWalletsTelemetry {
  let skippedActive = 0;
  let attempted = 0;
  let succeeded = 0;
  let failed = 0;
  let sponsorLowBalance = false;
  let stuckOver10m = 0;

  for (const item of outcomes) {
    if (item.status === "skipped_active") {
      skippedActive++;
      continue;
    }
    attempted++;
    if (item.status === "succeeded") {
      succeeded++;
    } else {
      failed++;
      if (item.remainedStuckOver10m) stuckOver10m++;
    }
    if (item.sponsorLowBalance) sponsorLowBalance = true;
  }

  return {
    checked,
    skippedActive,
    attempted,
    succeeded,
    failed,
    sponsorLowBalance,
    stuckOver10m,
    recovered: succeeded,
    stillFailing: failed,
  };
}

/**
 * Detailed variant of `provisionWalletForUser` used by `/api/cron/retry-wallets`
 * so already-activated wallets are skipped idempotently and sponsor reserve
 * exhaustion is reported in telemetry.
 */
export async function provisionWalletForUserDetailed(
  userId: string,
): Promise<WalletProvisionAttemptResult> {
  try {
    const existing = await findUserById(userId);
    if (existing?.wallet_status === "active" && existing.wallet_address) {
      return { status: "skipped_active", sponsorLowBalance: false };
    }

    await markWalletPending(userId);

    let address: string;
    let secretCiphertext: string;

    if (existing?.wallet_address && existing.stellar_secret_ciphertext) {
      address = existing.wallet_address;
      secretCiphertext = existing.stellar_secret_ciphertext;
    } else {
      const generated = generateWallet();
      address = generated.address;
      secretCiphertext = generated.secretCiphertext;
      await saveWalletKeys({ userId, address, secretCiphertext });
    }

    await fundTestnetAccountIfNeeded(address, secretCiphertext);
    await establishUsdcTrustline(address, secretCiphertext);
    await setWalletActive({ userId, address });

    return { status: "succeeded", sponsorLowBalance: false };
  } catch (err) {
    const sponsorLowBalance = isSponsorLowBalanceError(err);
    console.error("[wallet] provisioning failed", {
      userId,
      sponsorLowBalance,
      err,
    });
    try {
      await markWalletFailed(userId);
    } catch (markErr) {
      console.error("[wallet] markWalletFailed also failed", {
        userId,
        markErr,
      });
    }
    return { status: "failed", sponsorLowBalance };
  }
}

export async function provisionWalletForUser(
  userId: string,
): Promise<boolean> {
  const res = await provisionWalletForUserDetailed(userId);
  return res.status === "succeeded" || res.status === "skipped_active";
}
