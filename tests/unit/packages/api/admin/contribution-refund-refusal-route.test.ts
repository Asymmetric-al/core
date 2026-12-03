import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "../../../../../packages/api/src/admin/contribution-operations/route";
import { ApiHttpError } from "../../../../../packages/api/src/shared/api-http-error";

import type { NextRequest } from "next/server";

const {
  executeContributionActionMock,
  getAuthContextMock,
  gateMock,
  loadCorrectionApprovalPolicyMock,
} = vi.hoisted(() => ({
  executeContributionActionMock: vi.fn(),
  getAuthContextMock: vi.fn(),
  gateMock: vi.fn(),
  loadCorrectionApprovalPolicyMock: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/identity/require-fresh-proof", () => ({
  requireFreshProof: async () => null,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: { from: vi.fn() }, error: null }),
}));
vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
  requireAuth: vi.fn(),
  requireRole: gateMock,
  requireCapability: gateMock,
  requireTenantAdministrator: gateMock,
  requireRoleClass: gateMock,
}));
vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: () => ({}),
}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/actions",
  () => ({ executeContributionAction: executeContributionActionMock }),
);
vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/correction-requests",
  () => ({
    decideContributionCorrectionRequest: vi.fn(),
    loadContributionCorrectionRequest: vi.fn(),
    loadCorrectionApprovalPolicy: loadCorrectionApprovalPolicyMock,
  }),
);
vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/dependencies",
  () => ({ createContributionActionDependencies: () => ({}) }),
);
vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/approval-notifications",
  () => ({ recordCorrectionApprovalOutcome: vi.fn() }),
);
vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/provider-dashboard",
  () => ({ resolveViewerProviderDashboardMode: vi.fn() }),
);

const { refuseRefundWithoutConnectedAccount } =
  await import("../../../../../packages/api/src/admin/contribution-operations/refunds");

const REFUSAL =
  "This organization has no connected Stripe account for this gift, so no refund was sent. Process the refund in Stripe and record it with a contribution correction.";

function refundRequest(): NextRequest {
  return new Request(
    "https://admin.example.test/api/admin/contribution-operations/actions",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contributionId: "11111111-1111-1111-1111-111111111111",
        actionType: "refund",
        reason: "Donor asked for a refund",
        confirmationToken: "confirmed",
        idempotencyKey: "refund-1",
        payload: { amount: 2500 },
      }),
    },
  ) as NextRequest;
}

beforeEach(() => {
  vi.resetAllMocks();
  getAuthContextMock.mockResolvedValue({
    userId: "user-1",
    email: "finance@example.test",
    tenantId: "tenant-1",
    role: "admin",
    memberships: [],
    profileId: "profile-1",
    isAuthenticated: true,
  });
  loadCorrectionApprovalPolicyMock.mockResolvedValue({});
});

describe("AL-2681 part C-3 fix round B1: the refund refusal's sentence reaches the operator", () => {
  it("a refund for an organization with no stored key answers 503 whose body carries the approved sentence", async () => {
    executeContributionActionMock.mockImplementation(async () =>
      refuseRefundWithoutConnectedAccount(),
    );

    const response = await POST(refundRequest());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: REFUSAL });
  });

  it("any other 503 still answers Internal error, so no other server message gets through", async () => {
    executeContributionActionMock.mockRejectedValue(
      new ApiHttpError(503, "provider detail that must stay hidden"),
    );

    const response = await POST(refundRequest());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "Internal error" });
  });
});
