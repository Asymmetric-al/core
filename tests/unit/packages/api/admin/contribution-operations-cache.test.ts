import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { POST } from "../../../../../packages/api/src/admin/contribution-operations/route";
import { ApiHttpError } from "../../../../../packages/api/src/shared/api-http-error";

import type { ContributionDetailInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";

const {
  loadContributionDetailMock,
  loadCorrectionApprovalPolicyMock,
  getAuthContextMock,
  requireRoleMock,
  projectResultMock,
  revalidateTagMock,
  rpcMock,
} = vi.hoisted(() => ({
  loadContributionDetailMock: vi.fn(),
  loadCorrectionApprovalPolicyMock: vi.fn(),
  getAuthContextMock: vi.fn(),
  requireRoleMock: vi.fn(),
  projectResultMock: vi.fn(),
  revalidateTagMock: vi.fn(),
  rpcMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    throw new Error("the single actions take no service-role client");
  },
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  contextCapabilities: (auth: { capabilities?: string[] }) =>
    auth.capabilities ?? [],
  getAuthContext: getAuthContextMock,
  requestScopeOf: (auth: { tenantId: string }) => ({
    tenantId: auth.tenantId,
    assignmentId: "assignment-1",
  }),
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: () => ({}),
}));

vi.mock("next/cache", () => ({ revalidateTag: revalidateTagMock }));

vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: vi.fn(),
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  () => ({
    createRequestSessionClient: async () => ({ rpc: rpcMock }),
    requestCarriesSupabaseSession: () => true,
  }),
);

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/operations",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadContributionDetailFromSupabase: loadContributionDetailMock,
    loadCorrectionApprovalPolicy: loadCorrectionApprovalPolicyMock,
  }),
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

const DONATION_ID = "11111111-1111-4111-8111-111111111111";
const STAGED_GIFT_ID = "33333333-3333-4333-8333-333333333333";
const DONOR_ID = "55555555-5555-4555-8555-555555555555";
const REQUEST_KEY = "77777777-7777-4777-8777-777777777777";
const DISPATCH_ID = "88888888-8888-4888-8888-888888888888";
const STAGED_UPDATED_AT = "2026-12-01T07:15:30.123456+00:00";

function auth(tenantId = "tenant-1") {
  return {
    userId: "user-1",
    email: "finance@example.test",
    tenantId,
    role: "admin",
    memberships: [],
    profileId: "profile-1",
    isAuthenticated: true,
    capabilities: [
      "admin.gifts.manage",
      "contributions.view_detail",
      "contributions.apply_corrections",
      "contributions.manage_receipts",
    ],
  };
}

function giftDetail(tenantId: string) {
  const source: ContributionDetailInput = {
    isLineBasedGift: true,
    donation: {
      id: DONATION_ID,
      tenantId,
      donorId: "donor-1",
      missionaryId: null,
      fundId: null,
      amount: 20_000,
      currency: "usd",
      status: "completed",
      donationType: "one_time",
      paymentMethod: "card",
      isRecurring: false,
      recurringInterval: null,
      notes: null,
      stripePaymentIntentId: null,
      stripeChargeId: null,
      giftDate: "2026-05-01",
      campaignId: null,
      pledgeId: null,
      processedAt: null,
      completedAt: null,
      failedAt: null,
      errorCode: null,
      errorMessage: null,
      refundedAt: null,
      refundAmount: 0,
      source: "online",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    },
    donor: {
      id: "donor-1",
      profileId: null,
      name: "Giver",
      email: "donor@example.test",
      phone: null,
      location: null,
      organization: null,
    },
    stagedGift: {
      id: STAGED_GIFT_ID,
      status: "posted",
      receiptStatus: "sent",
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
      updatedAt: STAGED_UPDATED_AT,
    },
  };

  return buildContributionDetail(source);
}

function actionRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest(
    "https://admin.example.test/api/admin/contribution-operations/actions",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer caller-jwt",
      },
      body: JSON.stringify(body),
    },
  );
}

