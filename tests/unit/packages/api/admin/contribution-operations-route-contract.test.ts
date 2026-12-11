import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { CORRECTED_RECEIPT_BOUNDARY_MESSAGE } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import {
  POST,
  actionRequestSchema,
  assertContributionRouteActionSupported,
  decisionRequestSchema,
  isContributionRouteActionSupported,
} from "../../../../../packages/api/src/admin/contribution-operations/route";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  projectContributionDetailForViewer,
  projectCorrectionRequestsForViewer,
} from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";
import { GET as crmExportGET } from "../../../../../packages/api/src/admin/crm/reports/export";
import { GET as donorStatementGET } from "../../../../../packages/api/src/donor-portal/statements";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import { policies } from "../projection/fixtures";

import type { ContributionDetailInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import type { ContributionActionType } from "../../../../../packages/api/src/admin/contribution-operations/types";

const routeSource = readFileSync(
  new URL(
    "../../../../../packages/api/src/admin/contribution-operations/route.ts",
    import.meta.url,
  ),
  "utf8",
);

const VALID_ACTION_REQUEST = {
  contributionId: "00000000-0000-4000-8000-000000000001",
  actionType: "amount_correction",
  reason: "Correct donor-entered amount",
  payload: { amount: 20_000 },
};

describe("admin/contribution-operations route contract", () => {
  it("accepts the routed action source surfaces used by UI and jobs", () => {
    for (const sourceSurface of [
      "contribution_hub",
      "donor_crm_record",
      "automation",
      "bulk_action",
      "api",
    ]) {
      expect(
        actionRequestSchema.parse({
          ...VALID_ACTION_REQUEST,
          sourceSurface,
        }).sourceSurface,
      ).toBe(sourceSurface);
    }
  });

  it("accepts GUID-shaped seeded ids outside the RFC version range", () => {
    // Seeded and imported gifts use ids such as 80000000-0000-0000-0000-…,
    // which the detail overlay opens; their actions must not 400.
    const seededId = "80000000-0000-0000-0000-000000000001";
    const parsed = actionRequestSchema.safeParse({
      ...VALID_ACTION_REQUEST,
      contributionId: seededId,
      stagedGiftId: "80000000-0000-0000-0000-000000000002",
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.contributionId).toBe(seededId);
  });

  it("still rejects malformed contribution and staged gift ids", () => {
    for (const ids of [
      { contributionId: "not-a-uuid" },
      { contributionId: "80000000000000000000000000000001" },
      { stagedGiftId: "invalid-staged-gift-id" },
    ]) {
      expect(
        actionRequestSchema.safeParse({ ...VALID_ACTION_REQUEST, ...ids })
          .success,
      ).toBe(false);
    }
  });

  it("defaults action requests to the api source surface", () => {
    expect(actionRequestSchema.parse(VALID_ACTION_REQUEST).sourceSurface).toBe(
      "api",
    );
  });

  it("accepts refund now that provider refund dependencies are wired", () => {
    expect(isContributionRouteActionSupported("refund")).toBe(true);
    expect(() =>
      assertContributionRouteActionSupported("refund"),
    ).not.toThrow();

    const parsed = actionRequestSchema.safeParse({
      ...VALID_ACTION_REQUEST,
      actionType: "refund",
      reason: "Donor requested a refund",
      confirmationToken: "confirm-refund",
      payload: { amount: 5_000 },
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.actionType).toBe("refund");
  });

  it("rejects action types this route dependency set cannot execute", () => {
    const unsupportedActions: ContributionActionType[] = [
      "retry_staged_gift",
      "crm_repost",
      "metadata_update",
    ];

    for (const actionType of unsupportedActions) {
      const parsed = actionRequestSchema.safeParse({
        ...VALID_ACTION_REQUEST,
        actionType,
      });

      expect(isContributionRouteActionSupported(actionType)).toBe(false);
      expect(parsed.success).toBe(false);
      const postingAction = ["retry_staged_gift", "crm_repost"].includes(
        actionType,
      );
      if (postingAction) {
        expect(parsed.error?.issues[0]?.message).toMatch(
          /no longer an active product workflow.*historical evidence/i,
        );
        expect(() =>
          assertContributionRouteActionSupported(actionType),
        ).toThrow(/no longer an active product workflow.*historical evidence/i);
      } else {
        expect(parsed.error?.issues[0]?.message).toContain(
          "not supported by this route",
        );
        expect(() =>
          assertContributionRouteActionSupported(actionType),
        ).toThrow(/not supported by this route|dependencies are wired/);
      }
    }
  });

  it("accepts correction decision payloads and strips retired receiptDelivery choices (N4)", () => {
    const parsed = decisionRequestSchema.parse({
      decision: "approve",
      reason: "Finance reviewed the request",
      receiptDelivery: { choice: "defer", deferReason: "Batch later" },
    });
    expect(parsed).toEqual({
      decision: "approve",
      reason: "Finance reviewed the request",
    });
    expect("receiptDelivery" in parsed).toBe(false);
  });

  it("removes GET_RECEIPT_SNAPSHOT_PDF and keeps receiptFileVisible gated by tenant PDF capability", () => {
    expect(routeSource).not.toContain("export const GET_RECEIPT_SNAPSHOT_PDF");
    expect(routeSource).not.toContain("contribution_receipt_snapshots");
    expect(routeSource).toContain("holdsReceiptSnapshotPdfCapability({");
    expect(routeSource).toContain("receiptFileVisible: pdfVisible");
  });
});

function detailInputWithCorrectionRequests(
  correctionRequests: NonNullable<
    ContributionDetailInput["correctionRequests"]
  >,
): ContributionDetailInput {
  return {
    donation: {
      id: "donation-1",
      tenantId: "tenant-1",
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
    correctionRequests,
  };
}

describe("admin/contribution-operations GET payload projections", () => {
  const pendingRequest = {
    id: "req-1",
    actionType: "amount_correction",
    status: "pending",
    reason: "Donor reported a typo",
    requestedByProfileId: "profile-1",
    createdAt: "2026-05-02T00:00:00.000Z",
    receiptDeliveryProposal: { choice: "pdf" as const, deferReason: null },
    receiptAffectedFields: ["amount"],
  };

  it("carries receiptDeliveryProposal and viewerCanDecide per correction request", () => {
    const detail = buildContributionDetail(
      detailInputWithCorrectionRequests([pendingRequest]),
    );
    const projected = projectContributionDetailForViewer(detail, [
      "contributions.view_detail",
    ]);
    const policy = resolveCorrectionApprovalPolicy(null);

    const approverView = projectCorrectionRequestsForViewer(
      projected.correctionRequests,
      {
        policy,
        viewerProfileId: "profile-2",
        viewerCapabilities: ["contributions.approve_corrections"],
      },
    );
    expect(approverView[0]).toMatchObject({
      id: "req-1",
      receiptDeliveryProposal: { choice: "pdf" },
      receiptAffectedFields: ["amount"],
      viewerCanDecide: true,
    });

    const requesterView = projectCorrectionRequestsForViewer(
      projected.correctionRequests,
      {
        policy,
        viewerProfileId: "profile-1",
        viewerCapabilities: ["contributions.approve_corrections"],
      },
    );
    expect(requesterView[0].viewerCanDecide).toBe(false);
  });

  it("keeps the concurrency revision stable when display-only receipt fields change", () => {
    const baseline = buildContributionDetail(
      detailInputWithCorrectionRequests([pendingRequest]),
    );
    const displayOnlyChange = buildContributionDetail(
      detailInputWithCorrectionRequests([
        {
          ...pendingRequest,
          receiptDeliveryProposal: {
            choice: "defer",
            deferReason: "Donor asked us to wait",
          },
          receiptAffectedFields: ["amount", "designation"],
        },
      ]),
    );
    const materialChange = buildContributionDetail(
      detailInputWithCorrectionRequests([
        { ...pendingRequest, status: "approved" },
      ]),
    );

    // receiptDeliveryProposal / receiptAffectedFields are display-only
    // context: they must never invalidate a concurrent save (ADR-CD-022).
    expect(displayOnlyChange.revision).toBe(baseline.revision);
    expect(materialChange.revision).not.toBe(baseline.revision);
  });
});

const mocks = vi.hoisted(() => ({
  loadReceiptDeliveryContext: vi.fn(),
  loadContributionDetailFromSupabase: vi.fn(),
  sendStagedGiftReceipt: vi.fn(),
  loadFieldPolicies: vi.fn(),
  buildAdminCrmExportGroups: vi.fn(),
  resolveDonorPortalContext: vi.fn(),
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
}));

vi.mock("@asym/auth/context", async (original) => ({
  ...(await original<typeof import("@asym/auth/context")>()),
  getAuthContext: mocks.getAuthContext,
}));
vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  () => ({
    createRequestSessionClient: mocks.createRequestSessionClient,
    requestCarriesSupabaseSession: () => true,
  }),
);
vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/store",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadContributionDetailFromSupabase:
      mocks.loadContributionDetailFromSupabase,
  }),
);
vi.mock(
  "../../../../../packages/api/src/giving/receipts",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    sendStagedGiftReceipt: mocks.sendStagedGiftReceipt,
  }),
);
vi.mock("@asym/lib/monitoring/sentry", () => ({ captureError: vi.fn() }));
vi.mock("@asym/database/supabase/admin", () => ({
  createAdminClient: () => ({ from: () => ({ insert: vi.fn() }) }),
  getAdminClient: () => ({ client: {}, error: null }),
}));
vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
  withPlatformOperation: (handler: unknown) => handler,
}));
vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/operations",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      loadReceiptDeliveryContext: mocks.loadReceiptDeliveryContext,
    };
  },
);
vi.mock("../../../../../packages/api/src/field-policies/reader", () => ({
  loadFieldPolicies: mocks.loadFieldPolicies,
}));
vi.mock("../../../../../packages/api/src/admin/crm/reports/service", () => ({
  buildAdminCrmExportGroups: mocks.buildAdminCrmExportGroups,
}));
vi.mock("../../../../../packages/api/src/crm/auth/access", () => ({
  requireCrmAccess: () => ({ tenantId: "tenant-1", userId: "user-1" }),
}));
vi.mock("../../../../../packages/api/src/donor-portal/route-helpers", () => ({
  runDonorPortalOperation: async (
    _request: NextRequest,
    handler: (ctx: {
      supabaseAdmin: object;
      auth: { profileId: string; tenantId: string };
    }) => Promise<Response>,
  ) =>
    handler({
      supabaseAdmin: {},
      auth: { profileId: "profile-1", tenantId: "tenant-1" },
    }),
}));
vi.mock("../../../../../packages/api/src/donor-portal/service", () => ({
  resolveDonorPortalContext: mocks.resolveDonorPortalContext,
}));

