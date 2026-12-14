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

import { buildContributionActionAvailability } from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import {
  contributionActionName,
  OPERATION_DEFINITIONS,
} from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { createContributionActionDependencies } from "../../../../../packages/api/src/admin/contribution-operations/dependencies";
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
const STAGED_UPDATED_AT = "2026-12-01T07:15:30.123456+00:00";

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
  stagedStatus?: string;
  approvalMode?: "no_approval_required" | "separation_of_duties";
  pendingRequest?: Record<string, unknown> | null;
}) {
  const auditInserts: Record<string, unknown>[] = [];
  const correctionInserts: Record<string, unknown>[] = [];
  const requestInserts: Record<string, unknown>[] = [];

  const stagedRow = {
    id: STAGED_GIFT_ID,
    donation_id: DONATION_ID,
    donor_id: OLD_DONOR_ID,
    status: options.stagedStatus ?? "needs_review",
    review_reason: "manual review",
    receipt_status: "pending",
    crm_post_status: null,
    twenty_record_id: null,
    updated_at: STAGED_UPDATED_AT,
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
    stripe_payment_intent_id: "pi_test_1",
    stripe_charge_id: "ch_test_1",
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

  const client = {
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

      if (table === "contribution_operation_audit_events") {
        const chain = makeTableChain({
          data: [],
          error: null,
        });

        chain.insert = vi.fn((payload: Record<string, unknown>) => {
          auditInserts.push(payload);

          return makeTableChain({
            data: { id: "audit-1" },
            error: null,
          });
        });

        return chain;
      }

      if (table === "contribution_corrections") {
        const chain = makeTableChain({
          data: [],
          error: null,
        });

        chain.insert = vi.fn((payload: Record<string, unknown>) => {
          correctionInserts.push(payload);

          return makeTableChain({
            data: { id: "corr-1" },
            error: null,
          });
        });

        return chain;
      }

      if (table === "contribution_correction_requests") {
        if (options.pendingRequest) {
          return makeTableChain({
            data: options.pendingRequest,
            error: null,
          });
        }

        const chain = makeTableChain({ data: [], error: null });

        chain.insert = vi.fn((payload: Record<string, unknown>) => {
          requestInserts.push(payload);

          return makeTableChain({
            data: { id: "request-1" },
            error: null,
          });
        });

        return chain;
      }

      if (table === "contribution_notification_policies") {
        return makeTableChain({
          data: {
            donor_relink_mode: "suppressed",
          },
          error: null,
        });
      }

      if (table === "tenant_stripe_keys") {
        return makeTableChain({ data: null, error: null });
      }

      return makeTableChain({ data: [], error: null });
    }),
    rpc: vi.fn(async (fn: string) =>
      fn === "mail_read_tenant_sender"
        ? { data: null, error: null }
        : { data: null, error: { code: "42883", message: fn } },
    ),
  } as unknown as AdminSupabaseClient;

  return { client, auditInserts, correctionInserts, requestInserts };
}

