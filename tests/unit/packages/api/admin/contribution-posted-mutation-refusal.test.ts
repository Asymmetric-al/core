import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  requireAuth: vi.fn(),
  requireCapability: vi.fn(),
  requestScopeOf: vi.fn(),
  getAdminClient: vi.fn(),
  createAuditLogger: vi.fn(() => ({ log: vi.fn() })),
  createRequestSessionClient: vi.fn(),
  requestCarriesSupabaseSession: vi.fn(),
  revalidateAdminContributionsCache: vi.fn(),
  loadTenantStripeSecretKey: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/identity/require-fresh-proof", () => ({
  requireFreshProof: async () => null,
}));

vi.mock("@asym/auth/context", () => ({
  contextCapabilities: (auth: { capabilities?: string[] }) =>
    auth.capabilities ?? [],
  getAuthContext: mocks.getAuthContext,
  requireAuth: mocks.requireAuth,
  requireCapability: mocks.requireCapability,
  requireRoleClass: vi.fn(),
  requireTenantAdministrator: vi.fn(),
  requestScopeOf: mocks.requestScopeOf,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: mocks.getAdminClient,
}));

vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: mocks.createAuditLogger,
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  () => ({
    createRequestSessionClient: mocks.createRequestSessionClient,
    requestCarriesSupabaseSession: mocks.requestCarriesSupabaseSession,
  }),
);

vi.mock("../../../../../packages/api/src/shared/cache-tags", () => ({
  revalidateAdminContributionsCache: mocks.revalidateAdminContributionsCache,
}));

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/tenant-stripe-key",
  () => ({
    loadTenantStripeSecretKey: mocks.loadTenantStripeSecretKey,
  }),
);

import { buildContributionActionAvailability } from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { buildInlineContributionActions } from "../../../../../packages/api/src/admin/contribution-operations/inline-actions";
import {
  applyContributionCorrection,
  loadContributionDetailFromSupabase,
} from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { refundContributionThroughStripe } from "../../../../../packages/api/src/admin/contribution-operations/refunds";
import { POST } from "../../../../../packages/api/src/admin/contribution-operations/route";
import { projectContributionDetailForViewer } from "../../../../../packages/api/src/admin/contribution-operations/viewer-projection";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const STAGED_GIFT_ID = "33333333-3333-4333-8333-333333333333";
const DONOR_ID = "44444444-4444-4444-8444-444444444444";
const FUND_ID = "55555555-5555-4555-8555-555555555555";
const PROFILE_ID = "66666666-6666-4666-8666-666666666666";
const USER_ID = "77777777-7777-4777-8777-777777777777";
const POSTED_GIFT_ID = "88888888-8888-4888-8888-888888888888";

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

function makeTableChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const returnChain = () => chain;

  for (const method of [
    "select",
    "eq",
    "in",
    "neq",
    "is",
    "order",
    "range",
    "limit",
    "insert",
    "update",
    "upsert",
  ]) {
    chain[method] = vi.fn(returnChain);
  }

  chain.maybeSingle = vi.fn().mockResolvedValue(result);
  chain.single = vi.fn().mockResolvedValue(result);
  chain.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(result).then(resolve);

  return chain;
}