function expectInertDownloadHeaders(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadReceiptDeliveryContext.mockResolvedValue({
    policy: { requireManageCapabilityForPdf: false },
  });
  mocks.loadFieldPolicies.mockResolvedValue(
    policies("mission_control", "crm_report_groups", [{ fieldKey: "label" }]),
  );
  mocks.buildAdminCrmExportGroups.mockResolvedValue({
    slice: "donors",
    rows: [],
    revision: "1",
  });
  mocks.resolveDonorPortalContext.mockResolvedValue({
    profile: {
      id: "profile-1",
      display_name: "Ada Donor",
      first_name: "Ada",
      last_name: "Donor",
      email: "ada@example.invalid",
      avatar_url: null,
    },
    donor: { id: "donor-1" },
  });
});

describe("inert download headers across download routes (AL-2671 N6 part 3d)", () => {
  it("sets nosniff, private no-store, and attachment on CRM report export", async () => {
    const auth = {
      isAuthenticated: true,
      tenantId: "tenant-1",
      userId: "user-1",
      assignment: {
        tenantId: "tenant-1",
        userId: "user-1",
        assignmentId: "assignment-1",
        revision: "1",
        membershipRole: "staff",
        staffRole: "finance",
        isTenantAdmin: false,
      },
    };
    const response = await (
      crmExportGET as unknown as (
        ctx: Record<string, unknown>,
      ) => Promise<Response>
    )({
      auth,
      request: new Request(
        "http://localhost/api/admin/crm/reports/export?slice=donors",
        { headers: { "sec-fetch-site": "same-origin" } },
      ),
      audit: { logExport: vi.fn().mockResolvedValue(undefined) },
      requestId: "req-2",
      sessionClient: {},
    });
    expectInertDownloadHeaders(response);
  });

  it("sets nosniff, private no-store, and attachment on donor statement download", async () => {
    const tenantId = "tenant-1";
    mocks.getAuthContext.mockResolvedValueOnce({
      isAuthenticated: true,
      userId: "user-1",
      profileId: "profile-1",
      tenantId,
      memberships: membershipsForRole("donor", tenantId),
      assignment: {
        tenantId,
        assignmentId: "assignment-1",
        membershipRole: "donor",
      },
    });
    mocks.createRequestSessionClient.mockResolvedValueOnce({
      rpc: () => ({
        order: async () => ({
          count: 1,
          error: null,
          data: [
            {
              page_number: 1,
              gift_count: 1,
              donor_name: "Ada Donor",
              donor_email: "ada@example.invalid",
              gifts: [
                {
                  id: "don-1",
                  date: "2026-03-10",
                  designation: "General Fund",
                  currency: "USD",
                  gross: 2500,
                  refunded: 0,
                  source: "posted",
                },
              ],
            },
          ],
        }),
      }),
    });
    const response = await donorStatementGET(
      new NextRequest("http://localhost/api/donor/statements/2026"),
      { params: Promise.resolve({ year: "2026" }) },
    );
    expectInertDownloadHeaders(response);
  });
});

