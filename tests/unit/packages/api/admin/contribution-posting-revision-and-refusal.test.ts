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

import { executeContributionAction } from "../../../../../packages/api/src/admin/contribution-operations/actions";
import { parseContributionCommand } from "../../../../../packages/api/src/admin/contribution-operations/command";
import { createContributionActionDependencies } from "../../../../../packages/api/src/admin/contribution-operations/dependencies";
import { loadContributionDetailFromSupabase } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import {
  POST,
  POST_CORRECTION_REQUEST_DECISION,
} from "../../../../../packages/api/src/admin/contribution-operations/route";

import type { RequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const STAGED_GIFT_ID = "33333333-3333-4333-8333-333333333333";
const OLD_DONOR_ID = "44444444-4444-4444-8444-444444444444";
const NEW_DONOR_ID = "55555555-5555-4555-8555-555555555555";
const PROFILE_ID = "66666666-6666-4666-8666-666666666666";
const USER_ID = "77777777-7777-4777-8777-777777777777";
const REQUEST_ID = "88888888-8888-4888-8888-888888888888";
const IDEMPOTENCY_KEY = "99999999-9999-4999-8999-999999999999";
const PAGE_UPDATED_AT = "2026-12-01T07:00:00.000000+00:00";
const FRESH_DB_UPDATED_AT = "2026-12-01T07:05:00.000000+00:00";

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
    "limit",
    "insert",
    "update",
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
  stagedUpdatedAt?: string;
  approvalMode?: "no_approval_required" | "separation_of_duties";
  pendingRequest?: Record<string, unknown> | null;
}) {
  const stagedRow = {
    id: STAGED_GIFT_ID,
    donation_id: DONATION_ID,
    donor_id: OLD_DONOR_ID,
    status: "needs_review",
    review_reason: "manual review",
    receipt_status: "pending",
    crm_post_status: null,
    twenty_record_id: null,
    updated_at: options.stagedUpdatedAt ?? FRESH_DB_UPDATED_AT,
  };
  const donationRow = {
    id: DONATION_ID,
    tenant_id: TENANT_ID,
    donor_id: OLD_DONOR_ID,
    missionary_id: null,
    fund_id: null,
    amount: 5000,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    notes: null,
    stripe_payment_intent_id: "pi_r2_1",
    stripe_charge_id: "ch_r2_1",
    stripe_refund_ids: [],
    livemode: false,
    gift_date: "2026-12-01",
    campaign_id: null,
    pledge_id: null,
    processed_at: null,
    completed_at: "2026-12-01T07:00:00.000Z",
    failed_at: null,
    error_code: null,
    error_message: null,
    refunded_at: null,
    refund_amount: 0,
    source: "online",
    created_at: "2026-12-01T07:00:00.000Z",
    updated_at: "2026-12-01T07:00:00.000Z",
    intake_format: "line_based",
  };

  return {
    from: vi.fn((table: string) => {
      if (table === "contribution_approval_policies") {
        return makeTableChain({
          data:
            options.approvalMode === "no_approval_required"
              ? {
                  ownership_mode: "no_approval_required",
                  suppressed_gates: [],
                  stronger_approval_categories: [],
                }
              : null,
          error: null,
        });
      }
      if (table === "donations") {
        return makeTableChain({ data: donationRow, error: null });
      }
      if (table === "staged_gifts") {
        return makeTableChain({ data: stagedRow, error: null });
      }
      if (table === "posted_gifts") {
        return makeTableChain({ data: null, error: null });
      }
      if (table === "donors") {
        return makeTableChain({
          data: {
            id: OLD_DONOR_ID,
            profile_id: null,
            name: "Alice Donor",
            email: "alice@example.test",
            phone: null,
            mobile: null,
            location: null,
            organization: null,
          },
          error: null,
        });
      }
      if (table === "contribution_correction_requests") {
        if (options.pendingRequest) {
          return makeTableChain({
            data: options.pendingRequest,
            error: null,
          });
        }
        return makeTableChain({ data: [], error: null });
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
      if (table === "contribution_notification_policies") {
        return makeTableChain({
          data: { donor_relink_mode: "suppressed" },
          error: null,
        });
      }
      return makeTableChain({ data: [], error: null });
    }),
  } as unknown as AdminSupabaseClient;
}

const ALL_REFUSAL_CASES: Array<{
  pgCode: string;
  rawMessage: string;
  expectedStatus: number;
  isStale: boolean;
}> = [
  {
    pgCode: "40001",
    rawMessage: "staged_gift_stale_revision",
    expectedStatus: 409,
    isStale: true,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_already_posted",
    expectedStatus: 409,
    isStale: true,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_not_relinkable",
    expectedStatus: 409,
    isStale: true,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_refunded_or_closed",
    expectedStatus: 409,
    isStale: true,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_held",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_donor_required",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_unpaid",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_refund_reserved",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_deferred_event",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "staged_gift_allocations_unbalanced",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23514",
    rawMessage: "legacy_staged_gift_refused",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "23505",
    rawMessage: "approve_idempotency_key_conflict",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "55000",
    rawMessage: "read_committed_required",
    expectedStatus: 409,
    isStale: false,
  },
  {
    pgCode: "P0002",
    rawMessage: "staged_gift_not_found",
    expectedStatus: 404,
    isStale: false,
  },
  {
    pgCode: "P0002",
    rawMessage: "donor_not_found",
    expectedStatus: 404,
    isStale: false,
  },
  {
    pgCode: "P0002",
    rawMessage: "legal_entity_not_found",
    expectedStatus: 404,
    isStale: false,
  },
  {
    pgCode: "22023",
    rawMessage: "staged_gift_approve_reason_invalid",
    expectedStatus: 400,
    isStale: false,
  },
  {
    pgCode: "22023",
    rawMessage: "staged_gift_relink_reason_invalid",
    expectedStatus: 400,
    isStale: false,
  },
  {
    pgCode: "22023",
    rawMessage: "staged_gift_approve_input_invalid",
    expectedStatus: 400,
    isStale: false,
  },
  {
    pgCode: "22023",
    rawMessage: "staged_gift_relink_input_invalid",
    expectedStatus: 400,
    isStale: false,
  },
  {
    pgCode: "42501",
    rawMessage:
      "tenant_guard: the caller no longer holds the authority this command requires",
    expectedStatus: 403,
    isStale: false,
  },
  {
    pgCode: "42501",
    rawMessage: "tenant_guard: tenant mismatch",
    expectedStatus: 403,
    isStale: false,
  },
];

describe("WP8b PR 2b R2 & R5: page-held staged gift revision and plain-sentence refusal map", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthContext.mockResolvedValue({
      userId: USER_ID,
      profileId: PROFILE_ID,
      tenantId: TENANT_ID,
      role: "admin",
      roleClass: "staff",
      capabilities: [
        "admin.gifts.manage",
        "contributions.view_detail",
        "contributions.apply_corrections",
        "contributions.approve_corrections",
        "contributions.request_corrections",
      ],
    });
    mocks.requestScopeOf.mockReturnValue({
      tenantId: TENANT_ID,
      assignmentId: "assign-1",
    });
    mocks.requestCarriesSupabaseSession.mockReturnValue(true);
  });

  it("exposes stagedGift.updatedAt on loaded detail and changes detail.revision when staged_gifts.updated_at moves", async () => {
    const detailAtT0 = await loadContributionDetailFromSupabase({
      supabaseAdmin: makeAdminStub({ stagedUpdatedAt: PAGE_UPDATED_AT }),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });
    const detailAtT1 = await loadContributionDetailFromSupabase({
      supabaseAdmin: makeAdminStub({ stagedUpdatedAt: FRESH_DB_UPDATED_AT }),
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });

    expect(
      (detailAtT0.stagedGift as { updatedAt?: string | null })?.updatedAt,
    ).toBe(PAGE_UPDATED_AT);
    expect(
      (detailAtT1.stagedGift as { updatedAt?: string | null })?.updatedAt,
    ).toBe(FRESH_DB_UPDATED_AT);
    expect(detailAtT0.revision).not.toBe(detailAtT1.revision);
  });

  it("passes caller-supplied expectedStagedGiftUpdatedAt directly to relink and approve RPCs instead of re-reading fresh updated_at", async () => {
    const admin = makeAdminStub({ stagedUpdatedAt: FRESH_DB_UPDATED_AT });
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: { staged_gift_id: STAGED_GIFT_ID, donor_id: NEW_DONOR_ID },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { posted_gift_id: "posted-1", duplicate: false },
        error: null,
      });
    const deps = createContributionActionDependencies(admin, {
      sessionClient: { rpc } as unknown as RequestSessionClient,
    });

    await deps.relinkDonor!({
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      donorId: NEW_DONOR_ID,
      stagedGiftId: STAGED_GIFT_ID,
      expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
      idempotencyKey: "relink-r2-1",
      reason: "Merged duplicate donor",
    } as Parameters<NonNullable<typeof deps.relinkDonor>>[0]);

    expect(rpc).toHaveBeenNthCalledWith(1, "relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: PAGE_UPDATED_AT,
      p_reason: "Merged duplicate donor",
    });

    await deps.approveStagedGift!({
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actorProfileId: PROFILE_ID,
      expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
      note: "Verified donor and lines",
      idempotencyKey: IDEMPOTENCY_KEY,
    } as Parameters<NonNullable<typeof deps.approveStagedGift>>[0]);

    expect(rpc).toHaveBeenNthCalledWith(2, "approve_and_post_staged_gift", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_expected_updated_at: PAGE_UPDATED_AT,
      p_idempotency_key: IDEMPOTENCY_KEY,
      p_reason: "Verified donor and lines",
    });

    await expect(
      deps.relinkDonor!({
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        donorId: NEW_DONOR_ID,
        idempotencyKey: "relink-missing-rev",
        reason: "Missing page revision",
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      deps.approveStagedGift!({
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        stagedGiftId: STAGED_GIFT_ID,
        actorProfileId: PROFILE_ID,
        note: "Missing page revision",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("refuses executeDonorRelink when expectedRevision does not match the current canonical contribution revision", async () => {
    const relinkSpy = vi.fn().mockResolvedValue({
      before: { donorId: OLD_DONOR_ID },
      after: { donorId: NEW_DONOR_ID },
    });
    await expect(
      executeContributionAction({
        tenantId: TENANT_ID,
        actorProfileId: PROFILE_ID,
        actorPermissions: ["finance:manage_contributions"],
        actorCapabilities: [
          "contributions.apply_corrections",
          "contributions.view_detail",
        ],
        approvalPolicy: {
          ownershipMode: "no_approval_required",
          suppressedGates: [],
          strongerApprovalCategories: [],
          reminderHours: 24,
          escalationHours: 72,
        },
        sourceSurface: "contribution_hub",
        contributionId: DONATION_ID,
        command: parseContributionCommand("donor_relink", {
          donorId: NEW_DONOR_ID,
        }),
        reason: "Merged duplicate donor",
        confirmationToken: "confirm-relink",
        expectedRevision: "stale-revision-from-page",
        dependencies: {
          loadContributionDetail: vi.fn().mockResolvedValue({
            id: DONATION_ID,
            revision: "newer-revision-in-db",
          }),
          relinkDonor: relinkSpy,
          createCorrectionRecord: vi.fn().mockResolvedValue("corr-1"),
          appendAuditEvent: vi.fn().mockResolvedValue("audit-1"),
          sendCorrectionNotification: vi
            .fn()
            .mockResolvedValue({ decision: "suppressed", taskIds: [] }),
        },
      }),
    ).rejects.toMatchObject({ status: 409 });

    expect(relinkSpy).not.toHaveBeenCalled();
  });

  it("forwards caller expectedRevision and expectedStagedGiftUpdatedAt through POST_CORRECTION_REQUEST_DECISION to relink_staged_gift_donor", async () => {
    const pendingRequest = {
      id: REQUEST_ID,
      tenant_id: TENANT_ID,
      donation_id: DONATION_ID,
      action_type: "donor_relink",
      status: "pending",
      payload: { donorId: NEW_DONOR_ID },
      reason: "Merged duplicate donor",
      requested_by_profile_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      decided_by_profile_id: null,
      decided_at: null,
      decision_reason: null,
      source_surface: "contribution_hub",
      expected_revision: null,
      idempotency_key: "req-idem-r2",
      applied_adjustment_id: null,
      follow_up_task_id: null,
      receipt_delivery_proposal: null,
      created_at: "2026-12-01T07:02:00.000Z",
      updated_at: "2026-12-01T07:02:00.000Z",
    };
    const admin = makeAdminStub({
      stagedUpdatedAt: FRESH_DB_UPDATED_AT,
      pendingRequest,
    });
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "40001", message: "staged_gift_stale_revision" },
    });
    mocks.getAdminClient.mockReturnValue({ client: admin, error: null });
    mocks.createRequestSessionClient.mockResolvedValue({ rpc });

    const response = await POST_CORRECTION_REQUEST_DECISION(
      new NextRequest(
        `http://localhost/api/admin/contribution-operations/correction-requests/${REQUEST_ID}/decision`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer caller-jwt",
          },
          body: JSON.stringify({
            decision: "approve",
            reason: "Approved donor merge",
            expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
          }),
        },
      ),
      { params: Promise.resolve({ requestId: REQUEST_ID }) },
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toMatch(/another person changed this gift/i);
    expect(body.error).not.toContain("staged_gift_stale_revision");
    expect(rpc).toHaveBeenCalledWith("relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: PAGE_UPDATED_AT,
      p_reason: "Merged duplicate donor",
    });
  });

  it("forwards expectedStagedGiftUpdatedAt on POST approve_staged_gift and maps every 2a refusal code to a plain sentence (R5)", async () => {
    for (const refusal of ALL_REFUSAL_CASES) {
      const admin = makeAdminStub({ stagedUpdatedAt: PAGE_UPDATED_AT });
      const rpc = vi.fn().mockResolvedValue({
        data: null,
        error: { code: refusal.pgCode, message: refusal.rawMessage },
      });
      mocks.getAdminClient.mockReturnValue({ client: admin, error: null });
      mocks.createRequestSessionClient.mockResolvedValue({ rpc });

      const response = await POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer caller-jwt",
            },
            body: JSON.stringify({
              contributionId: DONATION_ID,
              stagedGiftId: STAGED_GIFT_ID,
              actionType: "approve_staged_gift",
              sourceSurface: "contribution_hub",
              expectedStagedGiftUpdatedAt: PAGE_UPDATED_AT,
              idempotencyKey: IDEMPOTENCY_KEY,
              reason: "Checked allocations",
              payload: {},
            }),
          },
        ),
      );

      expect(response.status, refusal.rawMessage).toBe(refusal.expectedStatus);
      const body = (await response.json()) as { error?: string };
      expect(body.error, refusal.rawMessage).toBeTruthy();
      expect(body.error, refusal.rawMessage).toMatch(/^[A-Z].+\.$/);
      expect(body.error, refusal.rawMessage).not.toContain(refusal.rawMessage);
      expect(body.error, refusal.rawMessage).not.toMatch(
        /\b(staged_gift_|donor_not_found|legal_entity_not_found|tenant_guard:)/,
      );
    }
  });
});
