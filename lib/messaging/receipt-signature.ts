import { createHmac, timingSafeEqual } from "node:crypto";

export interface ReceiptImageParams {
  amount: string;
  token: string;
  sender: string;
  balances?: string;
}

function signingSecret(): string | null {
  return (
    process.env.RECEIPT_SIGNING_SECRET?.trim() ||
    process.env.STELLAR_STREAM_WORKER_SECRET?.trim() ||
    null
  );
}

function canonicalPayload(params: ReceiptImageParams): string {
  return [
    params.amount,
    params.token,
    params.sender,
    params.balances ?? "",
  ].join("\n");
}

export function signReceiptParams(
  params: ReceiptImageParams,
  secretOverride?: string,
): string | null {
  const secret = secretOverride ?? signingSecret();
  if (!secret) return null;
  return createHmac("sha256", secret)
    .update(canonicalPayload(params))
    .digest("hex");
}

export function verifyReceiptSignature(
  params: ReceiptImageParams,
  providedSig: string | null,
  secretOverride?: string,
): boolean {
  const expected = signReceiptParams(params, secretOverride);
  if (!expected || !providedSig) return false;
  const a = Buffer.from(providedSig.trim());
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function buildSignedReceiptImageUrl(
  baseUrl: string,
  params: ReceiptImageParams,
  secretOverride?: string,
): string {
  const url = new URL(`${baseUrl.replace(/\/$/, "")}/api/notifications/received-image`);
  url.searchParams.set("amount", params.amount);
  url.searchParams.set("token", params.token);
  url.searchParams.set("sender", params.sender);
  if (params.balances) url.searchParams.set("balances", params.balances);
  const sig = signReceiptParams(params, secretOverride);
  if (sig) url.searchParams.set("sig", sig);
  return url.toString();
}
