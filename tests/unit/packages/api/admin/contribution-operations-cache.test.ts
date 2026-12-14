import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "../../../../../packages/api/src/admin/contribution-operations/route";
import { ApiHttpError } from "../../../../../packages/api/src/shared/api-http-error";

import type { ContributionActionResult } from "../../../../../packages/api/src/admin/contribution-operations/types";

const {
  executeContributionActionMock,
  loadCorrectionApprovalPolicyMock,
  getAuthContextMock,
  requireRoleMock,
  projectResultMock,
  revalidateTagMock,
} = vi.hoisted(() => ({
  executeContributionActionMock: vi.fn(),
  loadCorrectionApprovalPolicyMock: vi.fn(),
  getAuthContextMock: vi.fn(),
  requireRoleMock: vi.fn(),
  projectResultMock: vi.fn(),
  revalidateTagMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: { from: vi.fn() }, error: null }),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: () => ({}),
}));

vi.mock("next/cache", () => ({ revalidateTag: revalidateTagMock }));

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/actions",
  () => ({ executeContributionAction: executeContributionActionMock }),
);

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/operations",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadCorrectionApprovalPolicy: loadCorrectionApprovalPolicyMock,
  }),
);

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/dependencies",
  () => ({ createContributionActionDependencies: () => ({}) }),
);

vi.mock(
  import("../../../../../packages/api/src/admin/contribution-operations/viewer-projection"),
  async (original) => {
    const actual = await original();

    return {
      ...actual,
      projectContributionActionResultForViewer: (
        ...args: Parameters<
          typeof actual.projectContributionActionResultForViewer
        >
      ) => {
        projectResultMock();

        return actual.projectContributionActionResultForViewer(...args);
      },
    };
  },
);

function auth(tenantId = "tenant-1") {
  return {
    userId: "user-1",
    email: "finance@example.test",
    tenantId,
    role: "admin",
    memberships: [],
    profileId: "profile-1",
    isAuthenticated: true,
  };
}

function appliedResult(
  overrides: Partial<ContributionActionResult> = {},
): ContributionActionResult {
  return {
    canonicalContribution: null,
    auditEventId: "audit-1",
    correctionId: "correction-1",
    adjustmentId: "adjustment-1",
    approvalStatus: "applied",
    taskIds: [],
    ...overrides,
  };
}

function actionRequest(): NextRequest {
  return new NextRequest(
    "https://admin.example.test/api/admin/contribution-operations/actions",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contributionId: "11111111-1111-1111-1111-111111111111",
        actionType: "amount_correction",
        reason: "Correct the recorded amount",
        confirmationToken: "confirmed",
        idempotencyKey: "correction-1",
        payload: { amountCents: 8000 },
      }),
    },
  );
}

function expectContributionInvalidation(tenantId: string) {
  expect(revalidateTagMock.mock.calls).toEqual([
    ["admin:contributions", "max"],
    [`admin:contributions:tenant:${tenantId}`, "max"],
    ["admin:contributions:list", "max"],
    ["admin:contributions:staged-gifts", "max"],
    ["admin:contributions:summary", "max"],
  ]);
}

describe("contribution route cache invalidation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getAuthContextMock.mockResolvedValue(auth());
    loadCorrectionApprovalPolicyMock.mockResolvedValue({});
    projectResultMock.mockReset();
    executeContributionActionMock.mockResolvedValue(appliedResult());
  });

  it.each(["tenant-1", "tenant-2"])(
    "invalidates Contributions after an applied direct action for %s",
    async (tenantId) => {
      getAuthContextMock.mockResolvedValue(auth(tenantId));

      const response = await POST(actionRequest());

      expect(response.status).toBe(200);
      expect((await response.json()).result).toEqual(appliedResult());
      expect(executeContributionActionMock).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId }),
      );
      expectContributionInvalidation(tenantId);
    },
  );

  it.each([403, 409, 500])(
    "does not invalidate when a direct action fails with %s",
    async (status) => {
      executeContributionActionMock.mockRejectedValue(
        new ApiHttpError(status, "Action was not applied"),
      );

      const response = await POST(actionRequest());

      expect(response.status).toBe(status);
      expect(revalidateTagMock).not.toHaveBeenCalled();
    },
  );

  it("does not invalidate for a direct action awaiting approval", async () => {
    executeContributionActionMock.mockResolvedValue(
      appliedResult({
        approvalStatus: "pending_approval",
        correctionRequestId: "request-1",
        correctionId: null,
        adjustmentId: null,
      }),
    );

    const response = await POST(actionRequest());

    expect(response.status).toBe(200);
    expect((await response.json()).result.approvalStatus).toBe(
      "pending_approval",
    );
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  it.each([undefined, "applied"] as const)(
    "does not invalidate for an idempotent direct action replay with approval status %s",
    async (approvalStatus) => {
      executeContributionActionMock.mockResolvedValue(
        appliedResult({ approvalStatus, idempotentReplay: true }),
      );

      const response = await POST(actionRequest());

      expect(response.status).toBe(200);
      expect((await response.json()).result.idempotentReplay).toBe(true);
      expect(revalidateTagMock).not.toHaveBeenCalled();
    },
  );

  it("does not invalidate for a role-denied direct request", async () => {
    requireRoleMock.mockImplementation(() => {
      throw new ApiHttpError(403, "Forbidden");
    });

    const response = await POST(actionRequest());

    expect(response.status).toBe(403);
    expect(executeContributionActionMock).not.toHaveBeenCalled();
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  it("invalidates an applied direct write before a later projection failure", async () => {
    projectResultMock.mockImplementationOnce(() => {
      throw new Error("Projection unavailable");
    });

    const response = await POST(actionRequest());

    expect(response.status).toBe(500);
    expectContributionInvalidation("tenant-1");
  });
});
