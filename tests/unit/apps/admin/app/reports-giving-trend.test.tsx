import { describe, expect, it, vi } from "vitest";

import { DashboardAuthorizationError as DashboardError } from "../../../../../apps/admin/app/(app)/dashboard-stats-loader";
import { ReportsGivingTrend } from "../../../../../apps/admin/app/(app)/reports/giving-trend-section";
import { RefreshableGivingTrendCard } from "../../../../../apps/admin/app/(app)/reports/giving-trend-refresh";

const { authMock, loadMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
  loadMock: vi.fn(),
}));

vi.mock("@asym/auth/context", () => ({ getAuthContext: authMock }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The reports server component has no Next request store. Supply an unprefixed request for the real tenant redirect.
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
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
    const unauth = { isAuthenticated: false, userId: null, tenantId: null };
    authMock.mockResolvedValue(unauth);
    loadMock.mockRejectedValue(new DashboardError(unauth));

    await expect(ReportsGivingTrend()).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: "NEXT_REDIRECT;replace;/login?next=%2Freports;307;",
    });

    const refused = {
      isAuthenticated: true,
      userId: "user-donor",
      tenantId: "tenant-7",
      role: "donor",
    };

    authMock.mockResolvedValue(refused);
    loadMock.mockRejectedValue(new DashboardError(refused));

    await expect(ReportsGivingTrend()).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
  });
});
