import { describe, expect, it, vi } from "vitest";

const { buildReport } = vi.hoisted(() => ({
  buildReport: vi.fn(),
}));

vi.mock("../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
}));

vi.mock("../../../../packages/api/src/crm/auth/access", () => ({
  requireCrmAccess: () => ({ tenantId: "tenant-1", userId: "user-1" }),
}));

vi.mock("../../../../packages/api/src/admin/crm/reports/service", () => ({
  buildAdminCrmReport: buildReport,
}));

import { GET } from "../../../../packages/api/src/admin/crm/reports";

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

      const response = await GET({
        auth: {
          isAuthenticated: true,
          tenantId: "tenant-1",
          userId: "user-1",
          assignment,
        },
        request: new Request(
          "http://localhost/api/admin/crm/reports?slice=donors",
        ),
        requestId: "req-1",
        sessionClient: { kind: "session" },
      } as never);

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
