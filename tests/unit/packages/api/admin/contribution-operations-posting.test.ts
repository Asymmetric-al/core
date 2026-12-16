import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildContributionActionAvailability } from "../../../../../packages/api/src/admin/contribution-operations/action-availability";
import {
  contributionActionName,
  OPERATION_DEFINITIONS,
} from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { createContributionActionDependencies } from "../../../../../packages/api/src/admin/contribution-operations/dependencies";
import { POST } from "../../../../../packages/api/src/admin/contribution-operations/route";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { z } from "zod";

const errorAnswer = z.looseObject({ error: z.string().optional() });

const codeAnswer = z.looseObject({ code: z.string().optional() });

const approveAnswer = z.looseObject({
  result: z
    .looseObject({
      auditEventId: z.string().optional(),
      idempotentReplay: z.boolean().optional(),
    })
    .optional(),
});

const relinkAnswer = z.looseObject({
  result: z.looseObject({ correctionId: z.string().nullish() }).optional(),
});

const reviewedRelinkAnswer = z.looseObject({
  result: z
    .looseObject({
      approvalStatus: z.string().optional(),
      correctionId: z.string().nullish(),
      correctionRequestId: z.string().nullish(),
    })
    .optional(),
});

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

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const STAGED_GIFT_ID = "33333333-3333-4333-8333-333333333333";
const OLD_DONOR_ID = "44444444-4444-4444-8444-444444444444";
const NEW_DONOR_ID = "55555555-5555-4555-8555-555555555555";
const PROFILE_ID = "66666666-6666-4666-8666-666666666666";
const USER_ID = "77777777-7777-4777-8777-777777777777";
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

function useSession(
  tables: AdminSupabaseClient,
  rpc: ReturnType<typeof vi.fn>,
) {
  mocks.createRequestSessionClient.mockResolvedValue({
    from: tables.from,
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) =>
      fn === "approve_and_post_staged_gift" || fn === "relink_staged_gift_donor"
        ? rpc(fn, args)
        : { data: [], error: null },
    ),
  });
}

