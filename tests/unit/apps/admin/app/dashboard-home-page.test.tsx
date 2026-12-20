import { beforeEach, describe, expect, it, vi } from "vitest";

import { DashboardAuthorizationError as DashboardError } from "../../../../../apps/admin/app/(app)/dashboard-stats-loader";
import { MissionControlHome } from "../../../../../apps/admin/features/mission-control/components/tiles/mission-control-home";
import { renderDashboard } from "../../../../../apps/admin/app/(app)/dashboard-home";

import type { AuthContext, getAuthContext } from "@asym/auth/context";
import type { loadDashboardStats } from "../../../../../apps/admin/app/(app)/dashboard-stats-loader";

const authMock = vi.fn<typeof getAuthContext>();
const loadMock = vi.fn<typeof loadDashboardStats>();

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The dashboard refusal follows the tenant redirect with no address prefix, outside a Next request store.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const MissionControlDashboard = () => renderDashboard(authMock, loadMock);

describe("apps/admin/app/(app)/page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads Home stats using staff auth context and passes stats through", async () => {
    const auth: AuthContext = {
      email: null,
      profileId: null,
      memberships: [],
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
    expect(element.type).toBe(MissionControlHome);
    expect(element.props).toEqual({ stats });
  });

  it("renders the null state when a post-authorization database error occurs", async () => {
    const auth: AuthContext = {
      email: null,
      profileId: null,
      memberships: [],
      isAuthenticated: true,
      userId: "user-1",
      tenantId: "tenant-1",
      role: "staff",
    };

    authMock.mockResolvedValue(auth);
    loadMock.mockResolvedValue(null);

    const element = await MissionControlDashboard();

    expect(element.props).toEqual({ stats: null });
    expect(element.type).toBe(MissionControlHome);
  });

  it("redirects an unauthenticated refusal to login and a signed-in refusal to no-access without rendering zeros or throwing to error.tsx", async () => {
    const unauth = {
      isAuthenticated: false,
      userId: null,
      tenantId: null,
      role: null,
      email: null,
      memberships: [],
      profileId: null,
    };

    authMock.mockResolvedValue(unauth);
    loadMock.mockRejectedValue(new DashboardError(unauth));

    await expect(MissionControlDashboard()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/login?next=%2F;307;",
    });

    const wrongRole = {
      isAuthenticated: true,
      userId: "user-donor",
      tenantId: "tenant-1",
      role: "donor" as const,
      email: null,
      memberships: [],
      profileId: null,
    };

    authMock.mockResolvedValue(wrongRole);
    loadMock.mockRejectedValue(new DashboardError(wrongRole));

    await expect(MissionControlDashboard()).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
  });
});
