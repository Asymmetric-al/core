import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import {
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import {
  afterAll,
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { buildContributionActionAvailability } from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { buildInlineContributionActions } from "../../../../../packages/api/src/admin/contribution-operations/inline-actions";
import { POST } from "../../../../../packages/api/src/admin/contribution-operations/route";
import { projectContributionDetailForViewer } from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";

import {
  administrator,
  callerFetch,
  callerHeaders,
  contributionListRows,
} from "./organization-funds-fixture";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
});

afterAll(() => vi.unstubAllEnvs());

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const STAGED_GIFT_ID = "33333333-3333-4333-8333-333333333333";
const DONOR_ID = "44444444-4444-4444-8444-444444444444";
const FUND_ID = "55555555-5555-4555-8555-555555555555";
const PROFILE_ID = "66666666-6666-4666-8666-666666666666";
const USER_ID = "77777777-7777-4777-8777-777777777777";
const POSTED_GIFT_ID = "88888888-8888-4888-8888-888888888888";

const staff = {
  ...administrator,
  tenantId: TENANT_ID,
  userId: USER_ID,
  profileId: PROFILE_ID,
};

const offline = vi.fn<typeof fetch>();
const providerCalls = vi.fn();

const errorBody = z.looseObject({ error: z.string().optional() });

const ALL_CAPABILITIES = [
  "admin.gifts.manage",
  "contributions.view_detail",
  "contributions.apply_corrections",
  "contributions.request_corrections",
  "contributions.approve_corrections",
  "contributions.run_refunds",
  "contributions.use_provider_actions",
  "contributions.manage_receipts",
];

const payloadSchema = z.record(z.string(), z.json());

type Payload = z.infer<typeof payloadSchema>;

