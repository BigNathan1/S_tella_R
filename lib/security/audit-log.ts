import { createHash } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export type SecurityAuditEventType =
  | "pin_set"
  | "pin_reset"
  | "passkey_enrolled"
  | "passkey_revoked"
  | "account_frozen"
  | "account_unfrozen"
  | "delegate_authorized"
  | "delegate_revoked";

export interface SecurityAuditEntry {
  id: string;
  event_type: SecurityAuditEventType;
  actor_ip_hash: string | null;
  entry_hash: string;
  created_at: string;
}

export function hashActorIp(ip: string | null | undefined): string | null {
  const trimmed = ip?.trim();
  if (!trimmed) return null;
  return createHash("sha256").update(trimmed).digest("hex");
}

export function computeAuditEntryHash(args: {
  prevHash: string | null;
  userId: string;
  eventType: SecurityAuditEventType;
  actorIpHash: string | null;
  createdAt: string;
}): string {
  const material = [
    args.prevHash ?? "GENESIS",
    args.userId,
    args.eventType,
    args.actorIpHash ?? "",
    args.createdAt,
  ].join("|");
  return createHash("sha256").update(material).digest("hex");
}

export async function recordSecurityAuditEvent(args: {
  userId: string;
  eventType: SecurityAuditEventType;
  actorIp?: string | null;
}): Promise<void> {
  const supabase = getSupabaseAdmin();
  const createdAt = new Date().toISOString();
  const actorIpHash = hashActorIp(args.actorIp);

  const { data: latest } = await supabase
    .from("tella_security_audit_log")
    .select("entry_hash")
    .eq("user_id", args.userId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const prevHash = (latest as { entry_hash?: string } | null)?.entry_hash ?? null;
  const entryHash = computeAuditEntryHash({
    prevHash,
    userId: args.userId,
    eventType: args.eventType,
    actorIpHash,
    createdAt,
  });

  const { error } = await supabase.from("tella_security_audit_log").insert({
    user_id: args.userId,
    event_type: args.eventType,
    actor_ip_hash: actorIpHash,
    prev_hash: prevHash,
    entry_hash: entryHash,
    created_at: createdAt,
  });

  if (error) {
    console.error("[security] audit log insert failed", { error: error.message });
  }
}

export async function listRecentSecurityAuditEvents(
  userId: string,
  limit = 10,
): Promise<SecurityAuditEntry[]> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("tella_security_audit_log")
      .select("id, event_type, actor_ip_hash, entry_hash, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) return [];
    return (data ?? []) as SecurityAuditEntry[];
  } catch {
    return [];
  }
}
