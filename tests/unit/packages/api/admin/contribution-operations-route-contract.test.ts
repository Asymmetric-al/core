import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolveCorrectionApprovalPolicy } from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { resolveTenantReceiptDeliveryPolicy } from "../../../../../packages/api/src/admin/contribution-operations/receipt-delivery";
import {
  actionRequestSchema,
  assertContributionRouteActionSupported,
  decisionRequestSchema,
  GET_RECEIPT_SNAPSHOT_PDF,
  isContributionRouteActionSupported,
} from "../../../../../packages/api/src/admin/contribution-operations/route";
import {
  buildContributionReceiptDeliveryView,
  projectContributionDetailForViewer,
  projectCorrectionRequestsForViewer,
} from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";
import { GET as crmExportGET } from "../../../../../packages/api/src/admin/crm/reports/export";
import { GET as donorReceiptGET } from "../../../../../packages/api/src/donor-portal/receipts";
import { GET as donorStatementGET } from "../../../../../packages/api/src/donor-portal/statements";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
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

  it("accepts correction decision payloads", () => {
    expect(
      decisionRequestSchema.parse({
        decision: "approve",
        reason: "Finance reviewed the request",
        receiptDelivery: { choice: "defer", deferReason: "Batch later" },
      }),
    ).toEqual({
      decision: "approve",
      reason: "Finance reviewed the request",
      receiptDelivery: { choice: "defer", deferReason: "Batch later" },
    });
  });

  it("gates the receipt snapshot PDF route on the tenant pdf capability and streams binary", () => {
    const pdfSection = routeSource.slice(
      routeSource.indexOf("export const GET_RECEIPT_SNAPSHOT_PDF ="),
    );

    expect(pdfSection).toContain("assertReceiptSnapshotPdfCapability({");
    expect(pdfSection).toContain(
      "viewerCapabilities: resolveContributionCapabilities(auth),",
    );
    expect(pdfSection).toContain("renderContributionReceiptSnapshotPdf({");
    expect(pdfSection).toContain('"cache-control": "private, no-store"');
    expect(pdfSection).toContain('"x-content-type-options": "nosniff"');
    // The filename is sanitized to safe token characters before it reaches
    // the Content-Disposition header.
    expect(pdfSection).toContain('rendered.filename.replace(/[^\\w.-]/g, "_")');
    expect(pdfSection).toContain(
      '"content-disposition": `attachment; filename="${safeFilename}"`',
    );
    expect(pdfSection).toContain('"content-type": rendered.contentType');
    // AL-2675: the outer gate is the registry's gifts capability; the
    // receipt capability is checked inside.
    expect(pdfSection).toContain('capability: "admin.gifts.manage"');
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

  it("builds the receiptDelivery block from tenant policy and donor context", () => {
    const receiptDelivery = buildContributionReceiptDeliveryView({
      policy: resolveTenantReceiptDeliveryPolicy(null),
      donor: { email: null, doNotEmail: false, doNotContact: false },
      viewerCapabilities: ["contributions.manage_receipts"],
    });

    expect(receiptDelivery).toMatchObject({
      defaultChoice: "pdf",
      deferReasonRequired: true,
      requireDeliveryAction: false,
      donor: { email: null, doNotEmail: false, doNotContact: false },
    });
    expect(receiptDelivery.options.map((option) => option.choice)).toEqual([
      "email",
      "pdf",
      "defer",
    ]);
    expect(
      receiptDelivery.options.find((option) => option.choice === "email"),
    ).toMatchObject({ available: false });
  });

  it.each(["pending", "failed"])(
    "while the first receipt reads %s, the receiptDelivery block asks for email or PDF and refuses deferring",
    (receiptStatus) => {
      const receiptDelivery = buildContributionReceiptDeliveryView({
        policy: resolveTenantReceiptDeliveryPolicy(null),
        donor: {
          email: "donor@example.com",
          doNotEmail: false,
          doNotContact: false,
        },
        viewerCapabilities: ["contributions.manage_receipts"],
        receiptStatus,
      });

      expect(receiptDelivery.requireDeliveryAction).toBe(true);
      expect(
        receiptDelivery.options.find((option) => option.choice === "defer"),
      ).toMatchObject({
        available: false,
        blockedReason: expect.stringMatching(
          /no receipt has gone to the donor/i,
        ),
      });
      expect(
        receiptDelivery.options
          .filter((option) => option.available)
          .map((option) => option.choice),
      ).toEqual(["email", "pdf"]);
    },
  );

  it("lists the receipt corrections a viewer with no delivery option can only request, whose approver chooses; none for a viewer with an option (AL-2681)", () => {
    const view = (viewerCapabilities: string[]) =>
      buildContributionReceiptDeliveryView({
        policy: resolveTenantReceiptDeliveryPolicy(null),
        donor: {
          email: "donor@example.com",
          doNotEmail: false,
          doNotContact: false,
        },
        viewerCapabilities,
        receiptStatus: "pending",
        approvalPolicy: resolveCorrectionApprovalPolicy({
          suppressed_gates: ["fund_correction"],
        }),
      });

    const requester = view([
      "contributions.view_detail",
      "contributions.request_corrections",
    ]);
    expect(requester.options.some((option) => option.available)).toBe(false);
    expect(requester).toMatchObject({
      requireDeliveryAction: true,
      approverChoosesFor: ["amount_correction"],
    });
    expect(
      view([
        "contributions.request_corrections",
        "contributions.manage_receipts",
      ]).approverChoosesFor,
    ).toEqual([]);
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
  renderContributionReceiptSnapshotPdf: vi.fn(),
  loadFieldPolicies: vi.fn(),
  buildAdminCrmExportGroups: vi.fn(),
  resolveDonorPortalContext: vi.fn(),
  getOwnedDonation: vi.fn(),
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
vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/receipt-pdf",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      assertReceiptSnapshotPdfCapability: () => undefined,
      renderContributionReceiptSnapshotPdf:
        mocks.renderContributionReceiptSnapshotPdf,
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
  getOwnedDonation: mocks.getOwnedDonation,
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
  mocks.renderContributionReceiptSnapshotPdf.mockResolvedValue({
    pdf: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    filename: "receipt-snap-1.pdf",
    contentType: "application/pdf",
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
  const donationRow = {
    id: "don-1",
    amount_cents: 2500,
    refunded_amount_cents: 0,
    currency: "USD",
    status: "completed",
    payment_status: "completed",
    created_at: "2026-03-10T12:00:00.000Z",
    gift_date: "2026-03-10T12:00:00.000Z",
    funds: { id: "fund-1", name: "General Fund" },
  };
  mocks.getOwnedDonation.mockResolvedValue(donationRow);
});

describe("inert download headers across download routes (AL-2671 N6 part 3d)", () => {
  it("sets nosniff, private no-store, and attachment on receipt PDF download", async () => {
    const response = await (
      GET_RECEIPT_SNAPSHOT_PDF as unknown as (
        ctx: Record<string, unknown>,
      ) => Promise<Response>
    )({
      supabaseAdmin: strictTableClient({
        contribution_receipt_snapshots: [
          { id: "snap-1", tenant_id: "tenant-1", donation_id: "don-1" },
        ],
        posted_gifts: [],
      }),
      auth: {
        tenantId: "tenant-1",
        role: "admin",
        capabilities: ["admin.gifts.manage"],
      },
      requestId: "req-1",
      routeContext: { params: Promise.resolve({ snapshotId: "snap-1" }) },
    });
    expectInertDownloadHeaders(response);
  });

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
      audit: { logRequired: vi.fn().mockResolvedValue(undefined) },
      requestId: "req-2",
      sessionClient: {},
    });
    expectInertDownloadHeaders(response);
  });

  it("sets nosniff, private no-store, and attachment on donor receipt download", async () => {
    const response = await donorReceiptGET(
      new NextRequest("http://localhost/api/donor/receipts/don-1"),
      { params: Promise.resolve({ donationId: "don-1" }) },
    );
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
