import { getAuthContext } from "@asym/auth/context";
import { getProtectedAppRedirectPath } from "@asym/auth/redirects";
import { redirectInTenant } from "@asym/auth/tenant-server";

import {
  DashboardAuthorizationError,
  loadDashboardStats,
} from "./dashboard-stats-loader";

import { MissionControlHome } from "@/features/mission-control/components/tiles/mission-control-home";

export async function renderDashboard(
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
        `/login?next=${encodeURIComponent("/")}`,
      );

      return await redirectInTenant(refused ?? "/no-access");
    }

    throw error;
  }

  return <MissionControlHome stats={stats} />;
}
