import { getAuthContext } from "@asym/auth/context";
import { getProtectedAppRedirectPath } from "@asym/auth/redirects";
import { redirectInTenant } from "@asym/auth/tenant-server";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";

import {
  DashboardAuthorizationError,
  loadDashboardStats,
} from "./dashboard-stats-loader";

import { GivingTrendCard } from "@/features/mission-control/components/giving-trend-card";
import {
  gifts,
  netGiving,
  relationships,
} from "@/features/mission-control/components/tiles/home-metrics";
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

export function HomeSkeleton() {
  return (
    <div className="flex min-h-full flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8">
      <div aria-hidden="true">
        <Skeleton className="h-8 w-52 max-w-full sm:h-9 lg:h-10" />
      </div>
      <section
        aria-label="Quick actions"
        aria-busy="true"
        className="flex flex-col gap-4"
      >
        <Skeleton className="h-7 w-32" />
        <div className="flex flex-wrap gap-4">
          <Skeleton className="h-9 w-36" />
          <Skeleton className="h-9 w-44" />
          <Skeleton className="h-9 w-36" />
          <Skeleton className="h-9 w-48" />
        </div>
      </section>
      <MetricGrid label="Tenant overview" busy>
        {[netGiving, gifts, relationships].map((metric) => (
          <MetricCard
            key={metric.id}
            label={metric.label}
            detail={metric.context}
            state="loading"
            value={null}
          />
        ))}
      </MetricGrid>
      <GivingTrendCard isLoading />
    </div>
  );
}
