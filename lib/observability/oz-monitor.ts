import { createHmac, timingSafeEqual } from "node:crypto";

export const WATCHED_POLICY_EVENTS = new Set([
  "ContractPausedEvent",
  "ContractUpgradedEvent",
  "AccountFrozenEvent",
  "ContractUnpausedEvent",
]);

export interface OzMonitorAlertPayload {
  eventName: string;
  contractId: string;
  txHash?: string;
  ledger?: number;
  details?: Record<string, unknown>;
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Constant-time verification of OpenZeppelin Monitor webhook requests.
 * Supports either `Authorization: Bearer <secret>` or `X-OZ-Signature: sha256=<hex>`.
 * Fails closed when `OZ_MONITOR_WEBHOOK_SECRET` is unset.
 */
export function verifyOzMonitorAuth(
  rawBody: string,
  headers: { authorization: string | null; signature: string | null },
  secretOverride?: string,
): boolean {
  const secret = secretOverride ?? process.env.OZ_MONITOR_WEBHOOK_SECRET?.trim();
  if (!secret) return false;

  if (headers.signature) {
    const expected =
      "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
    return safeEqual(headers.signature.trim(), expected);
  }

  if (headers.authorization) {
    return safeEqual(headers.authorization.trim(), `Bearer ${secret}`);
  }

  return false;
}

export function parseOzMonitorPayload(
  raw: unknown,
): OzMonitorAlertPayload | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "Payload must be a JSON object" };
  }
  const obj = raw as Record<string, unknown>;
  const eventName = typeof obj.eventName === "string" ? obj.eventName.trim() : "";
  const contractId = typeof obj.contractId === "string" ? obj.contractId.trim() : "";
  if (!eventName || !contractId) {
    return { error: "Missing required fields: eventName and contractId" };
  }
  return {
    eventName,
    contractId,
    txHash: typeof obj.txHash === "string" ? obj.txHash.trim() : undefined,
    ledger: typeof obj.ledger === "number" ? obj.ledger : undefined,
    details:
      obj.details && typeof obj.details === "object" && !Array.isArray(obj.details)
        ? (obj.details as Record<string, unknown>)
        : undefined,
  };
}