function stubContributionSession(options: {
  intakeFormat: "line_based" | "legacy";
  stagedStatus: string | null;
  hasPostedGiftRow?: boolean;
  approvalMode?: "no_approval_required" | "separation_of_duties";
  receiptStatus?: string;
}) {
  const resendCalls: Payload[] = [];
  const adminCalls: string[] = [];
  const adjustmentInserts: Payload[] = [];
  const requestInserts: Payload[] = [];
  const refundAttemptInserts: Payload[] = [];

  const donationRow = {
    id: DONATION_ID,
    tenant_id: TENANT_ID,
    donor_id: DONOR_ID,
    missionary_id: null,
    fund_id: FUND_ID,
    amount: 10_000,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    notes: null,
    stripe_payment_intent_id: "pi_r1_test",
    stripe_charge_id: "ch_r1_test",
    stripe_refund_ids: [],
    livemode: false,
    gift_date: "2026-12-01",
    campaign_id: null,
    pledge_id: null,
    processed_at: "2026-12-01T00:00:00.000Z",
    completed_at: "2026-12-01T00:00:00.000Z",
    failed_at: null,
    error_code: null,
    error_message: null,
    refunded_at: null,
    refund_amount: 0,
    source: "online",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    intake_format: options.intakeFormat,
  };

  const stagedRow = options.stagedStatus
    ? {
        id: STAGED_GIFT_ID,
        donation_id: DONATION_ID,
        donor_id: DONOR_ID,
        status: options.stagedStatus,
        review_reason: null,
        receipt_status: options.receiptStatus ?? "pending",
        crm_post_status: null,
        twenty_record_id: null,
        updated_at: "2026-12-01T00:05:00.123456+00:00",
      }
    : null;

  function expectLineQuery(args: Payload) {
    expect(args).toEqual({
      p_tenant_id: TENANT_ID,
      p_donation_ids: [DONATION_ID],
    });
  }

  function rpc(name: string, args: Payload) {
    if (name === "staff_contribution_list") {
      return {
        data: contributionListRows([donationRow], args)[0],
        error: null,
      };
    }

    if (name === "staff_staged_gift_holds") {
      expect(args).toEqual({ p_staged_gift_id: STAGED_GIFT_ID });

      return { data: [], error: null };
    }

    if (name === "staff_gift_command_history") {
      expect(args).toEqual({ p_donation_id: DONATION_ID });

      return { data: [], error: null };
    }

    if (name === "request_receipt_resend") {
      resendCalls.push(args);

      return {
        data: null,
        error: { code: "P0001", message: "unposted_line_based_receipt" },
      };
    }

    if (name === "line_based_gift_lines") {
      expectLineQuery(args);

      return {
        data: [
          {
            donation_id: DONATION_ID,
            line_number: 1,
            amount: 10_000,
            fund_id: FUND_ID,
            fund_name: "General",
            missionary_id: null,
            worker_public_name: null,
            is_fee_cover: false,
          },
        ],
        error: null,
      };
    }

    if (name === "apply_contribution_adjustment_locked") {
      if (options.intakeFormat === "line_based") {
        const posted =
          options.stagedStatus === "posted" ||
          options.hasPostedGiftRow === true;

        return {
          data: null,
          error: {
            code: "23514",
            message: posted
              ? "posted_gift_mutation_refused"
              : "line_based_unposted_correction_refused",
          },
        };
      }

      adjustmentInserts.push(args);

      return {
        data: [
          {
            adjustment_id: "adj-r1-1",
            reused: false,
            existing_donation_id: args.p_donation_id,
            existing_adjustment_type: args.p_adjustment_type,
            existing_effective_values: args.p_effective_values,
            decision_recorded: Boolean(args.p_correction_request_id),
          },
        ],
        error: null,
      };
    }

    if (name === "claim_contribution_refund_attempt_locked") {
      const posted =
        options.intakeFormat === "line_based" &&
        (options.stagedStatus === "posted" ||
          options.hasPostedGiftRow === true);

      if (posted) {
        return {
          data: null,
          error: {
            code: "23514",
            message: "posted_gift_mutation_refused",
          },
        };
      }

      refundAttemptInserts.push(args);

      return {
        data: [
          {
            id: "attempt-r1-1",
            tenant_id: args.p_tenant_id,
            donation_id: args.p_donation_id,
            idempotency_key: args.p_idempotency_key,
            requested_amount: args.p_requested_amount,
            state: "claimed",
            provider_outcome: null,
            provider_reference_id: null,
            correction_id: null,
            claimed_at: "2026-12-01T00:10:00.000Z",
            finalized_at: null,
            created_at: "2026-12-01T00:10:00.000Z",
            updated_at: "2026-12-01T00:10:00.000Z",
            reused: false,
            decision_recorded: Boolean(args.p_correction_request_id),
          },
        ],
        error: null,
      };
    }

    if (name === "advance_contribution_refund_attempt") {
      const now = new Date().toISOString();

      return {
        data: [
          {
            id: args.p_attempt_id,
            tenant_id: args.p_tenant_id,
            donation_id: DONATION_ID,
            idempotency_key: "refund-unposted-r1",
            requested_amount: 4000,
            state: "claimed",
            claimed_at: now,
            created_at: now,
            updated_at: now,
            recovery_context: {
              approvalId: null,
              parameters: args.p_parameters,
            },
          },
        ],
        error: null,
      };
    }

    if (name === "finalize_contribution_refund_attempt_locked") {
      return {
        data: [
          {
            id: "attempt-r1-1",
            tenant_id: args.p_tenant_id,
            donation_id: DONATION_ID,
            idempotency_key: args.p_idempotency_key,
            requested_amount: 5000,
            state: "finalized",
            provider_outcome: args.p_provider_outcome,
            provider_reference_id: args.p_provider_reference_id ?? null,
            correction_id: null,
            claimed_at: "2026-12-01T00:10:00.000Z",
            finalized_at: "2026-12-01T00:10:01.000Z",
            created_at: "2026-12-01T00:10:00.000Z",
            updated_at: "2026-12-01T00:10:01.000Z",
            applied: true,
            reason: "finalized",
          },
        ],
        error: null,
      };
    }

    if (name === "release_contribution_refund_claim_locked") {
      return { data: true, error: null };
    }

    throw new Error(`Unexpected RPC ${name}`);
  }

  function tableRead(table: string) {
    if (table === "donations") {
      return { data: donationRow, error: null };
    }

    if (table === "staged_gifts") {
      return { data: stagedRow, error: null };
    }

    if (table === "posted_gifts") {
      return {
        data: options.hasPostedGiftRow ? { id: POSTED_GIFT_ID } : null,
        error: null,
      };
    }

    if (table === "donors") {
      return {
        data: {
          id: DONOR_ID,
          profile_id: null,
          name: "Jordan Donor",
          email: "jordan@example.test",
          phone: null,
          mobile: null,
          location: null,
          organization: null,
        },
        error: null,
      };
    }

    if (table === "funds") {
      return {
        data: [{ id: FUND_ID, name: "General Fund", system_purpose: null }],
        error: null,
      };
    }

    if (table === "contribution_approval_policies") {
      return {
        data: {
          mode: options.approvalMode ?? "no_approval_required",
          amount_threshold_cents: null,
          approval_required_actions: [],
        },
        error: null,
      };
    }

    if (table === "contribution_refund_attempts") {
      return { data: null, error: null };
    }

    if (
      [
        "contribution_operation_audit_events",
        "contribution_corrections",
        "contribution_correction_requests",
        "donation_crm_links",
        "staged_gift_holds",
        "staged_gift_allocations",
        "contribution_adjustments",
        "contribution_receipt_delivery_policies",
        "donor_pledges",
      ].includes(table)
    ) {
      return { data: [], error: null };
    }

    throw new Error(`Unexpected table ${table}`);
  }

  const transport: typeof fetch = async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);

    if (table === "rpc/check_staff_session") {
      const args = await parsePostgrestJsonBody(init, payloadSchema);

      if (args.p_tenant_id !== TENANT_ID) {
        throw new Error("Unexpected session tenant");
      }

      return Response.json({
        state: "active",
        user_id: USER_ID,
        session_id: "session",
        proof: "password",
      });
    }

    if (table.startsWith("rpc/")) {
      const { data, error } = rpc(
        table.slice(4),
        await parsePostgrestJsonBody(init, payloadSchema),
      );

      return error
        ? Response.json(error, { status: 400 })
        : Response.json(data);
    }

    if (init?.method === "POST") {
      const row = await parsePostgrestJsonBody(init, payloadSchema);

      switch (table) {
        case "contribution_adjustments": {
          adjustmentInserts.push(row);

          return Response.json({ id: "adj-r1-1" });
        }

        case "contribution_correction_requests": {
          requestInserts.push(row);

          return Response.json({ id: "req-r1-1" });
        }

        case "contribution_refund_attempts": {
          refundAttemptInserts.push(row);

          return Response.json(null);
        }

        case "contribution_operation_audit_events":
        case "contribution_corrections": {
          return Response.json({ id: `${table}-1` });
        }

        default: {
          throw new Error(`Unexpected insert into ${table}`);
        }
      }
    }

    return Response.json(tableRead(table).data);
  };

  const caller = callerFetch(
    staff,
    async (url, request) => {
      if (
        !url.pathname.startsWith("/rest/v1/") ||
        !["GET", "POST"].includes(request.method)
      ) {
        throw new Error(`Unexpected session call ${url.pathname}`);
      }

      return await transport(request.url, {
        headers: request.headers,
        method: request.method,
        body: request.method === "POST" ? await request.text() : undefined,
      });
    },
    "contribution-fixture",
  );

  offline.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (
      url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
      /stripe|payment_settings/.test(url.pathname)
    ) {
      providerCalls(url.pathname);
      throw new Error("Unexpected provider access");
    }

    if (request.headers.get("authorization") === "Bearer offline-admin") {
      adminCalls.push(url.pathname);

      if (
        !url.pathname.startsWith("/rest/v1/") ||
        !["GET", "POST"].includes(request.method)
      ) {
        throw new Error("Unexpected admin call");
      }

      return await transport(input, init);
    }

    return await caller(request);
  });
  vi.stubGlobal("fetch", offline);

  return {
    adjustmentInserts,
    requestInserts,
    refundAttemptInserts,
    adminCalls,
    resendCalls,
  };
}

