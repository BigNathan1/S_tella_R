import { StrKey } from "@stellar/stellar-sdk";

/**
 * CAP-71 bounded AI-agent delegate command parsing & validation for `/delegate`
 * and `/revoke-delegate`. Always paired with out-of-band `/confirm/[token]`
 * Passkey/PIN confirmation — never executed from chat text alone.
 */

export interface ParsedDelegateRequest {
  delegateAddress: string;
  maxSingleUsdc: number;
  dailyLimitUsdc: number;
  maxSingleStroops: bigint;
  dailyLimitStroops: bigint;
  expiryHours: number;
  expiresAt: number;
}

export function parseDelegateArgs(
  rawArgs: string,
  nowSecs: number = Math.floor(Date.now() / 1000),
): ParsedDelegateRequest | { error: string } {
  const parts = rawArgs.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 3) {
    return {
      error:
        "Usage: `/delegate <G... address> <max_single USDC> <daily_limit USDC> [expiry_hours]`\nExample: `/delegate G... 25 100 24`",
    };
  }

  const [delegateAddress, singleRaw, dailyRaw, expiryRaw = "24"] = parts;
  if (!StrKey.isValidEd25519PublicKey(delegateAddress)) {
    return { error: "Invalid delegate address — must be a Stellar `G...` public key." };
  }

  const maxSingleUsdc = Number(singleRaw);
  const dailyLimitUsdc = Number(dailyRaw);
  const expiryHours = Number(expiryRaw);

  if (!Number.isFinite(maxSingleUsdc) || maxSingleUsdc <= 0) {
    return { error: "Single-transaction cap must be a positive USDC amount." };
  }
  if (!Number.isFinite(dailyLimitUsdc) || dailyLimitUsdc <= 0) {
    return { error: "Daily cap must be a positive USDC amount." };
  }
  if (dailyLimitUsdc < maxSingleUsdc) {
    return { error: "Daily cap must be greater than or equal to the single-transaction cap." };
  }
  if (!Number.isFinite(expiryHours) || expiryHours < 0 || expiryHours > 24 * 365) {
    return { error: "Expiry hours must be between 0 (no expiry) and 8760 (1 year)." };
  }

  return {
    delegateAddress,
    maxSingleUsdc,
    dailyLimitUsdc,
    maxSingleStroops: BigInt(Math.round(maxSingleUsdc * 10_000_000)),
    dailyLimitStroops: BigInt(Math.round(dailyLimitUsdc * 10_000_000)),
    expiryHours,
    expiresAt: expiryHours === 0 ? 0 : nowSecs + Math.round(expiryHours * 3600),
  };
}

export function parseRevokeDelegateArgs(
  rawArgs: string,
): { delegateAddress: string } | { error: string } {
  const delegateAddress = rawArgs.trim().split(/\s+/)[0] || "";
  if (!StrKey.isValidEd25519PublicKey(delegateAddress)) {
    return {
      error:
        "Usage: `/revoke-delegate <G... address>` — provide a valid Stellar `G...` public key.",
    };
  }
  return { delegateAddress };
}
