import { describe, expect, it, vi } from "vitest";

const { authMock, loadMock, redirectMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
  loadMock: vi.fn(),
  redirectMock: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  }),
}));

vi.mock("@asym/auth/context", () => ({ getAuthContext: authMock }));
vi.mock("@asym/auth/tenant-server", () => ({
  redirectInTenant: redirectMock,
}));
vi.mock("../../../../../apps/admin/app/(app)/dashboard-stats-loader", () => {
  class DashboardAuthorizationError extends Error {
    constructor(public readonly auth: unknown) {
      super("Dashboard access refused");
      this.name = "DashboardAuthorizationError";
    }
  }
  return {
    DashboardAuthorizationError,
    loadDashboardStats: loadMock,
  };
});

import { DashboardAuthorizationError } from "../../../../../apps/admin/app/(app)/dashboard-stats-loader";
// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) Exercise the Reports server section at its boundary.
import { ReportsGivingTrend } from "../../../../../apps/admin/app/(app)/reports/giving-trend-section";
// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) Exercise the Reports server section at its boundary.
import { RefreshableGivingTrendCard } from "../../../../../apps/admin/app/(app)/reports/giving-trend-refresh";

const trend = {
  periodStart: "2025-11-01T00:00:00.000Z",
  asOf: "2026-11-11T12:00:00.000Z",
  currency: null,
  currencies: [],
  months: [],
};

describe("apps/admin/app/(app)/reports/giving-trend-section", () => {
  it("loads the tenant's trend through the dashboard loader using staff auth context", async () => {
    const auth = {
      isAuthenticated: true,
      userId: "user-7",
      tenantId: "tenant-7",
      role: "staff",
    };
    authMock.mockResolvedValue(auth);
    loadMock.mockResolvedValue({ givingTrend: trend });

    const element = await ReportsGivingTrend();

    expect(authMock).toHaveBeenCalledWith(undefined, { roleClass: "staff" });
    expect(loadMock).toHaveBeenCalledExactlyOnceWith(auth);
    expect(element.type).toBe(RefreshableGivingTrendCard);
    expect(element.props).toEqual({ trend });
  });

  it("hands a post-authorization database failure to the chart's error state, never an empty chart", async () => {
    const auth = {
      isAuthenticated: true,
      userId: "user-7",
      tenantId: "tenant-7",
      role: "staff",
    };
    authMock.mockResolvedValue(auth);
    loadMock.mockResolvedValue(null);

    const element = await ReportsGivingTrend();
    expect(element.props).toEqual({ trend: null });
  });

  it("redirects on authorization refusal instead of swallowing to null or reaching error.tsx", async () => {
    loadMock.mockClear();
    redirectMock.mockClear();
    const unauth = { isAuthenticated: false, userId: null, tenantId: null };
    authMock.mockResolvedValue(unauth);
    loadMock.mockRejectedValue(new DashboardAuthorizationError(unauth));

    await expect(ReportsGivingTrend()).rejects.toThrow(
      "NEXT_REDIRECT:/login?next=%2Freports",
    );

    const refused = {
      isAuthenticated: true,
      userId: "user-donor",
      tenantId: "tenant-7",
      role: "donor",
    };
    authMock.mockResolvedValue(refused);
    loadMock.mockRejectedValue(new DashboardAuthorizationError(refused));

    await expect(ReportsGivingTrend()).rejects.toThrow(
      "NEXT_REDIRECT:/no-access",
    );
  });
});
