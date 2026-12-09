import { getAuthContext } from "@asym/auth/context";
import { getProtectedAppRedirectPath } from "@asym/auth/redirects";
import { redirectInTenant } from "@asym/auth/tenant-server";

import { RefreshableGivingTrendCard } from "./giving-trend-refresh";
import {
  DashboardAuthorizationError,
  loadDashboardStats,
} from "../dashboard-stats-loader";

export async function ReportsGivingTrend() {
  const auth = await getAuthContext(undefined, { roleClass: "staff" });

  try {
    const stats = await loadDashboardStats(auth);
    return <RefreshableGivingTrendCard trend={stats?.givingTrend ?? null} />;
  } catch (error) {
    if (error instanceof DashboardAuthorizationError) {
      const refused = getProtectedAppRedirectPath(
        auth,
        `/login?next=${encodeURIComponent("/reports")}`,
      );
      return redirectInTenant(refused ?? "/no-access");
    }
    throw error;
  }
}
