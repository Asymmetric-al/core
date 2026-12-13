import { getDashboardStats } from "@asym/api/reads/dashboard-stats";
import type {
  DashboardStats,
  DashboardStatsClient,
} from "@asym/api/reads/dashboard-stats";
import { requestScopeOf, requireCapability } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { createClient } from "@asym/database/supabase/server";

export class DashboardAuthorizationError extends Error {
  constructor(
    public readonly auth: AuthContext,
    message = "Dashboard access refused",
  ) {
    super(message);
    this.name = "DashboardAuthorizationError";
  }
}

type DashboardStatsLoaderDeps = {
  createClient?: typeof createClient;
  loadStats?: (
    client: DashboardStatsClient,
    tenantId: string,
  ) => Promise<DashboardStats>;
};

export async function loadDashboardStats(
  auth: AuthContext,
  deps: DashboardStatsLoaderDeps = {},
): Promise<DashboardStats | null> {
  try {
    requireCapability(auth, "admin.dashboard.access");
  } catch {
    throw new DashboardAuthorizationError(auth);
  }

  const scope = requestScopeOf(auth);

  if (!auth.tenantId || !scope || scope.tenantId !== auth.tenantId) {
    throw new DashboardAuthorizationError(auth);
  }

  const buildClient = deps.createClient ?? createClient;
  const loadStats = deps.loadStats ?? getDashboardStats;

  try {
    const sessionClient = await buildClient(scope);

    return await loadStats(
      sessionClient as unknown as DashboardStatsClient,
      auth.tenantId,
    );
  } catch {
    return null;
  }
}