function makeAdminStub(options: {
  intakeFormat: "line_based" | "legacy";
  stagedStatus: string | null;
  hasPostedGiftRow?: boolean;
  approvalMode?: "no_approval_required" | "separation_of_duties";
  receiptStatus?: string;
}) {
  const adjustmentInserts: Array<Record<string, unknown>> = [];
  const requestInserts: Array<Record<string, unknown>> = [];
  const refundAttemptInserts: Array<Record<string, unknown>> = [];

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

  const client = {
    rpc: vi.fn((name: string, args: Record<string, unknown> = {}) => {
      if (name === "line_based_gift_lines") {
        expect(args).toEqual({
          p_tenant_id: TENANT_ID,
          p_donation_ids: [DONATION_ID],
        });

        return makeTableChain({
          data: [
            {
              donation_id: DONATION_ID,
              line_number: 1,
              amount: 10000,
              fund_id: FUND_ID,
              fund_name: "General",
              missionary_id: null,
              worker_public_name: null,
              is_fee_cover: false,
            },
          ],
          error: null,
        });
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

      return { data: null, error: null };
    }),
    from: vi.fn((table: string) => {
      if (table === "donations") {
        return makeTableChain({ data: donationRow, error: null });
      }

      if (table === "staged_gifts") {
        return makeTableChain({ data: stagedRow, error: null });
      }

      if (table === "posted_gifts") {
        return makeTableChain({
          data: options.hasPostedGiftRow ? { id: POSTED_GIFT_ID } : null,
          error: null,
        });
      }

      if (table === "donors") {
        return makeTableChain({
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
        });
      }

      if (table === "funds") {
        return makeTableChain({
          data: [{ id: FUND_ID, name: "General Fund", system_purpose: null }],
          error: null,
        });
      }

      if (table === "contribution_approval_policies") {
        return makeTableChain({
          data: {
            mode: options.approvalMode ?? "no_approval_required",
            amount_threshold_cents: null,
            approval_required_actions: [],
          },
          error: null,
        });
      }

      if (table === "contribution_adjustments") {
        const chain = makeTableChain({ data: [], error: null });
        chain.insert = vi.fn((row: Record<string, unknown>) => {
          adjustmentInserts.push(row);

          return makeTableChain({
            data: { id: "adj-r1-1" },
            error: null,
          });
        });

        return chain;
      }

      if (table === "contribution_correction_requests") {
        const chain = makeTableChain({ data: [], error: null });
        chain.insert = vi.fn((row: Record<string, unknown>) => {
          requestInserts.push(row);

          return makeTableChain({
            data: { id: "req-r1-1" },
            error: null,
          });
        });

        return chain;
      }

      if (table === "contribution_refund_attempts") {
        const chain = makeTableChain({ data: null, error: null });
        chain.upsert = vi.fn((row: Record<string, unknown>) => {
          refundAttemptInserts.push(row);

          return makeTableChain({ data: null, error: null });
        });

        return chain;
      }

      if (
        table === "contribution_operation_audit_events" ||
        table === "contribution_corrections"
      ) {
        const chain = makeTableChain({ data: [], error: null });
        chain.insert = vi.fn(() =>
          makeTableChain({ data: { id: `${table}-1` }, error: null }),
        );

        return chain;
      }

      return makeTableChain({ data: [], error: null });
    }),
  } as unknown as AdminSupabaseClient;

  return { client, adjustmentInserts, requestInserts, refundAttemptInserts };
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
    } as Parameters<typeof buildContributionDetail>[0]["donation"],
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

    const auth = {
      isAuthenticated: true,
      tenantId: TENANT_ID,
      userId: USER_ID,
      profileId: PROFILE_ID,
      role: "staff",
      capabilities: ALL_CAPABILITIES,
    };

    mocks.getAuthContext.mockResolvedValue(auth);
    mocks.requireAuth.mockReturnValue(auth);
    mocks.requireCapability.mockReturnValue(auth);
    mocks.requestScopeOf.mockReturnValue({ tenantId: TENANT_ID });
    mocks.requestCarriesSupabaseSession.mockReturnValue(true);
    mocks.loadTenantStripeSecretKey.mockResolvedValue("sk_test_never_called");
  });

  it("blocks refund and correction availability on a posted line-based gift with plain words", () => {
    const rawAvailability = buildContributionActionAvailability({
      stagedGift: {
        id: STAGED_GIFT_ID,
        status: "posted",
        receiptStatus: "pending",
        crmPostStatus: null,
      },
      paymentStatus: "completed",
      isPostedLineBasedGift: true,
      refund: {
        amountCents: 10_000,
        refundedAmountCents: 0,
        hasProviderCharge: true,
      },
    } as Parameters<typeof buildContributionActionAvailability>[0]);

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
    } as Parameters<typeof buildInlineContributionActions>[0]);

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

  it("keeps refund available for a paid unposted line-based gift and leaves legacy gifts unchanged", () => {
    const unpostedDetail = buildTestDetail({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
    });

    const unpostedProjected = projectContributionDetailForViewer(
      unpostedDetail,
      ALL_CAPABILITIES,
    );

    expect(
      unpostedProjected.actionAvailability.find(
        (entry) => entry.actionType === "refund",
      )?.available,
    ).toBe(true);

    const legacyDetail = buildTestDetail({
      intakeFormat: "legacy",
      stagedStatus: "posted",
    });

    const legacyProjected = projectContributionDetailForViewer(
      legacyDetail,
      ALL_CAPABILITIES,
    );

    expect(
      legacyProjected.actionAvailability.find(
        (entry) => entry.actionType === "refund",
      )?.available,
    ).toBe(true);
    expect(
      legacyProjected.actionAvailability.find(
        (entry) => entry.actionType === "amount_correction",
      )?.available,
    ).toBe(true);
    expect(
      legacyProjected.actionAvailability.find(
        (entry) => entry.actionType === "fund_correction",
      )?.available,
    ).toBe(true);
  });

  it("refuses direct POST refund and correction requests on a posted line-based gift with 409 before touching Stripe or writing adjustments", async () => {
    const admin = makeAdminStub({
      intakeFormat: "line_based",
      stagedStatus: "posted",
      hasPostedGiftRow: true,
      approvalMode: "separation_of_duties",
    });

    mocks.getAdminClient.mockReturnValue({ client: admin.client, error: null });

    const refundResponse = await POST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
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

    const refundBody = (await refundResponse.json()) as { error?: string };
    expect(refundResponse.status, JSON.stringify(refundBody)).toBe(409);
    expect(refundBody.error).toMatch(/posted gift/i);
    expect(refundBody.error).toMatch(/corrections/i);

    const correctionResponse = await POST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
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

    expect(correctionResponse.status).toBe(409);

    const correctionBody = (await correctionResponse.json()) as {
      error?: string;
    };

    expect(correctionBody.error).toMatch(/posted gift/i);
    expect(correctionBody.error).toMatch(/corrections/i);
    expect(mocks.loadTenantStripeSecretKey).not.toHaveBeenCalled();
    expect(admin.adjustmentInserts).toHaveLength(0);
    expect(admin.requestInserts).toHaveLength(0);
    expect(admin.refundAttemptInserts).toHaveLength(0);
  });

  it("refuses refundContributionThroughStripe and applyContributionCorrection directly on posted line-based gifts", async () => {
    const admin = makeAdminStub({
      intakeFormat: "line_based",
      stagedStatus: "posted",
      hasPostedGiftRow: true,
    });

    const stripeSpy = vi.fn();

    await expect(
      refundContributionThroughStripe({
        supabaseAdmin: admin.client,
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        amount: 4000,
        reason: "Partial refund",
        confirmationToken: "confirm-direct",
        idempotencyKey: "refund-direct-r1",
        createStripe: stripeSpy,
      }),
    ).rejects.toThrow(/posted gift/i);
    expect(stripeSpy).not.toHaveBeenCalled();

    await expect(
      applyContributionCorrection({
        supabaseAdmin: admin.client,
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        actionType: "amount_correction",
        payload: { amount: 8000 },
        reason: "Direct correction",
        actorProfileId: PROFILE_ID,
        sourceSurface: "contribution_hub",
      }),
    ).rejects.toThrow(/posted gift/i);
    expect(admin.adjustmentInserts).toHaveLength(0);
  });

  it("allows refund on a paid unposted line-based gift and correction on a legacy gift", async () => {
    const unpostedAdmin = makeAdminStub({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
      hasPostedGiftRow: false,
    });

    const stripeMock = {
      charges: {
        retrieve: vi.fn().mockResolvedValue({
          id: "ch_r1_test",
          amount: 10_000,
          amount_refunded: 0,
        }),
      },
      paymentIntents: { retrieve: vi.fn() },
      refunds: {
        create: vi.fn().mockResolvedValue({
          id: "re_r1_pending",
          status: "pending",
        }),
      },
    };

    const claimAttemptChain = makeTableChain({
      data: {
        id: "attempt-r1-1",
        tenant_id: TENANT_ID,
        donation_id: DONATION_ID,
        idempotency_key: "refund-unposted-r1",
        requested_amount: 4000,
        state: "claimed",
        provider_outcome: null,
        provider_reference_id: null,
        correction_id: null,
        claimed_at: "2026-12-01T00:10:00.000Z",
        finalized_at: null,
        created_at: "2026-12-01T00:10:00.000Z",
        updated_at: "2026-12-01T00:10:00.000Z",
      },
      error: null,
    });

    const origFrom = unpostedAdmin.client.from as ReturnType<typeof vi.fn>;
    origFrom.mockImplementation((table: string) => {
      if (table === "contribution_refund_attempts") {
        const chain = makeTableChain({ data: null, error: null });
        chain.upsert = vi.fn(() => claimAttemptChain);
        chain.update = vi.fn(() => claimAttemptChain);

        return chain;
      }

      return makeAdminStub({
        intakeFormat: "line_based",
        stagedStatus: "needs_review",
        hasPostedGiftRow: false,
      }).client.from(table);
    });

    const outcome = await refundContributionThroughStripe({
      supabaseAdmin: unpostedAdmin.client,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      amount: 4000,
      reason: "Pre-posting refund",
      confirmationToken: "confirm-unposted",
      idempotencyKey: "refund-unposted-r1",
      createStripe: () => stripeMock as never,
    });

    expect(outcome.status).toBe("pending");
    expect(stripeMock.refunds.create).toHaveBeenCalledOnce();

    const legacyAdmin = makeAdminStub({
      intakeFormat: "legacy",
      stagedStatus: "posted",
      hasPostedGiftRow: false,
      receiptStatus: "not_required",
    });

    const applied = await applyContributionCorrection({
      supabaseAdmin: legacyAdmin.client,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      actionType: "amount_correction",
      payload: { amount: 8000 },
      reason: "Legacy gift adjustment",
      actorProfileId: PROFILE_ID,
      sourceSurface: "contribution_hub",
    });

    expect(applied.status).toBe("applied");
    expect(legacyAdmin.adjustmentInserts).toHaveLength(1);
  });

  it("A1: refuses amount and fund corrections on unposted line-based gifts in availability, detail, inline, POST, and direct apply with plain words pointing to allocation review", async () => {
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
    } as Parameters<typeof buildInlineContributionActions>[0]);

    for (const actionType of [
      "amount_correction",
      "fund_correction",
    ] as const) {
      const entry = inline.entries.find(
        (candidate) => candidate.actionType === actionType,
      );

      expect(entry?.available, `inline ${actionType}`).toBe(false);
      expect(entry?.blockedReason, `inline ${actionType}`).toMatch(
        /allocation review/i,
      );
    }

    const unpostedAdmin = makeAdminStub({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
      hasPostedGiftRow: false,
      approvalMode: "separation_of_duties",
    });

    mocks.getAdminClient.mockReturnValue({
      client: unpostedAdmin.client,
      error: null,
    });

    const postResp = await POST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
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

    const postBody = (await postResp.json()) as { error?: string };
    expect(postResp.status, JSON.stringify(postBody)).toBe(409);
    expect(postBody.error).toMatch(/allocation review/i);
    expect(unpostedAdmin.adjustmentInserts).toHaveLength(0);
    expect(unpostedAdmin.requestInserts).toHaveLength(0);

    await expect(
      applyContributionCorrection({
        supabaseAdmin: unpostedAdmin.client,
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        actionType: "amount_correction",
        payload: { amount: 8000 },
        reason: "Direct unposted line-based adjustment",
        actorProfileId: PROFILE_ID,
        sourceSurface: "contribution_hub",
      }),
    ).rejects.toThrow(/allocation review/i);
    expect(unpostedAdmin.adjustmentInserts).toHaveLength(0);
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
          crmPostStatus: null,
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
      } as Parameters<typeof buildContributionActionAvailability>[0]);

      const approve = availability.find(
        (entry) => entry.actionType === "approve_staged_gift",
      );

      expect(approve?.available, refundBlockState).toBe(false);
      expect(approve?.blockedReason, refundBlockState).toMatch(
        /received and not counted/i,
      );
    }
  });

  it("shows the matching recovery reason on the gift's blocked posting action", async () => {
    const { client } = makeAdminStub({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
    });

    const from = vi.mocked(client.from);
    const original = from.getMockImplementation()!;
    from.mockImplementation(((table: string) => {
      if (table === "contribution_refund_attempts") {
        return makeTableChain({
          data: [{ id: "live", state: "claimed" }],
          error: null,
        });
      }

      if (table === "contribution_operation_audit_events") {
        return makeTableChain({
          data: [
            {
              operation: "refund",
              reason: "Older payment requires review",
              downstream_effects: { refundAttemptId: "old" },
            },
            {
              operation: "refund",
              reason: "The provider outcome could not be confirmed.",
              downstream_effects: { refundAttemptId: "live" },
            },
          ],
          error: null,
        });
      }

      return original(table);
    }) as typeof client.from);

    const detail = await loadContributionDetailFromSupabase({
      supabaseAdmin: client,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    expect(
      detail.actionAvailability.find(
        (row) => row.actionType === "approve_staged_gift",
      ),
    ).toMatchObject({
      available: false,
      blockedReason: "The provider outcome could not be confirmed.",
    });
  });

  it("A2: reserves the refund attempt in the database before calling any Stripe endpoint and never calls Stripe if concurrent posting won the lock", async () => {
    const unpostedAdmin = makeAdminStub({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
      hasPostedGiftRow: false,
    });

    const callOrder: string[] = [];
    (unpostedAdmin.client as unknown as Record<string, unknown>).rpc = vi.fn(
      async (fn: string) => {
        callOrder.push(`rpc:${fn}`);

        if (fn === "claim_contribution_refund_attempt_locked") {
          return {
            data: null,
            error: {
              code: "23514",
              message: "posted_gift_mutation_refused",
            },
          };
        }

        return { data: null, error: null };
      },
    );

    const stripeMock = {
      charges: {
        retrieve: vi.fn(async () => {
          callOrder.push("stripe:charges.retrieve");

          return { id: "ch_r1_test", amount: 10_000, amount_refunded: 0 };
        }),
      },
      paymentIntents: { retrieve: vi.fn() },
      refunds: {
        create: vi.fn(async () => {
          callOrder.push("stripe:refunds.create");

          return { id: "re_never", status: "succeeded" };
        }),
      },
    };

    await expect(
      refundContributionThroughStripe({
        supabaseAdmin: unpostedAdmin.client,
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        amount: 4000,
        reason: "Race against posting",
        confirmationToken: "confirm-a2-race",
        idempotencyKey: "refund-a2-race-key",
        createStripe: () => stripeMock as never,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/posted gift/i),
    });
    expect(callOrder).toEqual(["rpc:claim_contribution_refund_attempt_locked"]);
    expect(stripeMock.charges.retrieve).not.toHaveBeenCalled();
    expect(stripeMock.refunds.create).not.toHaveBeenCalled();
  });

  it("A6: blocks resend_receipt in availability and refuses POST resend_receipt for an unposted line-based gift while allowing it once posted", async () => {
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

    const unpostedAdmin = makeAdminStub({
      intakeFormat: "line_based",
      stagedStatus: "needs_review",
      hasPostedGiftRow: false,
    });

    mocks.getAdminClient.mockReturnValue({
      client: unpostedAdmin.client,
      error: null,
    });

    const resp = await POST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            actionType: "resend_receipt",
            contributionId: DONATION_ID,
            stagedGiftId: STAGED_GIFT_ID,
            sourceSurface: "contribution_hub",
            payload: { stagedGiftId: STAGED_GIFT_ID },
          }),
        },
      ),
    );

    const body = (await resp.json()) as { error?: string };
    expect(resp.status, JSON.stringify(body)).toBe(409);
    expect(body.error).toMatch(/approved and posted/i);
  });
});
