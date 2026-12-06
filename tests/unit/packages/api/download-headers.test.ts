import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadReceiptDeliveryContext: vi.fn(),
  renderContributionReceiptSnapshotPdf: vi.fn(),
  loadFieldPolicies: vi.fn(),
  buildAdminCrmExportGroups: vi.fn(),
  resolveDonorPortalContext: vi.fn(),
  getOwnedDonation: vi.fn(),
  getOwnedStatementDonations: vi.fn(),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({ captureError: vi.fn() }));
vi.mock("@asym/database/supabase/admin", () => ({
  createAdminClient: () => ({ from: () => ({ insert: vi.fn() }) }),
  getAdminClient: () => ({ client: {}, error: null }),
}));
vi.mock("../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
  withPlatformOperation: (handler: unknown) => handler,
}));
vi.mock(
  "../../../../packages/api/src/admin/contribution-operations/operations",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      loadReceiptDeliveryContext: mocks.loadReceiptDeliveryContext,
    };
  },
);
vi.mock(
  "../../../../packages/api/src/admin/contribution-operations/receipt-pdf",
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
vi.mock("../../../../packages/api/src/field-policies/reader", () => ({
  loadFieldPolicies: mocks.loadFieldPolicies,
}));
vi.mock("../../../../packages/api/src/admin/crm/reports/service", () => ({
  buildAdminCrmExportGroups: mocks.buildAdminCrmExportGroups,
}));
vi.mock("../../../../packages/api/src/crm/auth/access", () => ({
  requireCrmAccess: () => ({ tenantId: "tenant-1", userId: "user-1" }),
}));
vi.mock("../../../../packages/api/src/donor-portal/route-helpers", () => ({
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
vi.mock("../../../../packages/api/src/donor-portal/service", () => ({
  resolveDonorPortalContext: mocks.resolveDonorPortalContext,
  getOwnedDonation: mocks.getOwnedDonation,
  getOwnedStatementDonations: mocks.getOwnedStatementDonations,
}));

import { policies } from "./projection/fixtures";
import { GET_RECEIPT_SNAPSHOT_PDF } from "../../../../packages/api/src/admin/contribution-operations/route";
import { GET as crmExportGET } from "../../../../packages/api/src/admin/crm/reports/export";
import { GET as donorReceiptGET } from "../../../../packages/api/src/donor-portal/receipts";
import { GET as donorStatementGET } from "../../../../packages/api/src/donor-portal/statements";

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
  mocks.getOwnedStatementDonations.mockResolvedValue([donationRow]);
});

describe("inert download headers across download routes (AL-2671 N6 part 3d)", () => {
  it("sets nosniff, private no-store, and attachment on receipt PDF download", async () => {
    const response = await (
      GET_RECEIPT_SNAPSHOT_PDF as unknown as (
        ctx: Record<string, unknown>,
      ) => Promise<Response>
    )({
      supabaseAdmin: {},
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
    const response = await donorStatementGET(
      new NextRequest("http://localhost/api/donor/statements/2026"),
      { params: Promise.resolve({ year: "2026" }) },
    );
    expectInertDownloadHeaders(response);
  });
});
