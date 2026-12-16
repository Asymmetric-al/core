import { beforeEach, describe, expect, it, vi } from "vitest";

import { DashboardAuthorizationError as DashboardError } from "../../../../../apps/admin/app/(app)/dashboard-stats-loader";
import MissionControlDashboard from "../../../../../apps/admin/app/(app)/page";

const { authMock, loadMock, redirectMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
  loadMock: vi.fn(),
  redirectMock: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  }),
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: authMock,
}));

vi.mock("@asym/auth/tenant-server", () => ({
  redirectInTenant: redirectMock,
}));

vi.mock("../../../../../apps/admin/app/(app)/dashboard-stats-loader", () => {
  class DashboardAuthorizationError extends Error {
    readonly auth: unknown;
    constructor(auth: unknown) {
      super("Dashboard access refused");
      this.name = "DashboardAuthorizationError";
      this.auth = auth;
    }
  }

  return {
    DashboardAuthorizationError,
    loadDashboardStats: loadMock,
  };
});

vi.mock(
  "../../../../../apps/admin/features/mission-control/components/tiles/mission-control-home",
  () => ({
    MissionControlHome: function MissionControlHome() {
      return null;
    },
  }),
);

describe("apps/admin/app/(app)/page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads Home stats using staff auth context and passes stats through", async () => {
    const auth = {
      isAuthenticated: true,
      userId: "user-1",
      tenantId: "tenant-1",
      role: "staff",
    };

    const stats = {
      crmRecordCount: 10,
      totalMissionaries: 3,
      totalDonationsThisMonth: 2,
      revenueThisMonthCents: 12_500,
      activeFundsCount: 4,
      givingTrend: {
        periodStart: "2025-11-01T00:00:00.000Z",
        asOf: "2026-11-11T12:00:00.000Z",
        currency: "USD",
        currencies: ["USD"],
        months: [],
      },
    };

    authMock.mockResolvedValue(auth);
    loadMock.mockResolvedValue(stats);

    const element = await MissionControlDashboard();

    expect(authMock).toHaveBeenCalledWith(undefined, { roleClass: "staff" });
    expect(loadMock).toHaveBeenCalledExactlyOnceWith(auth);
    expect(element.props).toEqual({ stats });
  });

  it("renders the null state when a post-authorization database error occurs", async () => {
    const auth = {
      isAuthenticated: true,
      userId: "user-1",
      tenantId: "tenant-1",
      role: "staff",
    };

    authMock.mockResolvedValue(auth);
    loadMock.mockResolvedValue(null);

    const element = await MissionControlDashboard();

    expect(element.props).toEqual({ stats: null });
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("redirects an unauthenticated refusal to login and a signed-in refusal to no-access without rendering zeros or throwing to error.tsx", async () => {
    const unauth = { isAuthenticated: false, userId: null, tenantId: null };
    authMock.mockResolvedValue(unauth);
    loadMock.mockRejectedValue(new DashboardError(unauth));

    await expect(MissionControlDashboard()).rejects.toThrow(
      "NEXT_REDIRECT:/login?next=%2F",
    );

    const wrongRole = {
      isAuthenticated: true,
      userId: "user-donor",
      tenantId: "tenant-1",
      role: "donor",
    };

    authMock.mockResolvedValue(wrongRole);
    loadMock.mockRejectedValue(new DashboardError(wrongRole));

    await expect(MissionControlDashboard()).rejects.toThrow(
      "NEXT_REDIRECT:/no-access",
    );
  });
});
