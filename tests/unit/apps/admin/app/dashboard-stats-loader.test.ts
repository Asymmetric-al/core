import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
});

import type { AuthContext } from "@asym/auth/context";

import {
  DashboardAuthorizationError,
  loadDashboardStats,
} from "../../../../../apps/admin/app/(app)/dashboard-stats-loader";

function staffAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    isAuthenticated: true,
    userId: "user-1",
    profileId: "user-1",
    tenantId: "tenant-1",
    role: "staff",
    assignment: {
      assignmentId: "assign-1",
      tenantId: "tenant-1",
      role: "staff",
      staffRole: "finance",
      isTenantAdmin: false,
    },
    memberships: [
      {
        id: "assign-1",
        tenantId: "tenant-1",
        role: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
        isActive: true,
      },
    ],
    ...overrides,
  } as AuthContext;
}

describe("apps/admin/app/(app)/dashboard-stats-loader", () => {
  it("loads only dashboard figures, without an unused missionary lookup", () => {
    const page = readFileSync(
      new URL("../../../../../apps/admin/app/(app)/page.tsx", import.meta.url),
      "utf-8",
    );

    expect(page).not.toContain("loadDashboardMissionaryId");
    expect(page).not.toContain("dashboardMissionaryId");
  });

  it("refuses before building any client or running any query when caller lacks admin.dashboard.access or matching scope", async () => {
    const createClient = vi.fn();
    const loadStats = vi.fn();

    const refusedCases: AuthContext[] = [
      staffAuth({ isAuthenticated: false, userId: null, tenantId: null }),
      staffAuth({
        role: "donor",
        assignment: {
          assignmentId: "donor-1",
          tenantId: "tenant-1",
          role: "donor",
          staffRole: null,
          isTenantAdmin: false,
        },
        memberships: [
          {
            id: "donor-1",
            tenantId: "tenant-1",
            role: "donor",
            staffRole: null,
            isTenantAdmin: false,
            isActive: true,
          },
        ],
      }),
      staffAuth({
        assignment: {
          assignmentId: "assign-b",
          tenantId: "tenant-2",
          role: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
        },
      }),
      staffAuth({ assignment: null }),
    ];

    for (const auth of refusedCases) {
      await expect(
        loadDashboardStats(auth, {
          createClient: createClient as never,
          loadStats,
        }),
      ).rejects.toBeInstanceOf(DashboardAuthorizationError);
    }

    expect(createClient).not.toHaveBeenCalled();
    expect(loadStats).not.toHaveBeenCalled();
  });

  it("returns null only when dashboard stats loading fails after authorization", async () => {
    const sessionClient = { from: vi.fn(), rpc: vi.fn() };
    const createClient = vi.fn().mockResolvedValue(sessionClient);
    const loadStats = vi.fn().mockRejectedValue(new Error("db unavailable"));

    await expect(
      loadDashboardStats(staffAuth(), {
        createClient: createClient as never,
        loadStats,
      }),
    ).resolves.toBeNull();
    expect(createClient).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      assignmentId: "assign-1",
    });
    expect(loadStats).toHaveBeenCalledWith(sessionClient, "tenant-1");
  });

  it("returns stats on the caller's scoped session client when authorized", async () => {
    const stats = {
      crmRecordCount: 3,
      totalMissionaries: 2,
      totalDonationsThisMonth: 5,
      revenueThisMonthCents: 200,
      activeFundsCount: 4,
      givingTrend: {
        periodStart: "2025-11-01T00:00:00.000Z",
        asOf: "2026-11-11T12:00:00.000Z",
        currency: "USD",
        currencies: ["USD"],
        months: [],
      },
    };

    const sessionClient = { from: vi.fn(), rpc: vi.fn() };
    const createClient = vi.fn().mockResolvedValue(sessionClient);
    const loadStats = vi.fn().mockResolvedValue(stats);

    await expect(
      loadDashboardStats(staffAuth(), {
        createClient: createClient as never,
        loadStats,
      }),
    ).resolves.toEqual(stats);
    expect(createClient).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      assignmentId: "assign-1",
    });
    expect(loadStats).toHaveBeenCalledWith(sessionClient, "tenant-1");
  });
});
