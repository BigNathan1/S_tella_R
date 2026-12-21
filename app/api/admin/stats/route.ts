import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { ADMIN_COOKIE_NAME, readAdminCookie } from "@/lib/admin/session";
import { loadContractStatus } from "@/lib/admin/contract-status";
import { loadDashboard, parseHeldSendFilter } from "@/lib/analytics/queries";
import { parseSeriesRange } from "@/lib/analytics/series";
import { getSponsorXlmStatus } from "@/lib/wallet/sponsor-status";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/stats[?range=7d|30d]
 *
 * Middleware has already checked that a cookie is PRESENT; this verifies that
 * it is valid, unexpired, and still on the allowlist. Both checks exist on
 * purpose — the middleware one is a cheap early-out that runs on the edge
 * without node:crypto, and this is the actual authorization decision.
 *
 * `range` picks the growth-series window (default 30 days). `holdState`
 * filters the recent 20 held-send rows while preserving full aggregate counts.
 * `network` carries the active Stellar network and the tella-policy /
 * tella-deposit-router contract cards; a failed live RPC read degrades a card,
 * never the response.
 */
export async function GET(request: NextRequest) {
  const jar = await cookies();
  const identity = readAdminCookie(jar.get(ADMIN_COOKIE_NAME)?.value);

  if (!identity) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const range = parseSeriesRange(request.nextUrl.searchParams.get("range"));
  const holdFilter = parseHeldSendFilter(request.nextUrl.searchParams.get("holdState"));

  try {
    const [dashboard, sponsor, network] = await Promise.all([
      loadDashboard(range, { holdFilter }),
      getSponsorXlmStatus(),
      loadContractStatus(),
    ]);
    return NextResponse.json({ ...dashboard, sponsor, network });
  } catch (err) {
    console.error("[admin] stats failed", err);
    return NextResponse.json({ error: "Couldn't load stats" }, { status: 500 });
  }
}