function buildTestDetail(options: {
  intakeFormat: "line_based" | "legacy";
  stagedStatus: string | null;
}) {
  return buildContributionDetail({
    donation: {
      id: DONATION_ID,
      tenantId: TENANT_ID,
      donorId: DONOR_ID,
      missionaryId: null,
      fundId: FUND_ID,
      amount: 10_000,
      currency: "usd",
      status: "completed",
      donationType: "one_time",
      paymentMethod: "card",
      isRecurring: false,
      recurringInterval: null,
      notes: null,
      stripePaymentIntentId: "pi_r1_test",
      stripeChargeId: "ch_r1_test",
      giftDate: "2026-12-01",
      campaignId: null,
      pledgeId: null,
      processedAt: "2026-12-01T00:00:00.000Z",
      completedAt: "2026-12-01T00:00:00.000Z",
      failedAt: null,
      errorCode: null,
      errorMessage: null,
      refundedAt: null,
      refundAmount: 0,
      source: "online",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      intakeFormat: options.intakeFormat,
    },
    stagedGift: options.stagedStatus
      ? {
          id: STAGED_GIFT_ID,
          status: options.stagedStatus,
          receiptStatus: "pending",
          crmPostStatus: null,
          reviewReason: null,
          twentyRecordId: null,
        }
      : null,
  });
}

