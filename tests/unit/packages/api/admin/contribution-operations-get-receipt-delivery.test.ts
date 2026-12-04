import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { GET } from "../../../../../packages/api/src/admin/contribution-operations/route";

import type { ContributionDetailInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import type * as AuthContext from "@asym/auth/context";
import type { NextRequest } from "next/server";

const {
  getAuthContextMock,
  requireRoleMock,
  loadContributionDetailMock,
  loadCorrectionApprovalPolicyMock,
  resolveViewerProviderDashboardModeMock,
} = vi.hoisted(() => ({
  getAuthContextMock: vi.fn(),
  requireRoleMock: vi.fn(),
  loadContributionDetailMock: vi.fn(),
  loadCorrectionApprovalPolicyMock: vi.fn(),
  resolveViewerProviderDashboardModeMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    client: {
      from: (table: string) => {
        const answer =
          table === "donors"
            ? { data: { email: "donor@example.test", do_not_email: false } }
            : { data: null };
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ ...answer, error: null }),
        };
        return chain;
      },
    },
    error: null,
  }),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthContext>()),
  getAuthContext: getAuthContextMock,
  requireAuth: vi.fn(),
  requireRole: requireRoleMock,
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: () => ({}),
}));

vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/store",
  () => ({ loadContributionDetailFromSupabase: loadContributionDetailMock }),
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
  "../../../../../packages/api/src/admin/contribution-operations/provider-dashboard",
  () => ({
    resolveViewerProviderDashboardMode: resolveViewerProviderDashboardModeMock,
  }),
);

const CONTRIBUTION_ID = "11111111-1111-4111-8111-111111111111";

function detail(input: { receiptStatus: string; paymentStatus?: string }) {
  const source: ContributionDetailInput = {
    donation: {
      id: CONTRIBUTION_ID,
      tenantId: "tenant-1",
      donorId: "donor-1",
      missionaryId: null,
      fundId: null,
      amount: 20_000,
      currency: "usd",
      status: input.paymentStatus ?? "completed",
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
      id: "staged-1",
      status: "posted",
      receiptStatus: input.receiptStatus,
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
    },
  };
  return buildContributionDetail(source);
}

async function receiptDeliveryOf(input: {
  receiptStatus: string;
  paymentStatus?: string;
}) {
  loadContributionDetailMock.mockResolvedValue(detail(input));
  const response = await GET(
    new Request(
      `https://admin.example.test/api/admin/contribution-operations/${CONTRIBUTION_ID}`,
    ) as NextRequest,
    { params: Promise.resolve({ contributionId: CONTRIBUTION_ID }) },
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    contribution: { receiptDelivery: Record<string, unknown> | null };
  };
  return body.contribution.receiptDelivery;
}

describe("admin/contribution-operations GET: the receipt delivery block", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getAuthContextMock.mockResolvedValue({
      userId: "user-1",
      email: "finance@example.test",
      tenantId: "tenant-1",
      role: "staff",
      memberships: [
        {
          tenantId: "tenant-1",
          role: "staff",
          staffRole: "finance",
          isActive: true,
        },
      ],
      profileId: "profile-1",
      isAuthenticated: true,
    });
    loadCorrectionApprovalPolicyMock.mockResolvedValue(
      resolveCorrectionApprovalPolicy(null),
    );
    resolveViewerProviderDashboardModeMock.mockResolvedValue(null);
  });

  it.each(["pending", "failed"])(
    "while the first receipt reads %s, GET answers a block that requires email or PDF and refuses deferring",
    async (receiptStatus) => {
      const receiptDelivery = await receiptDeliveryOf({ receiptStatus });

      expect(receiptDelivery).toMatchObject({
        requireDeliveryAction: true,
        donor: { email: "donor@example.test", doNotEmail: false },
      });
      expect(
        (
          receiptDelivery!.options as Array<{
            choice: string;
            available: boolean;
          }>
        ).map(({ choice, available }) => [choice, available]),
      ).toEqual([
        ["email", true],
        ["pdf", true],
        ["defer", false],
      ]);
    },
  );

  it("once the first receipt was sent, GET answers a block that leaves the choice open", async () => {
    const receiptDelivery = await receiptDeliveryOf({ receiptStatus: "sent" });

    expect(receiptDelivery).toMatchObject({ requireDeliveryAction: false });
    expect(
      (
        receiptDelivery!.options as Array<{
          choice: string;
          available: boolean;
        }>
      ).map(({ choice, available }) => [choice, available]),
    ).toEqual([
      ["email", true],
      ["pdf", true],
      ["defer", true],
    ]);
  });

  it.each([
    { receiptStatus: "not_required" },
    { receiptStatus: "suppressed" },
    { receiptStatus: "pending", paymentStatus: "processing" },
    { receiptStatus: "failed", paymentStatus: "processing" },
  ])(
    "GET answers no block where a correction makes no corrected receipt: %o",
    async (input) => {
      expect(await receiptDeliveryOf(input)).toBeNull();
    },
  );
});
