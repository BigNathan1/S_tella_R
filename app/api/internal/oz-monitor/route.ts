import { NextResponse } from "next/server";
import { raiseAlert } from "@/lib/observability/alerts";
import {
  WATCHED_POLICY_EVENTS,
  parseOzMonitorPayload,
  verifyOzMonitorAuth,
} from "@/lib/observability/oz-monitor";

export const dynamic = "force-dynamic";

/**
 * POST /api/internal/oz-monitor
 *
 * Authenticated webhook receiver for OpenZeppelin Monitor alerts watching
 * Stellar Mainnet `tella-policy` security events.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const authed = verifyOzMonitorAuth(rawBody, {
    authorization: request.headers.get("authorization"),
    signature: request.headers.get("x-oz-signature"),
  });

  if (!authed) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseOzMonitorPayload(json);
  if ("error" in parsed) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const isCritical = WATCHED_POLICY_EVENTS.has(parsed.eventName);
  if (isCritical) {
    raiseAlert({
      kind: "oz_monitor_policy_event",
      message: `OpenZeppelin Monitor: ${parsed.eventName} on ${parsed.contractId}`,
      context: {
        eventName: parsed.eventName,
        contractId: parsed.contractId,
        txHash: parsed.txHash ?? null,
        ledger: parsed.ledger ?? null,
      },
    });
  }

  return NextResponse.json({
    ok: true,
    routed: isCritical,
    eventName: parsed.eventName,
  });
}
