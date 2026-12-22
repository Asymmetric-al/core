import { offlineRequests } from "./admin/staff-requests";
import type { AuthenticatedContext } from "@asym/auth/context";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { readCrmReport } from "../../../../packages/api/src/admin/crm/reports";

import { buildAdminCrmReport } from "../../../../packages/api/src/admin/crm/reports/service";
import { ApiHttpError } from "../../../../packages/api/src/shared/http-errors";
import {
  createCallerClient,
  givingTables,
} from "./admin/organization-funds-fixture";

offlineRequests(async () => {
  throw new Error("Unexpected external request");
});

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
      const buildReport = vi.fn(buildAdminCrmReport);

      const auth: AuthenticatedContext = {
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
      };

      const response = await readCrmReport(
        {
          request: new NextRequest(
            "http://localhost/api/admin/crm/reports?slice=donors",
          ),
          requestId: "req-1",
          auth,
          sessionClient: createCallerClient(givingTables(), "tenant-1"),
        },
        buildReport,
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

describe("GET /api/admin/crm/reports when giving changes on every read", () => {
  it("answers 409 with words that tell staff to try again, not a 5xx whose text is replaced", async () => {
    const auth: AuthenticatedContext = {
      isAuthenticated: true,
      tenantId: "tenant-1",
      userId: "user-1",
      profileId: "profile-1",
      email: null,
      role: "staff",
      memberships: [
        {
          tenantId: "tenant-1",
          role: "staff",
          isActive: true,
          staffRole: "finance",
          isTenantAdmin: false,
        },
      ],
      assignment: {
        tenantId: "tenant-1",
        userId: "user-1",
        assignmentId: "a-2",
        revision: "1",
        membershipRole: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
      },
    };

    const response = await readCrmReport(
      {
        request: new NextRequest(
          "http://localhost/api/admin/crm/reports?slice=funds",
        ),
        requestId: "req-1",
        auth,
        sessionClient: createCallerClient(givingTables(), "tenant-1"),
      },
      async () => {
        throw new ApiHttpError(
          409,
          "Giving changed while this report was read. Try again.",
        );
      },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Giving changed while this report was read. Try again.",
      requestId: "req-1",
    });
  });
});
