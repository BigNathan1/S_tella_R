import { Address, Contract, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";

/**
 * Builds the exact `authorize_delegate` arguments for `contracts/tella-policy`
 * without signing or submitting anything.
 *
 * Kept apart from policy-contract.ts so the /demo client bundle can import it:
 * that module reaches the server-only secret envelope. policy-contract.ts
 * re-exports everything here.
 */

/** Mirrors MAX_ALLOWED_RECIPIENTS in contracts/tella-policy/src/lib.rs. */
export const MAX_ALLOWED_RECIPIENTS = 10;

/** Converts a decimal USDC amount string (up to 7 decimals) into i128 stroops. */
export function usdcToStroops(amount: string): bigint {
  const trimmed = amount.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(trimmed)) {
    throw new Error(`Invalid USDC amount for Stellar 7-decimal stroops: "${amount}"`);
  }
  const [whole, frac = ""] = trimmed.split(".");
  const padded = frac.padEnd(7, "0");
  return BigInt(whole) * BigInt(10_000_000) + BigInt(padded);
}

export interface DelegateForm {
  owner: string;
  delegate: string;
  maxSingle: string;
  dailyLimit: string;
  /** Unix seconds; 0 means the delegation never expires. */
  expiresAt: number;
  /** One address per line or comma. Empty means any recipient. */
  allowlist: string;
}

export type DelegateField = keyof DelegateForm;

export interface DelegateArg {
  name: string;
  type: string;
  value: string;
  xdr: string;
}

export type DelegatePreview =
  | { ok: true; args: DelegateArg[]; operationXdr: string }
  | { ok: false; errors: Partial<Record<DelegateField, string>> };

const I128_MAX = (BigInt(1) << BigInt(127)) - BigInt(1);

export function parseAllowlist(raw: string): string[] {
  return raw.split(/[\s,]+/).filter(Boolean);
}

function positiveStroops(amount: string): bigint | null {
  try {
    const stroops = usdcToStroops(amount);
    return stroops > BigInt(0) && stroops <= I128_MAX ? stroops : null;
  } catch {
    return null;
  }
}

function allowlistError(recipients: string[]): string | null {
  if (recipients.length > MAX_ALLOWED_RECIPIENTS) {
    return `At most ${MAX_ALLOWED_RECIPIENTS} recipients are allowed on-chain (got ${recipients.length}).`;
  }
  const bad = recipients.find((r) => !StrKey.isValidEd25519PublicKey(r));
  if (bad) return `Not a valid G... address: ${bad}`;
  if (new Set(recipients).size !== recipients.length) {
    return "The same recipient is listed twice.";
  }
  return null;
}

export function buildDelegatePreview(
  form: DelegateForm,
  contractId: string,
  nowSecs: number,
): DelegatePreview {
  const errors: Partial<Record<DelegateField, string>> = {};

  const owner = form.owner.trim();
  const delegate = form.delegate.trim();
  if (!StrKey.isValidEd25519PublicKey(owner)) {
    errors.owner = "Enter a valid Stellar G... address.";
  }
  if (!StrKey.isValidEd25519PublicKey(delegate)) {
    errors.delegate = "Enter a valid Stellar G... address.";
  }

  const amountError = "Enter a positive USDC amount with at most 7 decimals.";
  const maxSingle = positiveStroops(form.maxSingle);
  const dailyLimit = positiveStroops(form.dailyLimit);
  if (maxSingle === null) errors.maxSingle = amountError;
  if (dailyLimit === null) errors.dailyLimit = amountError;

  const { expiresAt } = form;
  if (!Number.isSafeInteger(expiresAt) || (expiresAt !== 0 && expiresAt <= nowSecs)) {
    errors.expiresAt = "Expiry must be in the future, or left empty for none.";
  }

  const recipients = parseAllowlist(form.allowlist);
  const recipientError = allowlistError(recipients);
  if (recipientError) errors.allowlist = recipientError;

  if (Object.keys(errors).length > 0 || maxSingle === null || dailyLimit === null) {
    return { ok: false, errors };
  }

  const inputs: Array<[string, string, string, xdr.ScVal]> = [
    ["owner", "Address", owner, new Address(owner).toScVal()],
    ["delegate", "Address", delegate, new Address(delegate).toScVal()],
    ["max_single", "i128", `${maxSingle} stroops`, nativeToScVal(maxSingle, { type: "i128" })],
    ["daily_limit", "i128", `${dailyLimit} stroops`, nativeToScVal(dailyLimit, { type: "i128" })],
    [
      "expires_at",
      "u64",
      expiresAt === 0 ? "0 (never expires)" : String(expiresAt),
      nativeToScVal(BigInt(expiresAt), { type: "u64" }),
    ],
    [
      "allowed_recipients",
      "Vec<Address>",
      recipients.length === 0 ? "[] (any recipient)" : `[${recipients.join(", ")}]`,
      xdr.ScVal.scvVec(recipients.map((r) => new Address(r).toScVal())),
    ],
  ];

  const operation = new Contract(contractId).call(
    "authorize_delegate",
    ...inputs.map(([, , , scVal]) => scVal),
  );

  return {
    ok: true,
    args: inputs.map(([name, type, value, scVal]) => ({
      name,
      type,
      value,
      xdr: scVal.toXDR("base64"),
    })),
    operationXdr: operation.toXDR("base64"),
  };
}