describe("WP8b PR 2b contribution operations posting and relink commands", () => {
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

  it("advertises approve_staged_gift as available for received and needs_review gifts even with external CRM posting retired", () => {
    for (const status of ["received", "needs_review"]) {
      const entries = buildContributionActionAvailability({
        stagedGift: {
          id: STAGED_GIFT_ID,
          status,
          receiptStatus: "pending",
        },
        paymentStatus: "completed",
      });

      const approve = entries.find(
        (entry) => entry.actionType === "approve_staged_gift",
      );

      expect(approve).toMatchObject({
        available: true,
        blockedReason: null,
        nextStep: null,
      });
    }

    expect(OPERATION_DEFINITIONS.approve_staged_gift.title).toBe(
      "Approve and post gift",
    );
    expect(contributionActionName("approve_staged_gift")).toBe(
      "Gift approval and posting",
    );
  });

  it("wires approveStagedGift and relinkDonor only when a caller sessionClient is supplied and maps RPC SQLSTATEs", async () => {
    const { client: admin } = makeAdminStub({});
    const withoutSession = createContributionActionDependencies(admin);
    expect(withoutSession.approveStagedGift).toBeUndefined();
    expect(withoutSession.relinkDonor).toBeUndefined();

    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: { posted_gift_id: "posted-1", duplicate: false },
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: { code: "23514", message: "staged_gift_held" },
      })
      .mockResolvedValueOnce({
        data: { staged_gift_id: STAGED_GIFT_ID, donor_id: NEW_DONOR_ID },
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: { code: "42501", message: "forbidden" },
      });

    const sessionClient = { rpc } as unknown as RequestSessionClient;

    const withSession = createContributionActionDependencies(admin, {
      sessionClient,
    });

    expect(withSession.approveStagedGift).toBeDefined();
    expect(withSession.relinkDonor).toBeDefined();

    await withSession.approveStagedGift!({
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actorProfileId: PROFILE_ID,
      note: "Verified split lines",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      idempotencyKey: IDEMPOTENCY_KEY,
    });
    expect(rpc).toHaveBeenNthCalledWith(1, "approve_and_post_staged_gift", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_idempotency_key: IDEMPOTENCY_KEY,
      p_reason: "Verified split lines",
    });

    await expect(
      withSession.approveStagedGift!({
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        stagedGiftId: STAGED_GIFT_ID,
        actorProfileId: PROFILE_ID,
        note: "Held gift attempt",
        expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
        idempotencyKey: IDEMPOTENCY_KEY,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message:
        "This gift has an open hold that blocks posting. Resolve the hold before approving and posting.",
    });

    const relinkResult = await withSession.relinkDonor!({
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
      donorId: NEW_DONOR_ID,
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      idempotencyKey: "relink-key",
      reason: "Merged duplicate donor record",
    });

    expect(rpc).toHaveBeenNthCalledWith(3, "relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_reason: "Merged duplicate donor record",
    });
    expect(relinkResult).toEqual({
      before: { donorId: OLD_DONOR_ID },
      after: { donorId: NEW_DONOR_ID },
    });

    await expect(
      withSession.relinkDonor!({
        tenantId: TENANT_ID,
        contributionId: DONATION_ID,
        donorId: NEW_DONOR_ID,
        expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
        idempotencyKey: "relink-key-2",
        reason: "Unauthorized relink attempt",
      }),
    ).rejects.toMatchObject({
      status: 403,
      message:
        "You no longer have permission to run this action for this organization. Refresh the page or ask an administrator to check your access.",
    });
  });

  it("refuses approve_staged_gift and donor_relink with 401 SESSION_REQUIRED when the request carries no Supabase session", async () => {
    const { client: admin } = makeAdminStub({
      approvalMode: "no_approval_required",
    });

    mocks.getAdminClient.mockReturnValue({ client: admin, error: null });
    mocks.requestCarriesSupabaseSession.mockReturnValue(false);

    for (const body of [
      {
        contributionId: DONATION_ID,
        stagedGiftId: STAGED_GIFT_ID,
        actionType: "approve_staged_gift",
        reason: "Reviewed by finance",
        payload: {},
      },
      {
        contributionId: DONATION_ID,
        actionType: "donor_relink",
        reason: "Merged duplicate donor",
        confirmationToken: "confirm-1",
        payload: { donorId: NEW_DONOR_ID },
      },
    ]) {
      const response = await POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
        ),
      );

      expect(response.status).toBe(401);
      const json = (await response.json()) as { code?: string };
      expect(json.code).toBe("SESSION_REQUIRED");
      expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
    }
  });

  it("executes POST approve_staged_gift via caller session RPC and records posted audit status", async () => {
    const { client: admin, auditInserts } = makeAdminStub({});

    const rpc = vi.fn().mockResolvedValue({
      data: { posted_gift_id: "posted-1", duplicate: false },
      error: null,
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
            expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
            idempotencyKey: IDEMPOTENCY_KEY,
            reason: "Checked allocations",
            payload: {},
          }),
        },
      ),
    );

    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(mocks.createRequestSessionClient).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("approve_and_post_staged_gift", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_idempotency_key: IDEMPOTENCY_KEY,
      p_reason: "Checked allocations",
    });
    expect(auditInserts[0]?.downstream_effects).toEqual({
      stagedGiftStatus: "posted",
    });
  });

  it("executes POST donor_relink via caller session RPC when direct apply is permitted", async () => {
    const { client: admin } = makeAdminStub({
      approvalMode: "no_approval_required",
    });

    const rpc = vi.fn().mockResolvedValue({
      data: { staged_gift_id: STAGED_GIFT_ID, donor_id: NEW_DONOR_ID },
      error: null,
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
            actionType: "donor_relink",
            sourceSurface: "contribution_hub",
            expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
            reason: "Merged duplicate donor",
            confirmationToken: "confirm-relink",
            payload: { donorId: NEW_DONOR_ID },
          }),
        },
      ),
    );

    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(mocks.createRequestSessionClient).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_reason: "Merged duplicate donor",
    });
  });

  it("executes POST donor_relink directly via caller session RPC under default separation_of_duties policy without filing a correction request", async () => {
    const {
      client: admin,
      correctionInserts,
      requestInserts,
    } = makeAdminStub({
      approvalMode: "separation_of_duties",
    });

    const rpc = vi.fn().mockResolvedValue({
      data: { staged_gift_id: STAGED_GIFT_ID, donor_id: NEW_DONOR_ID },
      error: null,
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
            actionType: "donor_relink",
            sourceSurface: "contribution_hub",
            expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
            reason: "Merged duplicate donor",
            confirmationToken: "confirm-relink-sod",
            payload: { donorId: NEW_DONOR_ID },
          }),
        },
      ),
    );

    const body = (await response.json()) as {
      result?: { approvalStatus?: string; correctionRequestId?: string };
    };

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(mocks.createRequestSessionClient).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_reason: "Merged duplicate donor",
    });
    expect(requestInserts).toHaveLength(0);
    expect(correctionInserts).toHaveLength(1);
    expect(body.result?.correctionRequestId).toBeUndefined();
    expect(body.result?.approvalStatus).not.toBe("pending_approval");
  });

  it.each([
    "donor_relink",
    "retry_staged_gift",
    "crm_repost",
    "metadata_update",
  ])(
    "refuses approving a stored %s request with 501 before opening a caller session or loading policy",
    async (actionType) => {
      const pendingRequest = {
        id: REQUEST_ID,
        tenant_id: TENANT_ID,
        donation_id: DONATION_ID,
        action_type: actionType,
        status: "pending",
        payload: { donorId: NEW_DONOR_ID },
        reason: "Merged duplicate donor",
        requested_by_profile_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        decided_by_profile_id: null,
        decided_at: null,
        decision_reason: null,
        source_surface: "contribution_hub",
        expected_revision: null,
        idempotency_key: "req-idem-1",
        applied_adjustment_id: null,
        follow_up_task_id: null,
        receipt_delivery_proposal: null,
        created_at: "2026-12-01T07:05:00.000Z",
        updated_at: "2026-12-01T07:05:00.000Z",
      };

      const { client: admin } = makeAdminStub({ pendingRequest });
      mocks.getAdminClient.mockReturnValue({ client: admin, error: null });
      mocks.requestCarriesSupabaseSession.mockReturnValue(true);

      const refusedRes = await POST_CORRECTION_REQUEST_DECISION(
        new NextRequest(
          `http://localhost/api/admin/contribution-operations/correction-requests/${REQUEST_ID}/decision`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              decision: "approve",
              reason: "Approved donor merge",
            }),
          },
        ),
        { params: Promise.resolve({ requestId: REQUEST_ID }) },
      );

      expect(refusedRes.status).toBe(501);
      expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
      expect(admin.from).not.toHaveBeenCalledWith(
        "contribution_approval_policies",
      );
    },
  );
});