function relinkRequest(): NextRequest {
  return actionRequest({
    contributionId: DONATION_ID,
    actionType: "donor_relink",
    sourceSurface: "contribution_hub",
    expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
    reason: "Merged duplicate donor",
    confirmationToken: "confirmed",
    payload: { donorId: DONOR_ID },
  });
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
    loadCorrectionApprovalPolicyMock.mockResolvedValue(null);
    loadContributionDetailMock.mockImplementation(
      async ({ tenantId }: { tenantId: string }) => giftDetail(tenantId),
    );
    rpcMock.mockResolvedValue({
      data: { correction_id: "correction-1", updated_at: STAGED_UPDATED_AT },
      error: null,
    });
  });

  it.each(["tenant-1", "tenant-2"])(
    "invalidates Contributions after an applied direct action for %s (D-18, AL-2681: the applied action is a donor relink run on the caller's session, not a mocked shared executor)",
    async (tenantId) => {
      getAuthContextMock.mockResolvedValue(auth(tenantId));

      const response = await POST(relinkRequest());

      expect(response.status).toBe(200);
      expect((await response.json()).result).toMatchObject({
        correctionId: "correction-1",
      });
      expect(rpcMock).toHaveBeenCalledWith(
        "relink_staged_gift_donor",
        expect.objectContaining({ p_tenant_id: tenantId }),
      );
      expectContributionInvalidation(tenantId);
    },
  );

  it.each([
    { status: 403, error: { code: "42501", message: "forbidden" } },
    {
      status: 409,
      error: { code: "40001", message: "staged_gift_stale_revision" },
    },
    { status: 500, error: { code: "XX000", message: "unexpected" } },
  ])(
    "does not invalidate when a direct action fails with $status (D-18, AL-2681: the failure is the session command's refusal)",
    async ({ status, error }) => {
      rpcMock.mockResolvedValue({ data: null, error });

      const response = await POST(relinkRequest());

      expect(response.status).toBe(status);
      expect(revalidateTagMock).not.toHaveBeenCalled();
    },
  );

  it("does not invalidate for a retired correction request, which runs no command (D-18, AL-2681: no single action waits for approval any more; a legacy correction answers 410 before any write)", async () => {
    const response = await POST(
      actionRequest({
        contributionId: DONATION_ID,
        actionType: "amount_correction",
        sourceSurface: "contribution_hub",
        reason: "Correct the recorded amount",
        confirmationToken: "confirmed",
        idempotencyKey: "correction-1",
        payload: { amountCents: 8000 },
      }),
    );

    expect(response.status).toBe(410);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "an approval the command reports as a duplicate",
      body: {
        contributionId: DONATION_ID,
        stagedGiftId: STAGED_GIFT_ID,
        actionType: "approve_staged_gift",
        sourceSurface: "contribution_hub",
        expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
        reason: "Checked allocations",
        payload: {},
      },
      status: 200,
      answer: { posted_gift_id: "posted-1", duplicate: true },
    },
    {
      label: "a receipt resend the command reports as a replay",
      body: {
        contributionId: DONATION_ID,
        stagedGiftId: STAGED_GIFT_ID,
        actionType: "resend_receipt",
        sourceSurface: "contribution_hub",
        idempotencyKey: REQUEST_KEY,
        payload: {},
      },
      status: 202,
      answer: { outcome: "replay", dispatch_request_id: DISPATCH_ID },
    },
  ])(
    "does not invalidate for an idempotent direct action replay: $label (D-18, AL-2681: replays now come from the session commands' own duplicate and replay answers)",
    async ({ body, answer, status }) => {
      rpcMock.mockResolvedValue({ data: answer, error: null });

      const response = await POST(actionRequest(body));

      expect(response.status).toBe(status);
      expect((await response.json()).result.idempotentReplay).toBe(true);
      expect(revalidateTagMock).not.toHaveBeenCalled();
    },
  );

  it("does not invalidate for a role-denied direct request", async () => {
    requireRoleMock.mockImplementation(() => {
      throw new ApiHttpError(403, "Forbidden");
    });

    const response = await POST(relinkRequest());

    expect(response.status).toBe(403);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  it("invalidates an applied direct write before a later projection failure", async () => {
    projectResultMock.mockImplementationOnce(() => {
      throw new Error("Projection unavailable");
    });

    const response = await POST(relinkRequest());

    expect(response.status).toBe(500);
    expectContributionInvalidation("tenant-1");
  });
});
