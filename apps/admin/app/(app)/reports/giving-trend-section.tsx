import { getAuthContext } from "@asym/auth/context";
import { getProtectedAppRedirectPath } from "@asym/auth/redirects";
import { redirectInTenant } from "@asym/auth/tenant-server";

import { RefreshableGivingTrendCard } from "./giving-trend-refresh";
import {
  DashboardAuthorizationError,
  loadDashboardStats,
} from "../dashboard-stats-loader";

export async function renderReportsGivingTrend(
  readAuth: typeof getAuthContext = getAuthContext,
  readStats: typeof loadDashboardStats = loadDashboardStats,
) {
  const auth = await readAuth(undefined, { roleClass: "staff" });

  let stats: Awaited<ReturnType<typeof loadDashboardStats>>;

  try {
    stats = await readStats(auth);
  } catch (error) {
    if (error instanceof DashboardAuthorizationError) {
      const refused = getProtectedAppRedirectPath(
        auth,
        `/login?next=${encodeURIComponent("/reports")}`,
      );

      return await redirectInTenant(refused ?? "/no-access");
    }

    throw error;
  }

  return <RefreshableGivingTrendCard trend={stats?.givingTrend ?? null} />;
}

export async function ReportsGivingTrend() {
  return await renderReportsGivingTrend();
}
