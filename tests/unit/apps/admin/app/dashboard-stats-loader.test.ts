import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createServerClient } from "../../../../../packages/database/node_modules/@supabase/ssr/dist/module/index.js";
import type { Database } from "../../../../../packages/database/types/supabase.generated";
import { requestScopeHeaders } from "@asym/database/request-scope-headers";
import type { AuthContext } from "@asym/auth/context";
import {
  DashboardAuthorizationError,
  loadDashboardStats,
} from "../../../../../apps/admin/app/(app)/dashboard-stats-loader";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
});

type Dependencies = NonNullable<Parameters<typeof loadDashboardStats>[1]>;

type BuildClient = NonNullable<Dependencies["createClient"]>;

function offlineSession() {
  return createServerClient<Database>(
    "https://example.supabase.co",
    "test-anon-key",
    {
      cookies: { getAll: () => [], setAll: () => {} },
      global: {
        headers: requestScopeHeaders({
          tenantId: "tenant-1",
          assignmentId: "assign-1",
        }),
        fetch: async () => {
          throw new Error("Unexpected dashboard request");
        },
      },
    },
  );
}

function staffAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    isAuthenticated: true,
    userId: "user-1",
    email: null,
    profileId: "user-1",
    tenantId: "tenant-1",
    role: "staff",
    assignment: {
      assignmentId: "assign-1",
      tenantId: "tenant-1",
      userId: "user-1",
      revision: "2026-01-01T00:00:00Z",
      membershipRole: "staff",
      staffRole: "finance",
      isTenantAdmin: false,
    },
    memberships: [
      {
        tenantId: "tenant-1",
        role: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
        isActive: true,
      },
    ],
    ...overrides,
  };
}

describe("apps/admin/app/(app)/dashboard-stats-loader", () => {
  it("loads only dashboard figures, without an unused missionary lookup", () => {
    for (const file of ["page.tsx", "dashboard-home.tsx"]) {
      const source = readFileSync(
        new URL(`../../../../../apps/admin/app/(app)/${file}`, import.meta.url),
        "utf-8",
      );

      expect(source, file).not.toContain("loadDashboardMissionaryId");
      expect(source, file).not.toContain("dashboardMissionaryId");
    }
  });

  it("refuses before building any client or running any query when caller lacks admin.dashboard.access or matching scope", async () => {
    const createClient = vi.fn<BuildClient>();
    const loadStats = vi.fn();

    const refusedCases: AuthContext[] = [
      staffAuth({ isAuthenticated: false, userId: null, tenantId: null }),
      staffAuth({
        role: "donor",
        assignment: {
          assignmentId: "donor-1",
          tenantId: "tenant-1",
          userId: "user-1",
          revision: "2026-01-01T00:00:00Z",
          membershipRole: "donor",
          staffRole: null,
          isTenantAdmin: false,
        },
        memberships: [
          {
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
          userId: "user-1",
          revision: "2026-01-01T00:00:00Z",
          membershipRole: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
        },
      }),
      staffAuth({ assignment: null }),
    ];

    for (const auth of refusedCases) {
      await expect(
        loadDashboardStats(auth, {
          createClient,
          loadStats,
        }),
      ).rejects.toBeInstanceOf(DashboardAuthorizationError);
    }

    expect(createClient).not.toHaveBeenCalled();
    expect(loadStats).not.toHaveBeenCalled();
  });

  it("returns null only when dashboard stats loading fails after authorization", async () => {
    const sessionClient = offlineSession();
    const createClient = vi.fn<BuildClient>().mockResolvedValue(sessionClient);
    const loadStats = vi.fn().mockRejectedValue(new Error("db unavailable"));

    await expect(
      loadDashboardStats(staffAuth(), {
        createClient,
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

    const sessionClient = offlineSession();
    const createClient = vi.fn<BuildClient>().mockResolvedValue(sessionClient);
    const loadStats = vi.fn().mockResolvedValue(stats);

    await expect(
      loadDashboardStats(staffAuth(), {
        createClient,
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