function postAction(body: Record<string, unknown>) {
  return POST(
    new NextRequest(
      "http://localhost/api/admin/contribution-operations/actions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer caller-jwt",
        },
        body: JSON.stringify(body),
      },
    ),
  );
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

  it("leaves approval and relink out of the shared action dependencies and maps their SQLSTATEs on the caller's session (D-18, AL-2681: the single gift route calls approve_and_post_staged_gift and the six-argument relink_staged_gift_donor itself, so the dependency factory no longer takes a session)", async () => {
    const { client: admin } = makeAdminStub({
      approvalMode: "no_approval_required",
    });

    const shared = createContributionActionDependencies(admin);
    expect("approveStagedGift" in shared).toBe(false);
    expect("relinkDonor" in shared).toBe(false);

    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: { code: "23514", message: "staged_gift_held" },
      })
      .mockResolvedValueOnce({
        data: null,
        error: { code: "42501", message: "forbidden" },
      });

    useSession(admin, rpc);

    const held = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "approve_staged_gift",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      idempotencyKey: IDEMPOTENCY_KEY,
      reason: "Held gift attempt",
      payload: {},
    });

    expect(held.status).toBe(409);
    expect(errorAnswer.parse(await held.json()).error).toBe(
      "This gift has an open hold that blocks posting. Resolve the hold before approving and posting.",
    );

    const forbidden = await postAction({
      contributionId: DONATION_ID,
      actionType: "donor_relink",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      reason: "Unauthorized relink attempt",
      confirmationToken: "confirm-forbidden",
      payload: { donorId: NEW_DONOR_ID },
    });

    expect(forbidden.status).toBe(403);
    expect(errorAnswer.parse(await forbidden.json()).error).toBe(
      "You no longer have permission to run this action for this organization. Refresh the page or ask an administrator to check your access.",
    );
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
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
      const json = codeAnswer.parse(await response.json());
      expect(json.code).toBe("SESSION_REQUIRED");
      expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
    }
  });

  it("executes POST approve_staged_gift via caller session RPC and answers with the posted gift as its audit reference (D-18, AL-2681: approve_and_post_staged_gift writes the staged_gift_posted audit row itself, so the route writes no service-role operation audit row)", async () => {
    const { client: admin, auditInserts } = makeAdminStub({});

    const rpc = vi.fn().mockResolvedValue({
      data: { posted_gift_id: "posted-1", duplicate: false },
      error: null,
    });

    useSession(admin, rpc);

    const response = await postAction({
      contributionId: DONATION_ID,
      stagedGiftId: STAGED_GIFT_ID,
      actionType: "approve_staged_gift",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      idempotencyKey: IDEMPOTENCY_KEY,
      reason: "Checked allocations",
      payload: {},
    });

    const body = approveAnswer.parse(await response.json());

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(mocks.createRequestSessionClient).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("approve_and_post_staged_gift", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_idempotency_key: IDEMPOTENCY_KEY,
      p_reason: "Checked allocations",
    });
    expect(body.result?.auditEventId).toBe("posted-1");
    expect(body.result?.idempotentReplay).toBe(false);
    expect(auditInserts).toHaveLength(0);
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("executes POST donor_relink via caller session RPC when direct apply is permitted (D-18, AL-2681: the route calls the six-argument relink_staged_gift_donor with the screen's source surface and answers with the correction the command wrote)", async () => {
    const { client: admin } = makeAdminStub({
      approvalMode: "no_approval_required",
    });

    const rpc = vi.fn().mockResolvedValue({
      data: { correction_id: "corr-1", updated_at: STAGED_UPDATED_AT },
      error: null,
    });

    useSession(admin, rpc);

    const response = await postAction({
      contributionId: DONATION_ID,
      actionType: "donor_relink",
      sourceSurface: "contribution_hub",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      reason: "Merged duplicate donor",
      confirmationToken: "confirm-relink",
      payload: { donorId: NEW_DONOR_ID },
    });

    const body = relinkAnswer.parse(await response.json());

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(mocks.createRequestSessionClient).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_reason: "Merged duplicate donor",
      p_source_surface: "contribution_hub",
    });
    expect(body.result?.correctionId).toBe("corr-1");
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("executes POST donor_relink directly via caller session RPC under default separation_of_duties policy without filing a correction request (D-18, AL-2681: relink_staged_gift_donor inserts the contribution_corrections row itself, so the route inserts none and returns the command's correction id)", async () => {
    const {
      client: admin,
      correctionInserts,
      requestInserts,
    } = makeAdminStub({
      approvalMode: "separation_of_duties",
    });

    const rpc = vi.fn().mockResolvedValue({
      data: { correction_id: "corr-1", updated_at: STAGED_UPDATED_AT },
      error: null,
    });

    useSession(admin, rpc);

    const response = await postAction({
      contributionId: DONATION_ID,
      actionType: "donor_relink",
      sourceSurface: "donor_crm_record",
      expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
      reason: "Merged duplicate donor",
      confirmationToken: "confirm-relink-sod",
      payload: { donorId: NEW_DONOR_ID },
    });

    const body = reviewedRelinkAnswer.parse(await response.json());

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(mocks.createRequestSessionClient).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("relink_staged_gift_donor", {
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
      p_donor_id: NEW_DONOR_ID,
      p_expected_updated_at: STAGED_UPDATED_AT,
      p_reason: "Merged duplicate donor",
      p_source_surface: "donor_crm_record",
    });
    expect(requestInserts).toHaveLength(0);
    expect(correctionInserts).toHaveLength(0);
    expect(body.result?.correctionId).toBe("corr-1");
    expect(body.result?.correctionRequestId).toBeUndefined();
    expect(body.result?.approvalStatus).not.toBe("pending_approval");
  });
});
