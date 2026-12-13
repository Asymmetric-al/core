import { getAuthContext } from "@asym/auth/context";
import { getProtectedAppRedirectPath } from "@asym/auth/redirects";
import { redirectInTenant } from "@asym/auth/tenant-server";

import {
  DashboardAuthorizationError,
  loadDashboardStats,
} from "./dashboard-stats-loader";

import type { Metadata } from "next";

import { MissionControlHome } from "@/features/mission-control/components/tiles/mission-control-home";

export const metadata: Metadata = { title: "Home" };

export default async function MissionControlDashboard() {
  const auth = await getAuthContext(undefined, { roleClass: "staff" });

  let stats: Awaited<ReturnType<typeof loadDashboardStats>>;

  try {
    stats = await loadDashboardStats(auth);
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
