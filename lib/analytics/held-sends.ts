import type { HeldSendState } from "@/lib/supabase/types";

export type HeldSendFilter = "all" | "active" | "released" | "cancelled" | "issues";

export interface HeldSendCounts {
  total: number;
  holding: number;
  executing: number;
  sent: number;
  cancelled: number;
  failed: number;
  unknown: number;
  holdingVolumeUsdc: number;
}

export interface AdminHeldSendRow {
  id: string;
  /** Truncated sender wallet address only (PII masked). */
  senderAddress: string;
  /** Truncated recipient wallet address only (PII masked). */
  recipientAddress: string;
  amountUsdc: number;
  state: HeldSendState;
  authorizedAt: string;
  releaseAt: string;
  cancelledAt: string | null;
  cancelledBy: string | null;
  onchainHoldId: string | null;
  createdAt: string;
}

export interface HeldSendsSummary {
  counts: HeldSendCounts;
  recent: AdminHeldSendRow[];
  filter: HeldSendFilter;
}

export interface RawHeldSendRow {
  id: string;
  payload?: {
    amount?: unknown;
    recipientAddress?: string | null;
  } | null;
  authorized_at: string;
  release_at: string;
  state: string;
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  onchain_hold_id?: string | number | null;
  created_at: string;
  sender?:
    | { wallet_address?: string | null }
    | { wallet_address?: string | null }[]
    | null;
}

const STELLAR_ADDRESS_RE = /^[GCKMW][A-Z2-7]{15,}$/;
const LEGACY_EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{16,}$/;
const KNOWN_CANCEL_ACTORS = new Set(["user", "freeze", "cron", "operator", "system"]);
const VALID_HELD_STATES = new Set<HeldSendState>([
  "holding",
  "executing",
  "sent",
  "failed",
  "unknown",
  "cancelled",
]);

function parseNumeric(v: unknown): number {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? 0));
  return Number.isFinite(n) ? n : 0;
}

/**
 * Mask a wallet address to a truncated non-PII handle (`GABCDE…WXYZ`).
 * Rejects anything that does not match a Stellar StrKey or legacy 0x address
 * so phone numbers, names, or emails can never leak through this surface.
 */
export function maskWalletAddress(address: string | null | undefined): string {
  if (!address) return "Unknown";
  const trimmed = address.trim();
  if (!trimmed) return "Unknown";
  if (STELLAR_ADDRESS_RE.test(trimmed) || LEGACY_EVM_ADDRESS_RE.test(trimmed)) {
    return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
  }
  return "Masked";
}

export function parseHeldSendFilter(raw: string | null | undefined): HeldSendFilter {
  const normalized = (raw ?? "").trim().toLowerCase();
  switch (normalized) {
    case "active":
    case "released":
    case "cancelled":
    case "issues":
    case "all":
      return normalized;
    default:
      return "all";
  }
}

export function statesForHeldSendFilter(filter: HeldSendFilter): HeldSendState[] | null {
  switch (filter) {
    case "active":
      return ["holding", "executing"];
    case "released":
      return ["sent"];
    case "cancelled":
      return ["cancelled"];
    case "issues":
      return ["failed", "unknown"];
    case "all":
      return null;
  }
}

export function formatHoldCountdown(releaseAtIso: string, nowMs: number = Date.now()): string {
  const releaseMs = Date.parse(releaseAtIso);
  if (!Number.isFinite(releaseMs)) return "—";
  const diffMs = releaseMs - nowMs;
  if (diffMs <= 0) return "Due now";

  const totalSeconds = Math.floor(diffMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours >= 1) {
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }
  if (minutes >= 1) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  return `${seconds}s`;
}

export function aggregateHeldSendCounts(
  stateRows: { state?: unknown }[],
  activeAmountRows: { state?: unknown; payload?: { amount?: unknown } | null }[] = [],
): HeldSendCounts {
  const counts: HeldSendCounts = {
    total: 0,
    holding: 0,
    executing: 0,
    sent: 0,
    cancelled: 0,
    failed: 0,
    unknown: 0,
    holdingVolumeUsdc: 0,
  };

  for (const row of stateRows) {
    const state = String(row.state ?? "") as HeldSendState;
    if (!VALID_HELD_STATES.has(state)) continue;
    counts.total += 1;
    counts[state] += 1;
  }

  let volume = 0;
  for (const row of activeAmountRows) {
    const state = String(row.state ?? "");
    if (state !== "holding" && state !== "executing") continue;
    const amount = parseNumeric(row.payload?.amount);
    if (amount > 0) volume += amount;
  }
  counts.holdingVolumeUsdc = Math.round(volume * 100) / 100;

  return counts;
}

export function toAdminHeldSendRow(raw: RawHeldSendRow): AdminHeldSendRow {
  const senderObj = Array.isArray(raw.sender) ? raw.sender[0] : raw.sender;
  const rawState = String(raw.state ?? "unknown") as HeldSendState;
  const state: HeldSendState = VALID_HELD_STATES.has(rawState) ? rawState : "unknown";
  const amount = parseNumeric(raw.payload?.amount);
  const rawCancelledBy = raw.cancelled_by?.trim().toLowerCase() ?? null;
  const cancelledBy =
    rawCancelledBy && KNOWN_CANCEL_ACTORS.has(rawCancelledBy) ? rawCancelledBy : null;

  return {
    id: String(raw.id),
    senderAddress: maskWalletAddress(senderObj?.wallet_address),
    recipientAddress: maskWalletAddress(raw.payload?.recipientAddress),
    amountUsdc: amount > 0 ? Math.round(amount * 100) / 100 : 0,
    state,
    authorizedAt: String(raw.authorized_at),
    releaseAt: String(raw.release_at),
    cancelledAt: raw.cancelled_at ? String(raw.cancelled_at) : null,
    cancelledBy,
    onchainHoldId:
      raw.onchain_hold_id !== null && raw.onchain_hold_id !== undefined
        ? String(raw.onchain_hold_id)
        : null,
    createdAt: String(raw.created_at),
  };
}