describe("retired currentReceipt with receiptEvidence route handling", () => {
  const CONTRIBUTION_ID = "00000000-0000-4000-8000-000000000001";
  const STAGED_GIFT_ID = "00000000-0000-4000-8000-000000000002";
  const RESEND_OF_ID = "00000000-0000-4000-8000-000000000003";
  const ADJUSTMENT_ID = "00000000-0000-4000-8000-000000000004";
  const IDEMPOTENCY_KEY = "00000000-0000-4000-8000-000000000005";

  const validEvidence = {
    kind: "provider_case" as const,
    identifier: "case-key-1",
    reference: "CASE-101",
  };

  function postHandler() {
    return POST as unknown as (ctx: {
      request: NextRequest;
      supabaseAdmin: unknown;
      auth: Record<string, unknown>;
      requestId: string;
    }) => Promise<Response>;
  }

  function postAction(body: Record<string, unknown>) {
    const tenantId = "tenant-1";
    const supabaseAdmin = strictTableClient({
      contribution_approval_policies: [],
    });
    mocks.loadContributionDetailFromSupabase.mockResolvedValue({
      id: CONTRIBUTION_ID,
      revision: "rev-1",
      isLineBasedGift: false,
      stagedGift: { id: STAGED_GIFT_ID, status: "received" },
    });
    return postHandler()({
      request: new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      ),
      supabaseAdmin,
      auth: {
        isAuthenticated: true,
        tenantId,
        userId: "user-1",
        profileId: "profile-1",
        role: "staff",
        memberships: [
          {
            tenantId,
            role: "staff",
            staffRole: "finance",
            isActive: true,
            isTenantAdmin: false,
          },
        ],
        assignment: {
          tenantId,
          userId: "user-1",
          assignmentId: "assignment-1",
          revision: "1",
          membershipRole: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
        },
      },
      requestId: "req-current-receipt",
    });
  }

  it("returns retirement 409 for valid currentReceipt email selection with receiptEvidence before any RPC or mail send", async () => {
    const rpcSpy = vi.fn();
    mocks.createRequestSessionClient.mockResolvedValue({ rpc: rpcSpy });

    const body = {
      contributionId: CONTRIBUTION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "resend_receipt",
      idempotencyKey: IDEMPOTENCY_KEY,
      payload: {
        resendOf: RESEND_OF_ID,
        currentReceipt: {
          adjustmentId: ADJUSTMENT_ID,
          choice: "email",
        },
      },
      receiptEvidence: validEvidence,
    };

    expect(actionRequestSchema.safeParse(body).success).toBe(true);

    const response = await postAction(body);
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
    });
    expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(rpcSpy).not.toHaveBeenCalled();
    expect(mocks.sendStagedGiftReceipt).not.toHaveBeenCalled();
  });

  it("still rejects malformed receiptEvidence or invalid currentReceipt with 400", async () => {
    const malformedEvidence = {
      contributionId: CONTRIBUTION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "resend_receipt",
      idempotencyKey: IDEMPOTENCY_KEY,
      payload: {
        resendOf: RESEND_OF_ID,
        currentReceipt: {
          adjustmentId: ADJUSTMENT_ID,
          choice: "email",
        },
      },
      receiptEvidence: {
        kind: "provider_case",
        identifier: "case-key-1",
        reference: "",
      },
    };
    expect(actionRequestSchema.safeParse(malformedEvidence).success).toBe(
      false,
    );
    const malformedResponse = await postAction(malformedEvidence);
    expect(malformedResponse.status).toBe(400);

    for (const invalidCurrentReceipt of [
      { adjustmentId: ADJUSTMENT_ID, choice: "pdf" },
      { adjustmentId: "not-a-guid", choice: "email" },
      true,
      null,
    ]) {
      expect(
        actionRequestSchema.safeParse({
          contributionId: CONTRIBUTION_ID,
          stagedGiftId: STAGED_GIFT_ID,
          actionType: "resend_receipt",
          idempotencyKey: IDEMPOTENCY_KEY,
          payload: {
            resendOf: RESEND_OF_ID,
            currentReceipt: invalidCurrentReceipt,
          },
          receiptEvidence: validEvidence,
        }).success,
      ).toBe(false);
    }

    expect(
      actionRequestSchema.safeParse({
        contributionId: CONTRIBUTION_ID,
        stagedGiftId: STAGED_GIFT_ID,
        actionType: "resend_receipt",
        idempotencyKey: IDEMPOTENCY_KEY,
        payload: { resendOf: RESEND_OF_ID },
        receiptEvidence: validEvidence,
      }).success,
    ).toBe(true);
  });
});

