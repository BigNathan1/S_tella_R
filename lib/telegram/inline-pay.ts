/**
 * Telegram inline query (`@TellaStellarBot request 10` / `@TellaStellarBot 5 USDC`)
 * and `/start pay_<handle>_<amount>` deep-link parsing & validation.
 */

const AMOUNT_RE = /^(?:request\s+)?(\d+(?:\.\d{1,2})?)(?:\s*usdc)?$/i;
const HANDLE_RE = /^[A-Za-z0-9_]{3,32}$/;

export function parseInlinePaymentQuery(
  rawQuery: string,
): { amountUsdc: string } | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;
  const match = AMOUNT_RE.exec(trimmed);
  if (!match) return null;
  const amountStr = match[1];
  const numeric = Number(amountStr);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return { amountUsdc: amountStr };
}

export function buildPayDeepLink(
  handle: string,
  amountUsdc: string,
  botUsername = process.env.TELEGRAM_BOT_USERNAME || "TellaStellarBot",
): string {
  const cleanHandle = handle.replace(/^@/, "").trim();
  if (!HANDLE_RE.test(cleanHandle)) {
    throw new Error(`Invalid Telegram handle: ${handle}`);
  }
  if (!parseInlinePaymentQuery(amountUsdc)) {
    throw new Error(`Invalid USDC amount: ${amountUsdc}`);
  }
  const encodedAmount = amountUsdc.replace(".", "_");
  return `https://t.me/${botUsername}?start=pay_${cleanHandle}_${encodedAmount}`;
}

export function parsePayStartPayload(
  rawPayload: string,
): { handle: string; amountUsdc: string } | null {
  const trimmed = rawPayload.trim();
  if (!trimmed.startsWith("pay_")) return null;
  const rest = trimmed.slice(4);
  if (/_\d+_\d{3,}$/.test(rest)) return null;
  // Amount is either `<int>` or `<int>_<1-2 decimals>` at the end
  const decimalMatch = /^([A-Za-z0-9_]{3,32})_(\d+)_(\d{1,2})$/.exec(rest);
  if (decimalMatch) {
    const [, handle, whole, frac] = decimalMatch;
    const amountUsdc = `${whole}.${frac}`;
    if (Number(amountUsdc) > 0) return { handle, amountUsdc };
    return null;
  }
  const intMatch = /^([A-Za-z0-9_]{3,32})_(\d+)$/.exec(rest);
  if (intMatch) {
    const [, handle, whole] = intMatch;
    if (Number(whole) > 0) return { handle, amountUsdc: whole };
    return null;
  }
  return null;
}
