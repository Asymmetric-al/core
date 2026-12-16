import type { AuthenticatedContext } from "@asym/auth/context";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET } from "../../../../packages/api/src/admin/crm/reports";

const { auth, buildReport } = vi.hoisted(() => ({
  auth: vi.fn<() => AuthenticatedContext>(),
  buildReport: vi.fn(),
}));

vi.mock("../../../../packages/api/src/shared/with-operation", () => ({
  withOperation:
    (
      handler: (context: {
        auth: AuthenticatedContext;
        request: NextRequest;
        requestId: string;
        sessionClient: { kind: string };
      }) => Promise<Response>,
    ) =>
    (request: NextRequest) =>
      handler({
        auth: auth(),
        request,
        requestId: "req-1",
        sessionClient: { kind: "session" },
      }),
}));

vi.mock("../../../../packages/api/src/admin/crm/reports/service", () => ({
  buildAdminCrmReport: buildReport,
}));

describe("GET /api/admin/crm/reports audience threading", () => {
  it.each([
    [
      "development staff",
      {
        tenantId: "tenant-1",
        userId: "user-1",
        assignmentId: "a-1",
        revision: "1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: false,
      },
      "identity_restricted",
    ],
    [
      "finance staff",
      {
        tenantId: "tenant-1",
        userId: "user-1",
        assignmentId: "a-2",
        revision: "1",
        membershipRole: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
      },
      "finance",
    ],
    [
      "tenant administrator",
      {
        tenantId: "tenant-1",
        userId: "user-1",
        assignmentId: "a-3",
        revision: "1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: true,
      },
      "finance",
    ],
    ["missing assignment", null, "identity_restricted"],
  ] as const)(
    "K5(b): passes %s audience to buildAdminCrmReport",
    async (_label, assignment, expectedAudience) => {
      buildReport.mockReset();
      buildReport.mockResolvedValue({
        slice: "donors",
        rows: [],
        filters: { dateFrom: null, dateTo: null, search: null },
        totals: { amountCents: 0, donorCount: 0, giftCount: 0, rowCount: 0 },
        completeness: {
          complete: true,
          donationLimit: 50_000,
          includedGiftCount: 0,
        },
        audit: { exportRequired: true, loggedEvents: [] },
      });

      auth.mockReturnValue({
        isAuthenticated: true,
        tenantId: "tenant-1",
        userId: "user-1",
        profileId: "profile-1",
        email: null,
        role: assignment?.isTenantAdmin ? "admin" : "staff",
        memberships: [
          {
            tenantId: "tenant-1",
            role: "staff",
            isActive: true,
            staffRole:
              assignment === null ? "development" : assignment.staffRole,
            isTenantAdmin: assignment !== null && assignment.isTenantAdmin,
          },
        ],
        assignment,
      });

      const response = await GET(
        new NextRequest("http://localhost/api/admin/crm/reports?slice=donors"),
      );

      expect(response.status).toBe(200);
      expect(buildReport).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "tenant-1",
          viewerAudience: expectedAudience,
        }),
      );
    },
  );
});