describe("a request that names a deleted action type", () => {
  const tenantId = "tenant-1";

  async function postActionType(actionType: string) {
    const supabaseAdmin = strictTableClient({
      contribution_approval_policies: [],
    });
    const response = await (
      POST as unknown as (ctx: {
        request: NextRequest;
        supabaseAdmin: unknown;
        auth: Record<string, unknown>;
        requestId: string;
      }) => Promise<Response>
    )({
      request: new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...VALID_ACTION_REQUEST, actionType }),
        },
      ),
      supabaseAdmin,
      auth: {
        isAuthenticated: true,
        tenantId,
        userId: "user-1",
        profileId: "profile-1",
        role: "staff",
        memberships: membershipsForRole("admin", tenantId),
        assignment: {
          tenantId,
          userId: "user-1",
          assignmentId: "assignment-1",
          revision: "1",
          membershipRole: "staff",
          staffRole: "development",
          isTenantAdmin: true,
        },
      },
      requestId: "req-deleted-action-type",
    });
    return {
      status: response.status,
      body: await response.json(),
      tablesRead: supabaseAdmin.calls,
    };
  }

  it("is refused with the same 400 and message the schema gives any unknown type, before any table is read", async () => {
    const unknownType = await postActionType("not_an_action_type");
    expect(unknownType.status).toBe(400);
    expect(unknownType.tablesRead).toEqual([]);

    for (const actionType of [
      "retry_staged_gift",
      "crm_repost",
      "metadata_update",
      "stripe_replay",
    ]) {
      await expect(postActionType(actionType)).resolves.toEqual(unknownType);
    }
  });
});
