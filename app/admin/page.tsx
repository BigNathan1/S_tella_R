import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ADMIN_COOKIE_NAME, readAdminCookie } from "@/lib/admin/session";
import { loadContractStatus } from "@/lib/admin/contract-status";
import { loadDashboard } from "@/lib/analytics/queries";
import { parseSeriesRange } from "@/lib/analytics/series";
import { getSponsorXlmStatus } from "@/lib/wallet/sponsor-status";
import { Dashboard } from "./dashboard";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "tella admin",
  robots: { index: false, follow: false, nocache: true },
  other: { referrer: "no-referrer" },
};

/**
 * Rendered on the server, so the numbers never travel as a JSON payload a
 * browser extension or a stray script could read, and there is no loading
 * state to design. The /api/admin/stats route exists alongside it for
 * refreshing without a full reload.
 *
 * The cookie is verified here as well as in the proxy. The proxy only
 * checks presence — it runs on the edge without node:crypto — so this is
 * where the signature, the expiry and the allowlist are actually enforced.
 *
 * `?range=7d|30d` picks the growth-chart window. It is a plain link rather
 * than client state, so the page stays server-rendered with no client JS.
 */
export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string | string[] }>;
}) {
  const jar = await cookies();
  const raw = jar.get(ADMIN_COOKIE_NAME)?.value;
  const identity = readAdminCookie(raw);

  if (!identity) {
    // A cookie that arrived and failed is a different problem from one that
    // never arrived: expired, signed with a rotated secret, or a sub that is
    // no longer on the allowlist. Worth telling them apart.
    redirect(raw ? "/admin/login?r=rejected" : "/admin/login?r=nocookie");
  }

  const range = parseSeriesRange((await searchParams).range);
  const [data, sponsor, network] = await Promise.all([
    loadDashboard(range),
    getSponsorXlmStatus(),
    loadContractStatus(),
  ]);
  return (
    <Dashboard
      data={data}
      sponsor={sponsor}
      network={network}
      email={identity.email}
    />
  );
}
