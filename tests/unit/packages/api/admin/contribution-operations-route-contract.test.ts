import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import "next/dist/server/node-environment-baseline";
import { administrator, callerHeaders } from "./organization-funds-fixture";
import {
  getAdminClient,
  inContributionRequest,
  unexpectedTransport,
  stubCaller,
} from "./contribution-route-fixture";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { staffReportAnswer } from "./staff-report-document";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { inngest } from "../../../../../packages/api/src/workflows/inngest/client";
import type { JsonObject } from "@asym/database/types";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { z } from "zod";
import { afterAll, assert, beforeEach, describe, expect, it, vi } from "vitest";

import { CORRECTED_RECEIPT_BOUNDARY_MESSAGE } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import {
  POST,
  actionRequestSchema,
} from "../../../../../packages/api/src/admin/contribution-operations/route";
import { projectContributionDetailForViewer } from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";
import { GET as crmExportGET } from "../../../../../packages/api/src/admin/crm/reports/export";
import { GET as donorStatementGET } from "../../../../../packages/api/src/donor-portal/statements";
import type { ContributionDetailInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

const routeSource = readFileSync(
  new URL(
    "../../../../../packages/api/src/admin/contribution-operations/route.ts",
    import.meta.url,
  ),
  "utf-8",
);

const detailGetSource = readFileSync(
  new URL(
    "../../../../../packages/api/src/admin/contribution-operations/detail-get.ts",
    import.meta.url,
  ),
  "utf-8",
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

  it("gives an action request no default source surface, and refuses a live action that names none (D-18, AL-2681: the screen now names contribution_hub or donor_crm_record, and the 'api' default is gone for the single gift actions)", () => {
    expect(
      actionRequestSchema.parse(VALID_ACTION_REQUEST).sourceSurface,
    ).toBeUndefined();

    for (const sourceSurface of [undefined, "api", "bulk_action"]) {
      expect(
        actionRequestSchema.safeParse({
          contributionId: VALID_ACTION_REQUEST.contributionId,
          actionType: "donor_relink",
          reason: "Merged duplicate donor",
          sourceSurface,
          payload: { donorId: "00000000-0000-4000-8000-000000000009" },
        }).success,
      ).toBe(false);
    }
  });

  it("accepts refund now that provider refund dependencies are wired", () => {
    const parsed = actionRequestSchema.safeParse({
      ...VALID_ACTION_REQUEST,
      actionType: "refund",
      reason: "Donor requested a refund",
      confirmationToken: "confirm-refund",
      payload: { amount: 5000 },
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.actionType).toBe("refund");
  });

  it("removes POST_CORRECTION_REQUEST_DECISION and decisionRequestSchema from the legacy route", () => {
    expect(routeSource).not.toContain("POST_CORRECTION_REQUEST_DECISION");
    expect(routeSource).not.toContain("decisionRequestSchema");
  });

  it("removes GET_RECEIPT_SNAPSHOT_PDF and keeps receiptFileVisible gated by tenant PDF capability in the detail GET, which the route re-exports", () => {
    for (const source of [routeSource, detailGetSource]) {
      expect(source).not.toContain("export const GET_RECEIPT_SNAPSHOT_PDF");
      expect(source).not.toContain("contribution_receipt_snapshots");
    }

    expect(routeSource).toContain('export { GET } from "./detail-get";');
    expect(detailGetSource).toContain("holdsReceiptSnapshotPdfCapability({");
    expect(detailGetSource).toContain("receiptFileVisible: pdfVisible");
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
  };

  it("projects each correction request as its id, action, status, reason, requester id and time, and keeps the concurrency revision the detail had before the legacy request fields were retired", () => {
    const detail = buildContributionDetail(
      detailInputWithCorrectionRequests([pendingRequest]),
    );

    const projected = projectContributionDetailForViewer(detail, [
      "contributions.view_detail",
    ]);

    expect(projected.correctionRequests).toEqual([pendingRequest]);
    expect(detail.revision).toBe("2026-05-01T00:00:00.000Z#0#8e94943a6dcbb7a6");

    const materialChange = buildContributionDetail(
      detailInputWithCorrectionRequests([
        { ...pendingRequest, status: "approved" },
      ]),
    );

    expect(materialChange.revision).not.toBe(detail.revision);
  });
});

const staff = { ...administrator, isTenantAdmin: false };

function expectInertDownloadHeaders(response: Response) {
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("inert download headers across download routes (AL-2671 N6 part 3d)", () => {
  it("sets nosniff, private no-store, and attachment on CRM report export", async () => {
    const request = new NextRequest(
      "http://localhost/api/admin/crm/reports/export?slice=donors",
      { headers: { ...callerHeaders(staff), "sec-fetch-site": "same-origin" } },
    );

    stubCaller(staff, async (input, init) => {
      const { pathname } = postgrestRequestUrl(input);

      if (pathname === "/rest/v1/rpc/check_staff_session") {
        return Response.json({
          state: "active",
          user_id: staff.userId,
          session_id: "session",
          proof: "password",
        });
      }

      if (pathname === "/rest/v1/field_policies") {
        return Response.json([
          {
            record_type: "crm_report_groups",
            field_key: "label",
            surface: "mission_control",
            tenant_id: null,
            visible: true,
            editable: false,
            exportable: true,
            sensitivity_category: "public",
          },
        ]);
      }

      if (pathname === "/rest/v1/rpc/staff_giving_report_snapshot") {
        return staffReportAnswer(
          {},
          await parsePostgrestJsonBody(init, z.json()),
        );
      }

      throw new Error(`Unexpected CRM export request ${pathname}`);
    });
    const logExport = vi.fn(async () => {});

    const response = await runWithOperationResources(
      { getAdminClient, createAuditLogger: () => ({ logExport }) },
      () => crmExportGET(request),
    );

    expect(logExport).toHaveBeenCalledOnce();

    expect(response.status).toBe(200);
    expectInertDownloadHeaders(response);
  });

  it("sets nosniff, private no-store, and attachment on donor statement download", async () => {
    const donor = {
      ...administrator,
      role: "donor" as const,
      staffRole: null,
      isTenantAdmin: false,
    };

    stubCaller(donor, async (input, init) => {
      const url = postgrestRequestUrl(input);

      if (
        url.pathname !== "/rest/v1/rpc/donor_annual_activity" ||
        url.searchParams.get("order") !== "page_number.asc" ||
        new Headers(init?.headers).get("prefer") !== "count=exact"
      ) {
        throw new Error("Unexpected statement query");
      }

      await expect(new Request(input, init).json()).resolves.toEqual({
        p_year: 2026,
      });

      return Response.json(
        [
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
        { headers: { "content-range": "0-0/1" } },
      );
    });

    const response = await donorStatementGET(
      new NextRequest("http://localhost/api/donor/statements/2026", {
        headers: callerHeaders(donor),
      }),
      { params: Promise.resolve({ year: "2026" }) },
    );

    expect(response.status).toBe(200);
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

  async function postAction(body: JsonObject) {
    const read = vi.fn<typeof fetch>(async () => {
      throw new Error("Unexpected receipt read or command");
    });

    const observed = stubCaller(staff, read);
    const dispatch = vi.spyOn(inngest, "send").mockResolvedValue({ ids: [] });

    const request = new NextRequest(
      "http://localhost/api/admin/contribution-operations/actions",
      {
        method: "POST",
        headers: {
          ...callerHeaders(staff),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );

    const response = await inContributionRequest(request, async () => {
      const work = workAsyncStorage.getStore();
      assert.isDefined(work);

      const scheduled = vi
        .spyOn(work.afterContext, "after")
        .mockImplementation(() => {});

      const result = await POST(request);
      expect(scheduled).not.toHaveBeenCalled();

      return result;
    });

    expect(observed.from).not.toHaveBeenCalled();
    expect(observed.rpc).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(unexpectedTransport).not.toHaveBeenCalled();

    return { response, rpc: observed.rpc };
  }

  it("returns retirement 409 for valid currentReceipt email selection with receiptEvidence before any RPC or mail send (D-18, AL-2681: the request names its source surface and the route runs on the caller's session, whose rpc is the spy)", async () => {
    const body = {
      contributionId: CONTRIBUTION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "resend_receipt",
      sourceSurface: "contribution_hub",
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

    const { response, rpc: rpcSpy } = await postAction(body);
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
    });
    expect(rpcSpy).not.toHaveBeenCalled();
    expect(getAdminClient).not.toHaveBeenCalled();
    expect(unexpectedTransport).not.toHaveBeenCalled();
  });

  it("still rejects malformed receiptEvidence or invalid currentReceipt with 400 (D-18, AL-2681: each request names its source surface, so only the evidence or currentReceipt fault refuses it)", async () => {
    const malformedEvidence = {
      contributionId: CONTRIBUTION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "resend_receipt",
      sourceSurface: "contribution_hub",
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
    const { response: malformedResponse } = await postAction(malformedEvidence);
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
          sourceSurface: "contribution_hub",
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
        sourceSurface: "contribution_hub",
        idempotencyKey: IDEMPOTENCY_KEY,
        payload: { resendOf: RESEND_OF_ID },
        receiptEvidence: validEvidence,
      }).success,
    ).toBe(true);
  });
});

describe("a request that names a deleted action type", () => {
  async function postActionType(actionType: string) {
    const read = vi.fn<typeof fetch>(async () => {
      throw new Error("Unexpected table read");
    });

    const observed = stubCaller(administrator, read);

    const request = new NextRequest(
      "http://localhost/api/admin/contribution-operations/actions",
      {
        method: "POST",
        headers: {
          ...callerHeaders(administrator),
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...VALID_ACTION_REQUEST, actionType }),
      },
    );

    const response = await inContributionRequest(request, () => POST(request));
    expect(observed.from).not.toHaveBeenCalled();
    expect(observed.rpc).not.toHaveBeenCalled();

    const body: unknown = await response.json();

    return {
      status: response.status,
      body,
      tablesRead: read.mock.calls,
    };
  }

  it("is refused with the same 400 and message the schema gives any unknown type, before any table is read", async () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000000001",
    );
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