describe("WP8b PR 2b R1: posted line-based gifts refuse refunds and corrections until posted entries have a writer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    for (const result of offline.mock.settledResults) {
      if (result.type === "rejected") {
        throw new Error("Unexpected contribution request", {
          cause: result.value,
        });
      }
    }
  });

  it("blocks refund and correction availability on a posted line-based gift with plain words", () => {
    const rawAvailability = buildContributionActionAvailability({
      stagedGift: {
        id: STAGED_GIFT_ID,
        status: "posted",
        receiptStatus: "pending",
      },
      paymentStatus: "completed",
      isPostedLineBasedGift: true,
      refund: {
        amountCents: 10_000,
        refundedAmountCents: 0,
        hasProviderCharge: true,
      },
    });

    const refundEntry = rawAvailability.find(
      (entry) => entry.actionType === "refund",
    );

    expect(refundEntry?.available).toBe(false);
    expect(refundEntry?.blockedReason).toMatch(/posted gift/i);
    expect(refundEntry?.blockedReason).toMatch(/corrections/i);
    expect(refundEntry?.nextStep).toMatch(/posted-gift corrections/i);

    const detail = buildTestDetail({
      intakeFormat: "line_based",
      stagedStatus: "posted",
    });

    const projected = projectContributionDetailForViewer(
      detail,
      ALL_CAPABILITIES,
    );

    for (const actionType of [
      "refund",
      "amount_correction",
      "fund_correction",
    ] as const) {
      const entry = projected.actionAvailability.find(
        (candidate) => candidate.actionType === actionType,
      );

      expect(entry?.available, actionType).toBe(false);
      expect(entry?.blockedReason, actionType).toMatch(/posted gift/i);
      expect(entry?.blockedReason, actionType).toMatch(/corrections/i);
    }

    const inline = buildInlineContributionActions({
      availability: rawAvailability,
      providerPaymentIntentId: "pi_r1_test",
      viewerCapabilities: ALL_CAPABILITIES,
      isPostedLineBasedGift: true,
    });

    for (const actionType of [
      "refund",
      "amount_correction",
      "fund_correction",
    ] as const) {
      const entry = inline.entries.find(
        (candidate) => candidate.actionType === actionType,
      );

      expect(entry?.available, `inline ${actionType}`).toBe(false);
      expect(entry?.blockedReason, `inline ${actionType}`).toMatch(
        /posted gift/i,
      );
    }
  });

  it("blocks legacy refund and correction availability on unposted line-based and legacy gifts", () => {
    const unpostedDetail = buildTestDetail({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
    });

    const unpostedProjected = projectContributionDetailForViewer(
      unpostedDetail,
      ALL_CAPABILITIES,
    );

    const unpostedRefund = unpostedProjected.actionAvailability.find(
      (entry) => entry.actionType === "refund",
    );

    assert.isDefined(unpostedRefund);
    expect(unpostedRefund.available).toBe(false);
    expect(unpostedRefund.blockedReason).toMatch(/retired/i);
    expect(unpostedRefund.nextStep).toMatch(/Posted gift requests/i);

    const legacyDetail = buildTestDetail({
      intakeFormat: "legacy",
      stagedStatus: "posted",
    });

    const legacyProjected = projectContributionDetailForViewer(
      legacyDetail,
      ALL_CAPABILITIES,
    );

    const legacyRefund = legacyProjected.actionAvailability.find(
      (entry) => entry.actionType === "refund",
    );

    assert.isDefined(legacyRefund);
    expect(legacyRefund.available).toBe(false);
    expect(legacyRefund.blockedReason).toMatch(/retired/i);
    expect(legacyRefund.nextStep).toMatch(/Posted gift requests/i);

    const legacyAmountCorrection = legacyProjected.actionAvailability.find(
      (entry) => entry.actionType === "amount_correction",
    );

    assert.isDefined(legacyAmountCorrection);
    expect(legacyAmountCorrection.available).toBe(false);
    expect(legacyAmountCorrection.blockedReason).toMatch(/retired/i);

    const legacyFundCorrection = legacyProjected.actionAvailability.find(
      (entry) => entry.actionType === "fund_correction",
    );

    assert.isDefined(legacyFundCorrection);
    expect(legacyFundCorrection.available).toBe(false);
    expect(legacyFundCorrection.blockedReason).toMatch(/retired/i);
  });

  it("refuses direct POST refund and correction requests on a posted line-based gift with 410 before touching Stripe or writing adjustments", async () => {
    const postedSession = stubContributionSession({
      intakeFormat: "line_based",
      stagedStatus: "posted",
      hasPostedGiftRow: true,
      approvalMode: "separation_of_duties",
    });

    const refundResponse = await POST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...callerHeaders(staff, "contribution-fixture"),
          },
          body: JSON.stringify({
            actionType: "refund",
            contributionId: DONATION_ID,
            sourceSurface: "contribution_hub",
            reason: "Donor asked for partial refund",
            confirmationToken: "confirm-r1-refund",
            payload: { amount: 4000 },
          }),
        },
      ),
    );

    const refundBody = errorBody.parse(await refundResponse.json());
    expect(refundResponse.status, JSON.stringify(refundBody)).toBe(410);
    expect(refundBody.error).toMatch(/posted gift/i);
    expect(refundBody.error).toMatch(/retired/i);

    const correctionResponse = await POST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...callerHeaders(staff, "contribution-fixture"),
          },
          body: JSON.stringify({
            actionType: "amount_correction",
            contributionId: DONATION_ID,
            sourceSurface: "contribution_hub",
            reason: "Reduce amount to 80",
            confirmationToken: "confirm-r1-correction",
            payload: { amount: 8000 },
          }),
        },
      ),
    );

    expect(correctionResponse.status).toBe(410);

    const correctionBody = errorBody.parse(await correctionResponse.json());

    expect(correctionBody.error).toMatch(/posted gift/i);
    expect(correctionBody.error).toMatch(/corrections/i);
    expect(correctionBody.error).toMatch(/retired/i);
    expect(providerCalls).not.toHaveBeenCalled();
    expect(postedSession.adjustmentInserts).toHaveLength(0);
    expect(postedSession.requestInserts).toHaveLength(0);
    expect(postedSession.refundAttemptInserts).toHaveLength(0);
  });

  it("A1: refuses amount and fund corrections on unposted line-based gifts in availability, detail, inline, and POST with plain words pointing to allocation review", async () => {
    const unpostedDetail = buildTestDetail({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
    });

    const projected = projectContributionDetailForViewer(
      unpostedDetail,
      ALL_CAPABILITIES,
    );

    for (const actionType of [
      "amount_correction",
      "fund_correction",
    ] as const) {
      const entry = projected.actionAvailability.find(
        (candidate) => candidate.actionType === actionType,
      );

      expect(entry?.available, actionType).toBe(false);
      expect(entry?.blockedReason, actionType).toMatch(/allocation review/i);
      expect(entry?.nextStep, actionType).toMatch(/allocation review/i);
    }

    const inline = buildInlineContributionActions({
      availability: unpostedDetail.actionAvailability,
      providerPaymentIntentId: "pi_r1_test",
      viewerCapabilities: ALL_CAPABILITIES,
      isLineBasedGift: true,
      isPostedLineBasedGift: false,
    });

    for (const actionType of [
      "amount_correction",
      "fund_correction",
    ] as const) {
      const entry = inline.entries.find(
        (candidate) => candidate.actionType === actionType,
      );

      expect(entry?.available, `inline ${actionType}`).toBe(false);
      expect(entry?.blockedReason, `inline ${actionType}`).toMatch(
        /allocation review.*gift total must stay the same/i,
      );
      expect(entry?.nextStep, `inline ${actionType}`).toMatch(
        /permission to apply corrections.*allocation review API/i,
      );
    }

    const unpostedSession = stubContributionSession({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
      hasPostedGiftRow: false,
      approvalMode: "separation_of_duties",
    });

    const postResp = await POST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...callerHeaders(staff, "contribution-fixture"),
          },
          body: JSON.stringify({
            actionType: "amount_correction",
            contributionId: DONATION_ID,
            sourceSurface: "contribution_hub",
            reason: "Try to adjust unposted line-based gift",
            confirmationToken: "confirm-a1-unposted",
            payload: { amount: 8000 },
          }),
        },
      ),
    );

    const postBody = errorBody.parse(await postResp.json());
    expect(postResp.status, JSON.stringify(postBody)).toBe(410);
    expect(postBody.error).toMatch(/allocation review/i);
    expect(unpostedSession.adjustmentInserts).toHaveLength(0);
    expect(unpostedSession.requestInserts).toHaveLength(0);
  });

  it("A1: marks approve_staged_gift unavailable on an unposted line-based gift when a refund attempt is reserved, pending, or done", () => {
    for (const refundBlockState of [
      "reserved_or_pending",
      "refunded",
    ] as const) {
      const availability = buildContributionActionAvailability({
        stagedGift: {
          id: STAGED_GIFT_ID,
          status: "needs_review",
          receiptStatus: "pending",
        },
        paymentStatus: "completed",
        isLineBasedGift: true,
        isPostedLineBasedGift: false,
        lineBasedRefundApprovalBlock: refundBlockState,
        refund: {
          amountCents: 10_000,
          refundedAmountCents: 0,
          hasProviderCharge: true,
        },
      });

      const approve = availability.find(
        (entry) => entry.actionType === "approve_staged_gift",
      );

      expect(approve?.available, refundBlockState).toBe(false);
      expect(approve?.blockedReason, refundBlockState).toMatch(
        /received and not counted/i,
      );
    }
  });

  it("A6: blocks resend_receipt in availability and refuses POST resend_receipt for an unposted line-based gift while allowing it once posted; the POST now runs on the caller's session with a request key, and the unposted gift is refused before request_receipt_resend runs", async () => {
    const unpostedDetail = buildTestDetail({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
    });

    const unpostedProjected = projectContributionDetailForViewer(
      unpostedDetail,
      ALL_CAPABILITIES,
    );

    const unpostedReceipt = unpostedProjected.actionAvailability.find(
      (entry) => entry.actionType === "resend_receipt",
    );

    expect(unpostedReceipt?.available).toBe(false);
    expect(unpostedReceipt?.blockedReason).toMatch(/approved and posted/i);

    const postedDetail = buildTestDetail({
      intakeFormat: "line_based",
      stagedStatus: "posted",
    });

    const postedProjected = projectContributionDetailForViewer(
      postedDetail,
      ALL_CAPABILITIES,
    );

    const postedReceipt = postedProjected.actionAvailability.find(
      (entry) => entry.actionType === "resend_receipt",
    );

    expect(postedReceipt?.available).toBe(true);

    const { resendCalls, adminCalls } = stubContributionSession({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
      hasPostedGiftRow: false,
    });

    const getAdminClient = vi.fn(() => {
      throw new Error("Unexpected service-role client");
    });

    const resp = await runWithOperationResources(
      { createAuditLogger, getAdminClient },
      () =>
        POST(
          new NextRequest(
            "http://localhost/api/admin/contribution-operations/actions",
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                ...callerHeaders(staff, "contribution-fixture"),
              },
              body: JSON.stringify({
                actionType: "resend_receipt",
                contributionId: DONATION_ID,
                stagedGiftId: STAGED_GIFT_ID,
                sourceSurface: "contribution_hub",
                idempotencyKey: "6f1c2b9e-3a4d-4e5f-8a7b-9c0d1e2f3a4b",
                payload: { stagedGiftId: STAGED_GIFT_ID },
              }),
            },
          ),
        ),
    );

    const body = errorBody.parse(await resp.json());
    expect(resp.status, JSON.stringify(body)).toBe(409);
    expect(body.error).toMatch(/approved and posted/i);
    expect(resendCalls).toHaveLength(0);
    expect(adminCalls).toEqual([]);
    expect(getAdminClient).not.toHaveBeenCalled();
  });
});
