import { withRequestStore } from "../../../../../packages/api/tests/unit/next-request-store";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { inngest } from "../../../../../packages/api/src/workflows/inngest/client";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { isStaleContributionErrorMessage } from "../../../../../packages/api/src/admin/contribution-operations/catalog";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import {
  POST,
  actionRequestSchema,
} from "../../../../../packages/api/src/admin/contribution-operations/route";
import type { ContributionDetailInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  requireAuth: vi.fn(),
  requireCapability: vi.fn(),
  requestScopeOf: vi.fn(),
  getAdminClient: vi.fn<
    typeof import("@asym/database/supabase/admin").getAdminClient
  >(() => {
    throw new Error("approve and relink take no service-role client");
  }),
  createRequestSessionClient: vi.fn(),
  requestCarriesSupabaseSession: vi.fn(),
  revalidateTag: vi.fn(),
  loadContributionDetail: vi.fn(),
  loadApprovalPolicy: vi.fn(),

  requireFreshProof: vi.fn(),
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

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  () => ({
    createRequestSessionClient: mocks.createRequestSessionClient,
    requestCarriesSupabaseSession: mocks.requestCarriesSupabaseSession,
  }),
);

vi.mock("../../../../../packages/api/src/identity/require-fresh-proof", () => ({
  requireFreshProof: mocks.requireFreshProof,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The session action tests assert exact tag invalidations and their absence on refusals. Vitest has no Next.js cache store for revalidateTag.
vi.mock("next/cache", () => ({ revalidateTag: mocks.revalidateTag }));

vi.mock(
  "../../../../../packages/api/src/admin/contribution-operations/operations",
  async (original) => ({
    ...(await original<
      typeof import("../../../../../packages/api/src/admin/contribution-operations/operations")
    >()),
    loadContributionDetailFromSupabase: mocks.loadContributionDetail,
    loadCorrectionApprovalPolicy: mocks.loadApprovalPolicy,
  }),
);

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const DONATION_ID = "22222222-2222-4222-8222-222222222222";
const STAGED_GIFT_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_GIFT_ID = "44444444-4444-4444-8444-444444444444";
const NEW_DONOR_ID = "55555555-5555-4555-8555-555555555555";
const PARENT_DELIVERY_ID = "66666666-6666-4666-8666-666666666666";
const REQUEST_KEY = "77777777-7777-4777-8777-777777777777";
const DISPATCH_ID = "88888888-8888-4888-8888-888888888888";
const ASSIGNMENT_ID = "99999999-9999-4999-8999-999999999999";
const STAGED_UPDATED_AT = "2026-12-01T07:15:30.123456+00:00";

const RETURNED_GIFT_MESSAGE =
  "This gift's money has all gone back, so it cannot be posted. It is closed and stays out of the totals.";

const RETURNED_GIFT_UNCLOSED_MESSAGE =
  "This gift's money has all gone back, so it cannot be posted. It could not be closed just now. Try again.";

const CLOSED_OR_REFUNDED_GIFT_MESSAGE =
  "This gift cannot be posted: it has failed, been voided or refunded, or a refund on it is still open. Reload the latest detail to review its status.";

const errorAnswer = z.looseObject({ error: z.string() });

const replayAnswer = z.looseObject({
  result: z.looseObject({ idempotentReplay: z.boolean() }),
});

const correctionAnswer = z.looseObject({
  result: z.looseObject({ correctionId: z.string() }),
});

async function postWithinDeadline(
  request: NextRequest,
  deadlineMs = 250,
): Promise<Response | "stalled"> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      POST(request),
      new Promise<"stalled">((resolve) => {
        timer = setTimeout(() => resolve("stalled"), deadlineMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function framelessBodyRequest(headers: Record<string, string>): NextRequest {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("x"));
    },
  });

  return new NextRequest(
    "http://localhost/api/admin/contribution-operations/actions",
    {
      method: "POST",
      headers,
      body: stream,
      duplex: "half",
    },
  );
}

const STAFF_CAPABILITIES = [
  "admin.gifts.manage",
  "contributions.view_detail",
  "contributions.apply_corrections",
  "contributions.manage_receipts",
];

const defaultDonor = { id: "donor-1", email: "donor@example.test" };

function giftDetail(
  stagedStatus = "posted",
  donor: { id: string; email: string | null } | null = defaultDonor,
) {
  const source: ContributionDetailInput = {
    isLineBasedGift: true,
    donation: {
      id: DONATION_ID,
      tenantId: TENANT_ID,
      donorId: donor?.id ?? null,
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
    donor: donor
      ? {
          id: donor.id,
          profileId: null,
          name: "Giver",
          email: donor.email,
          phone: null,
          location: null,
          organization: null,
        }
      : null,
    stagedGift: {
      id: STAGED_GIFT_ID,
      status: stagedStatus,
      receiptStatus: "sent",
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
      updatedAt: STAGED_UPDATED_AT,
    },
  };

  return buildContributionDetail(source);
}

type RpcAnswer = {
  data: unknown;
  error: { code?: string; message: string; hint?: string } | null;
};

function sessionWith(
  answers: Record<string, RpcAnswer | (() => RpcAnswer) | undefined>,
  readRows?: Record<string, Json>,
) {
  const calls: [string, Record<string, Json | undefined>][] = [];

  const session = {
    rpc: vi.fn(async (fn: string, args: Record<string, Json | undefined>) => {
      calls.push([fn, args]);
      const answer = answers[fn];

      if (answer === undefined) {
        return { data: null, error: { message: `unexpected ${fn}` } };
      }

      return "data" in answer ? answer : answer();
    }),
    from: vi.fn((table: string) => {
      if (!readRows) {
        throw new Error(
          "the route reads tables only through the detail loader",
        );
      }

      const result = { data: readRows[table] ?? null, error: null };

      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        order: async () => result,
        maybeSingle: async () => result,
      };

      return chain;
    }),
  };

  mocks.createRequestSessionClient.mockResolvedValue(session);

  return { session, calls };
}

const afterTasks: (() => Promise<void>)[] = [];

function recordDispatch() {
  return vi.spyOn(inngest, "send").mockResolvedValue({ ids: ["event-1"] });
}

let dispatch: ReturnType<typeof recordDispatch>;

function post(body: Record<string, Json | undefined>) {
  const request = new NextRequest(
    "http://localhost/api/admin/contribution-operations/actions",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer caller-jwt",
      },
      body: JSON.stringify(body),
    },
  );

  return withRequestStore(request, () => {
    const work = workAsyncStorage.getStore();
    assert.isDefined(work);
    vi.spyOn(work.afterContext, "after").mockImplementation((task) => {
      if (task instanceof Promise) {
        throw new TypeError("Expected a deferred workflow callback");
      }

      afterTasks.push(async () => {
        await task();
      });
    });

    return POST(request);
  });
}

const approveBody = {
  contributionId: DONATION_ID,
  stagedGiftId: STAGED_GIFT_ID,
  actionType: "approve_staged_gift",
  sourceSurface: "contribution_hub",
  expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
  idempotencyKey: REQUEST_KEY,
  reason: "Checked allocations",
  payload: {},
};

const relinkBody = {
  contributionId: DONATION_ID,
  stagedGiftId: STAGED_GIFT_ID,
  actionType: "donor_relink",
  sourceSurface: "donor_crm_record",
  expectedStagedGiftUpdatedAt: STAGED_UPDATED_AT,
  reason: "Merged duplicate donor",
  confirmationToken: "confirm-relink",
  payload: { donorId: NEW_DONOR_ID },
};

const resendBody = {
  contributionId: DONATION_ID,
  stagedGiftId: STAGED_GIFT_ID,
  actionType: "resend_receipt",
  sourceSurface: "contribution_hub",
  idempotencyKey: REQUEST_KEY,
  payload: { resendOf: PARENT_DELIVERY_ID },
};

async function runAfterTasks() {
  const tasks = afterTasks.splice(0);

  for (const task of tasks) {
    await task();
  }

  return tasks.length;
}

beforeEach(() => {
  vi.clearAllMocks();
  afterTasks.length = 0;
  mocks.getAuthContext.mockResolvedValue({
    userId: "user-1",
    profileId: "profile-1",
    tenantId: TENANT_ID,
    role: "staff",
    roleClass: "staff",
    capabilities: STAFF_CAPABILITIES,
  });
  mocks.requestScopeOf.mockReturnValue({
    tenantId: TENANT_ID,
    assignmentId: ASSIGNMENT_ID,
  });
  mocks.requestCarriesSupabaseSession.mockReturnValue(true);
  mocks.loadContributionDetail.mockResolvedValue(giftDetail());
  mocks.loadApprovalPolicy.mockResolvedValue(null);
  mocks.requireFreshProof.mockResolvedValue(null);
  dispatch = recordDispatch();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("single contribution actions run on the caller's session", () => {
  it("approve calls approve_and_post_staged_gift on the session, reads the detail on the session and touches no service-role client", async () => {
    const { session, calls } = sessionWith({
      approve_and_post_staged_gift: {
        data: { posted_gift_id: "posted-1", duplicate: false },
        error: null,
      },
    });

    const response = await post(approveBody);
    const body: unknown = await response.json();

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(calls).toEqual([
      [
        "approve_and_post_staged_gift",
        {
          p_tenant_id: TENANT_ID,
          p_staged_gift_id: STAGED_GIFT_ID,
          p_expected_updated_at: STAGED_UPDATED_AT,
          p_idempotency_key: REQUEST_KEY,
          p_reason: "Checked allocations",
        },
      ],
    ]);
    expect(mocks.loadContributionDetail).toHaveBeenCalledWith({
      sessionClient: session,
      tenantId: TENANT_ID,
      contributionId: DONATION_ID,
    });
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
    expect(replayAnswer.parse(body).result.idempotentReplay).toBe(false);
    expect(mocks.revalidateTag.mock.calls).toEqual([
      ["admin:contributions", "max"],
      [`admin:contributions:tenant:${TENANT_ID}`, "max"],
      ["admin:contributions:list", "max"],
      ["admin:contributions:staged-gifts", "max"],
      ["admin:contributions:summary", "max"],
    ]);
  });

  it("approve answers a duplicate as an idempotent replay and does not revalidate the cache", async () => {
    sessionWith({
      approve_and_post_staged_gift: {
        data: { posted_gift_id: "posted-1", duplicate: true },
        error: null,
      },
    });

    const response = await post(approveBody);
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(replayAnswer.parse(body).result.idempotentReplay).toBe(true);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("a gift whose money has all gone back is closed by one close_returned_staged_gift call on the session and answered 409 stale with the plain sentence", async () => {
    const { calls } = sessionWith({
      approve_and_post_staged_gift: {
        data: null,
        error: {
          code: "23514",
          message: "Pre-posted reversals exhaust gift balance.",
        },
      },
      close_returned_staged_gift: {
        data: { status: "refunded", changed: true },
        error: null,
      },
    });

    const response = await post(approveBody);
    const body: unknown = await response.json();

    expect(response.status).toBe(409);
    expect(errorAnswer.parse(body).error).toBe(RETURNED_GIFT_MESSAGE);
    expect(calls.map(([fn]) => fn)).toEqual([
      "approve_and_post_staged_gift",
      "close_returned_staged_gift",
    ]);
    expect(calls[1]?.[1]).toEqual({
      p_tenant_id: TENANT_ID,
      p_staged_gift_id: STAGED_GIFT_ID,
    });
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
  });

  it("a failed close call refuses posting with 409 stale and the unclosed message instead of claiming closure, and its log line carries no gift detail (AL-2681: only report closure when close_returned_staged_gift confirms refunded or voided)", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    const { calls } = sessionWith({
      approve_and_post_staged_gift: {
        data: null,
        error: {
          code: "23514",
          message: "Pre-posted reversals exhaust gift balance.",
        },
      },
      close_returned_staged_gift: {
        data: null,
        error: { code: "40001", message: "could not serialize" },
      },
    });

    const response = await post(approveBody);
    const body: unknown = await response.json();

    expect(response.status).toBe(409);
    expect(
      errorAnswer.parse(body).error,
      "close_returned_staged_gift failed with 40001 so the gift is not closed",
    ).toBe(RETURNED_GIFT_UNCLOSED_MESSAGE);
    expect(isStaleContributionErrorMessage(errorAnswer.parse(body).error)).toBe(
      true,
    );
    expect(
      calls.filter(([fn]) => fn === "close_returned_staged_gift"),
    ).toHaveLength(1);
    expect(errors.mock.calls.length).toBeGreaterThan(0);

    for (const call of errors.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(STAGED_GIFT_ID);
      expect(JSON.stringify(call)).not.toContain(TENANT_ID);
    }

    errors.mockRestore();
  });

  it("the returned-money sentence under any code but 23514 makes no close call and answers 409 stale with the unclosed message (AL-2681: no close ran, so the answer must not claim closure)", async () => {
    const { calls } = sessionWith({
      approve_and_post_staged_gift: {
        data: null,
        error: {
          code: "P0001",
          message: "Pre-posted reversals exhaust gift balance.",
        },
      },
      close_returned_staged_gift: {
        data: { status: "refunded", changed: true },
        error: null,
      },
    });

    const response = await post(approveBody);
    const body: unknown = await response.json();

    expect(response.status).toBe(409);
    expect(
      errorAnswer.parse(body).error,
      "no close ran for a non-23514 refusal so the answer must not claim closure",
    ).toBe(RETURNED_GIFT_UNCLOSED_MESSAGE);
    expect(isStaleContributionErrorMessage(errorAnswer.parse(body).error)).toBe(
      true,
    );
    expect(calls.map(([fn]) => fn)).toEqual(["approve_and_post_staged_gift"]);
  });

  it("a closed, failed, or partially refunded gift (staged_gift_refunded_or_closed) is answered with the neutral stale refusal instead of the fully-returned message and makes no close call", async () => {
    const { calls } = sessionWith({
      approve_and_post_staged_gift: {
        data: null,
        error: { code: "23514", message: "staged_gift_refunded_or_closed" },
      },
    });

    const response = await post(approveBody);
    const body: unknown = await response.json();

    expect(response.status).toBe(409);
    expect(
      errorAnswer.parse(body).error,
      "staged_gift_refunded_or_closed also fires for failed gifts and open or partial refunds, so it must not claim all money went back",
    ).toBe(CLOSED_OR_REFUNDED_GIFT_MESSAGE);
    expect(isStaleContributionErrorMessage(errorAnswer.parse(body).error)).toBe(
      true,
    );
    expect(calls.map(([fn]) => fn)).toEqual(["approve_and_post_staged_gift"]);
  });

  it("relink calls the six-argument relink_staged_gift_donor with the surface the screen sent and answers the correction id", async () => {
    const { calls } = sessionWith({
      relink_staged_gift_donor: {
        data: {
          staged_gift_id: STAGED_GIFT_ID,
          donor_id: NEW_DONOR_ID,
          correction_id: "correction-1",
        },
        error: null,
      },
    });

    const response = await post(relinkBody);
    const body: unknown = await response.json();

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(calls).toEqual([
      [
        "relink_staged_gift_donor",
        {
          p_tenant_id: TENANT_ID,
          p_staged_gift_id: STAGED_GIFT_ID,
          p_donor_id: NEW_DONOR_ID,
          p_expected_updated_at: STAGED_UPDATED_AT,
          p_reason: "Merged duplicate donor",
          p_source_surface: "donor_crm_record",
        },
      ],
    ]);
    expect(correctionAnswer.parse(body).result.correctionId).toBe(
      "correction-1",
    );
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
    expect(mocks.revalidateTag.mock.calls).toEqual([
      ["admin:contributions", "max"],
      [`admin:contributions:tenant:${TENANT_ID}`, "max"],
      ["admin:contributions:list", "max"],
      ["admin:contributions:staged-gifts", "max"],
      ["admin:contributions:summary", "max"],
    ]);
  });

  it("relink without a staged gift id takes it from the session detail", async () => {
    const { calls } = sessionWith({
      relink_staged_gift_donor: {
        data: { correction_id: "correction-1" },
        error: null,
      },
    });

    const { stagedGiftId: _omitted, ...withoutGift } = relinkBody;
    const response = await post(withoutGift);

    expect(response.status).toBe(200);
    expect(calls[0]?.[1]).toMatchObject({ p_staged_gift_id: STAGED_GIFT_ID });
  });

  it("refuses a staged gift that is not this contribution's with 404 before any command", async () => {
    for (const body of [approveBody, relinkBody, resendBody]) {
      const { calls } = sessionWith({});
      const response = await post({ ...body, stagedGiftId: OTHER_GIFT_ID });

      expect(response.status, body.actionType).toBe(404);
      expect(calls).toEqual([]);
    }
  });

  it("resend queues with request_receipt_resend on the session, answers 202 queued and dispatches once after the response", async () => {
    const { calls } = sessionWith({
      request_receipt_resend: {
        data: { outcome: "queued", dispatch_request_id: DISPATCH_ID },
        error: null,
      },
    });

    const response = await post(resendBody);

    const body = z
      .looseObject({
        result: z.looseObject({
          providerOutcome: z.looseObject({}),
          auditEventId: z.string(),
          idempotentReplay: z.boolean(),
        }),
      })
      .parse(await response.json());

    expect(response.status, JSON.stringify(body)).toBe(202);
    expect(calls).toEqual([
      [
        "request_receipt_resend",
        {
          p_tenant_id: TENANT_ID,
          p_donation_id: DONATION_ID,
          p_staged_gift_id: STAGED_GIFT_ID,
          p_resend_of: PARENT_DELIVERY_ID,
          p_request_key: REQUEST_KEY,
          p_source_surface: "contribution_hub",
          p_evidence: null,
        },
      ],
    ]);
    expect(body.result.providerOutcome).toMatchObject({
      provider: "resend",
      status: "queued",
    });
    expect(body.result.auditEventId).toBe(DISPATCH_ID);
    expect(body.result.idempotentReplay).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    await expect(runAfterTasks()).resolves.toBe(1);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      name: "contributions/receipt-resend.requested",
      data: {
        tenantId: TENANT_ID,
        workflowName: "contributions/receipt-resend.requested",
        schemaVersion: 1,
        subject: { type: "staged_gift", id: STAGED_GIFT_ID },
        dispatchRequestId: DISPATCH_ID,
        context: {
          donationId: DONATION_ID,
          resendOf: PARENT_DELIVERY_ID,
          requestedBy: ASSIGNMENT_ID,
        },
      },
      id: `contributions/receipt-resend.requested:${DISPATCH_ID}`,
    });
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
    expect(mocks.revalidateTag.mock.calls).toEqual([
      ["admin:contributions", "max"],
      [`admin:contributions:tenant:${TENANT_ID}`, "max"],
      ["admin:contributions:list", "max"],
      ["admin:contributions:staged-gifts", "max"],
      ["admin:contributions:summary", "max"],
    ]);
  });

  it.each([false, true])(
    "submits the displayed receipt version and copy choice (%s), and replays without a second handoff",
    async (copy) => {
      const { calls } = sessionWith({
        request_receipt_resend: {
          data: {
            outcome: "replay",
            dispatch_request_id: DISPATCH_ID,
            current: { state: "not_due", facts_version: 3 },
          },
          error: null,
        },
      });

      const response = await post({
        ...resendBody,
        payload: {
          resendOf: PARENT_DELIVERY_ID,
          expectedFactsVersion: 2,
          copy,
        },
      });

      expect(response.status).toBe(202);
      expect(calls[0]?.[1]).toMatchObject({
        p_resend_of: PARENT_DELIVERY_ID,
        p_evidence: { expectedFactsVersion: 2, copy },
      });
      expect(replayAnswer.parse(await response.json()).result).toMatchObject({
        idempotentReplay: true,
        receiptRequest: { state: "not_due", factsVersion: 3 },
      });
      await expect(runAfterTasks()).resolves.toBe(0);
    },
  );

  it("a first send passes no parent delivery", async () => {
    const { calls } = sessionWith({
      request_receipt_resend: {
        data: { outcome: "queued", dispatch_request_id: DISPATCH_ID },
        error: null,
      },
    });

    const response = await post({ ...resendBody, payload: {} });

    expect(response.status).toBe(202);
    expect(calls[0]?.[1]).toMatchObject({ p_resend_of: null });
  });

  it("the same request key sent twice is one queued row: the second answer is a 202 replay that does not revalidate", async () => {
    const rows = new Map<string, string>();

    sessionWith({
      request_receipt_resend: () => {
        const outcome = rows.has(REQUEST_KEY) ? "replay" : "queued";
        rows.set(REQUEST_KEY, DISPATCH_ID);

        return {
          data: { outcome, dispatch_request_id: DISPATCH_ID },
          error: null,
        };
      },
    });

    const first = await post(resendBody);
    const second = await post(resendBody);

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(
      replayAnswer.parse(await second.json()).result.idempotentReplay,
    ).toBe(true);
    expect(rows.size).toBe(1);
    expect(mocks.revalidateTag.mock.calls).toEqual([
      ["admin:contributions", "max"],
      [`admin:contributions:tenant:${TENANT_ID}`, "max"],
      ["admin:contributions:list", "max"],
      ["admin:contributions:staged-gifts", "max"],
      ["admin:contributions:summary", "max"],
    ]);
  });

  it("answers 202 when the dispatch after the response throws, leaving the row pending for the recovery scan", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    sessionWith({
      request_receipt_resend: {
        data: { outcome: "queued", dispatch_request_id: DISPATCH_ID },
        error: null,
      },
    });
    dispatch.mockRejectedValue(new Error("inngest unreachable"));

    const response = await post(resendBody);

    expect(response.status).toBe(202);
    await expect(runAfterTasks()).resolves.toBe(1);
    errors.mockRestore();
  });

  it("a receipt that is being sent now is answered 409 and dispatches nothing", async () => {
    sessionWith({
      request_receipt_resend: {
        data: { outcome: "in_progress" },
        error: null,
      },
    });

    const response = await post(resendBody);
    const body = errorAnswer.parse(await response.json());

    expect(response.status).toBe(409);
    expect(body.error).toMatch(/being sent now/);
    await expect(runAfterTasks()).resolves.toBe(0);
  });

  it.each([{}, { expectedFactsVersion: 2, copy: true }])(
    "passes provider evidence and the reviewed choice %j together on the staff session",
    async (choice) => {
      const { calls } = sessionWith({
        request_receipt_resend: {
          data: { outcome: "queued", dispatch_request_id: DISPATCH_ID },
          error: null,
        },
      });

      const evidence = {
        kind: "provider_case",
        identifier: "case-key-1",
        reference: "CASE-101",
      };

      const response = await post({
        ...resendBody,
        payload: { ...resendBody.payload, ...choice },
        receiptEvidence: evidence,
      });

      expect(response.status).toBe(202);
      expect(calls[0]?.[1]).toMatchObject({
        p_tenant_id: TENANT_ID,
        p_resend_of: PARENT_DELIVERY_ID,
        p_request_key: REQUEST_KEY,
        p_evidence: { ...evidence, ...choice },
      });
    },
  );

  it("maps the command's resend refusals to the staff messages", async () => {
    for (const [error, status, text] of [
      [{ code: "23514", message: "unposted_line_based_receipt" }, 409, /post/i],
      [{ code: "23514", message: "receipt_delivery_bounced" }, 409, /bounced/],
      [
        { code: "P0002", message: "receipt_delivery_not_found" },
        404,
        /not found/i,
      ],
      [
        { code: "23514", message: "corrected_receipt_file_unavailable" },
        409,
        /corrected/i,
      ],
      [
        {
          code: "40001",
          message:
            "Reload and review the current receipt delivery before sending another copy.",
        },
        409,
        /Reload and review the current receipt delivery/,
      ],
      [
        { code: "23505", message: "receipt_resend_key_reused" },
        409,
        /request/i,
      ],
      [
        { code: "42501", message: "tenant_guard: denied" },
        403,
        /active assignment cannot authorize/,
      ],
      [
        { code: "42501", message: "denied", hint: "SESSION_EXPIRED" },
        401,
        /Sign in again/,
      ],
    ] as const) {
      sessionWith({ request_receipt_resend: { data: null, error } });

      const response = await post(resendBody);
      const body = errorAnswer.parse(await response.json());

      expect(response.status, error.message).toBe(status);
      expect(body.error, error.message).toMatch(text);
    }
  });
});

describe("a receipt with no one to send it to is refused before it is queued", () => {
  it("reports the command's missing mailbox refusal without a profile read or handoff", async () => {
    const { session, calls } = sessionWith(
      {
        request_receipt_resend: {
          data: null,
          error: { code: "23514", message: "receipt_email_unavailable" },
        },
      },
      {
        donors: { party_id: "party-1" },
        account_links: [],
      },
    );

    mocks.loadContributionDetail.mockResolvedValue(
      giftDetail("posted", { id: "donor-1", email: null }),
    );

    const response = await post(resendBody);
    const body = errorAnswer.parse(await response.json());

    expect(response.status).toBe(409);
    expect(body.error).toBe("Cannot send a receipt without donor email.");
    expect(session.from).not.toHaveBeenCalled();
    expect(calls.map(([fn]) => fn)).toEqual(["request_receipt_resend"]);
    await expect(runAfterTasks()).resolves.toBe(0);
  });

  it("a gift with no donor is answered 409 and nothing is queued", async () => {
    const { calls } = sessionWith({
      request_receipt_resend: {
        data: { outcome: "queued", dispatch_request_id: DISPATCH_ID },
        error: null,
      },
    });

    mocks.loadContributionDetail.mockResolvedValue(giftDetail("posted", null));

    const response = await post(resendBody);
    const body = errorAnswer.parse(await response.json());

    expect(response.status).toBe(409);
    expect(body.error).toBe("Cannot send a receipt without a donor.");
    expect(calls).toEqual([]);
  });

  it("a donor whose email is on their one linked login is still queued", async () => {
    const { calls } = sessionWith(
      {
        request_receipt_resend: {
          data: { outcome: "queued", dispatch_request_id: DISPATCH_ID },
          error: null,
        },
      },
      {
        donors: { party_id: "party-1" },
        account_links: [{ party_id: "party-1", user_id: "login-1" }],
      },
    );

    mocks.loadContributionDetail.mockResolvedValue(
      giftDetail("posted", { id: "donor-1", email: null }),
    );

    const response = await post(resendBody);

    expect(response.status).toBe(202);
    expect(calls.map(([fn]) => fn)).toEqual(["request_receipt_resend"]);
  });
});

describe("the route refuses before any command", () => {
  it("a missing, unknown or 'api' source surface is 400 for each live action, with no default", async () => {
    for (const body of [approveBody, relinkBody, resendBody]) {
      for (const sourceSurface of [
        undefined,
        "api",
        "bulk_action",
        "elsewhere",
      ]) {
        const { calls } = sessionWith({});
        const response = await post({ ...body, sourceSurface });

        expect(response.status, `${body.actionType} ${sourceSurface}`).toBe(
          400,
        );
        expect(calls).toEqual([]);
      }
    }
  });

  it("a resend without a request key, or with one out of the command's range, is 400", async () => {
    for (const idempotencyKey of [
      undefined,
      "",
      "short",
      "has spaces in it!!",
      "x".repeat(201),
    ]) {
      const { calls } = sessionWith({});
      const response = await post({ ...resendBody, idempotencyKey });

      expect(response.status, String(idempotencyKey)).toBe(400);
      expect(calls).toEqual([]);
    }
  });

  it("a screen that is out of date gets 409 stale for each action, as today", async () => {
    for (const body of [approveBody, relinkBody, resendBody]) {
      const { calls } = sessionWith({});
      const response = await post({ ...body, expectedRevision: "rev-old" });
      const answer: unknown = await response.json();

      expect(response.status, body.actionType).toBe(409);
      expect(errorAnswer.parse(answer).error).toMatch(
        /changed since you loaded it/,
      );
      expect(calls).toEqual([]);
    }
  });

  it("each action needs its own capability: finance:manage_contributions alone no longer runs it", async () => {
    for (const [body, capability] of [
      [approveBody, "contributions.apply_corrections"],
      [relinkBody, "contributions.apply_corrections"],
      [resendBody, "contributions.manage_receipts"],
    ] as const) {
      mocks.getAuthContext.mockResolvedValue({
        userId: "user-1",
        profileId: "profile-1",
        tenantId: TENANT_ID,
        role: "staff",
        roleClass: "staff",
        permissions: ["finance:manage_contributions"],
        capabilities: STAFF_CAPABILITIES.filter((cap) => cap !== capability),
      });

      const { calls } = sessionWith({});
      const response = await post(body);
      const answer: unknown = await response.json();

      expect(response.status, body.actionType).toBe(403);
      expect(errorAnswer.parse(answer).error).toContain(capability);
      expect(calls).toEqual([]);
    }
  });

  it("a retired refund asks for a fresh proof on the route's own session client before its 410", async () => {
    const { session, calls } = sessionWith({});

    const response = await post({
      contributionId: DONATION_ID,
      actionType: "refund",
      sourceSurface: "contribution_hub",
      reason: "retired",
      confirmationToken: "confirm",
      payload: { amount: 5000 },
    });

    expect(response.status).toBe(410);
    expect(calls).toEqual([]);
    expect(mocks.requireFreshProof).toHaveBeenCalledOnce();
    expect(mocks.requireFreshProof.mock.calls[0]?.[2]).toBe(session);
    expect(mocks.createRequestSessionClient).toHaveBeenCalledOnce();
  });

  it("a retired refund or correction is 410 and runs nothing", async () => {
    for (const actionType of [
      "refund",
      "amount_correction",
      "fund_correction",
    ]) {
      const { calls } = sessionWith({});

      const response = await post({
        contributionId: DONATION_ID,
        actionType,
        sourceSurface: "contribution_hub",
        reason: "retired",
        confirmationToken: "confirm",
        payload: { amount: 5000 },
      });

      expect(response.status, actionType).toBe(410);
      expect(calls).toEqual([]);
      expect(mocks.loadContributionDetail).not.toHaveBeenCalled();
    }
  });

  it("a retired current-receipt choice is 409 and runs nothing", async () => {
    const { calls } = sessionWith({});

    const response = await post({
      ...resendBody,
      payload: {
        resendOf: PARENT_DELIVERY_ID,
        currentReceipt: {
          adjustmentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          choice: "email",
        },
      },
    });

    expect(response.status).toBe(409);
    expect(calls).toEqual([]);
  });
});

describe("non-JSON bodies do not stall the route before dispatch", () => {
  it("answers 415 within the deadline for a text/plain body with a valid staff session", async () => {
    sessionWith({});

    const request = new NextRequest(
      "http://localhost/api/admin/contribution-operations/actions",
      {
        method: "POST",
        headers: {
          "content-type": "text/plain",
          authorization: "Bearer caller-jwt",
        },
        body: "x",
      },
    );

    const response = await postWithinDeadline(request);

    expect(
      response,
      "text/plain request stalled instead of answering 415",
    ).not.toBe("stalled");

    assert.instanceOf(response, Response);
    expect(response.status).toBe(415);
  });

  it("answers 415 within the deadline for a body with no media type and no Content-Length", async () => {
    sessionWith({});

    const request = framelessBodyRequest({
      authorization: "Bearer caller-jwt",
    });

    const response = await postWithinDeadline(request);

    expect(
      response,
      "frameless non-JSON request stalled instead of answering 415",
    ).not.toBe("stalled");

    assert.instanceOf(response, Response);
    expect(response.status).toBe(415);
  });

  it("answers 401 within the deadline for a frameless non-JSON body with no session", async () => {
    mocks.getAuthContext.mockResolvedValue({
      isAuthenticated: false,
      userId: null,
      profileId: null,
      tenantId: null,
      role: null,
      roleClass: null,
      capabilities: [],
    });
    mocks.requireAuth.mockImplementation(() => {
      throw new Error("Unauthorized");
    });
    mocks.requestCarriesSupabaseSession.mockReturnValue(false);

    try {
      const request = framelessBodyRequest({});

      const response = await postWithinDeadline(request);

      expect(
        response,
        "unauthenticated frameless non-JSON request stalled instead of answering 401",
      ).not.toBe("stalled");

      assert.instanceOf(response, Response);
      expect(response.status).toBe(401);
    } finally {
      mocks.requireAuth.mockReset();
    }
  });

  it("validates JSON resends and runs approvals on the caller's session", async () => {
    const malformed = sessionWith({});

    const resendRequest = new NextRequest(
      "http://localhost/api/admin/contribution-operations/actions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          authorization: "Bearer caller-jwt",
        },
        body: JSON.stringify({
          contributionId: "not-a-guid",
          actionType: "resend_receipt",
        }),
      },
    );

    const resendResponse = await postWithinDeadline(resendRequest);

    expect(resendResponse).not.toBe("stalled");
    assert.instanceOf(resendResponse, Response);
    expect(resendResponse.status).toBe(400);
    expect(malformed.calls).toEqual([]);
    expect(malformed.session.from).not.toHaveBeenCalled();
    expect(mocks.loadContributionDetail).not.toHaveBeenCalled();
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
    expect(mocks.createRequestSessionClient).toHaveBeenCalledOnce();

    const { calls } = sessionWith({
      approve_and_post_staged_gift: {
        data: { posted_gift_id: "posted-1", duplicate: false },
        error: null,
      },
    });

    const approveRequest = new NextRequest(
      "http://localhost/api/admin/contribution-operations/actions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer caller-jwt",
        },
        body: JSON.stringify(approveBody),
      },
    );

    const approveResponse = await postWithinDeadline(approveRequest);

    expect(approveResponse).not.toBe("stalled");

    assert.instanceOf(approveResponse, Response);
    expect(approveResponse.status).toBe(200);
    expect(calls.map(([fn]) => fn)).toEqual(["approve_and_post_staged_gift"]);
    expect(mocks.getAdminClient).not.toHaveBeenCalled();
  });
});

describe("returned gift close answers honestly and refreshes cache only on a committed close", () => {
  it("answers 409 stale with the unclosed message when close_returned_staged_gift returns a status that is not closed", async () => {
    const { calls } = sessionWith({
      approve_and_post_staged_gift: {
        data: null,
        error: {
          code: "23514",
          message: "Pre-posted reversals exhaust gift balance.",
        },
      },
      close_returned_staged_gift: {
        data: { status: "needs_review", changed: false },
        error: null,
      },
    });

    const response = await post(approveBody);
    const body: unknown = await response.json();

    expect(response.status).toBe(409);
    expect(errorAnswer.parse(body).error).toBe(RETURNED_GIFT_UNCLOSED_MESSAGE);
    expect(isStaleContributionErrorMessage(errorAnswer.parse(body).error)).toBe(
      true,
    );
    expect(calls.map(([fn]) => fn)).toEqual([
      "approve_and_post_staged_gift",
      "close_returned_staged_gift",
    ]);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("answers 409 stale with the unclosed message and logs without gift detail when close_returned_staged_gift throws", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    sessionWith({
      approve_and_post_staged_gift: {
        data: null,
        error: {
          code: "23514",
          message: "Pre-posted reversals exhaust gift balance.",
        },
      },
      close_returned_staged_gift: () => {
        throw new Error("connection reset");
      },
    });

    const response = await post(approveBody);
    const body: unknown = await response.json();

    expect(response.status).toBe(409);
    expect(errorAnswer.parse(body).error).toBe(RETURNED_GIFT_UNCLOSED_MESSAGE);
    expect(isStaleContributionErrorMessage(errorAnswer.parse(body).error)).toBe(
      true,
    );
    expect(errors.mock.calls.length).toBeGreaterThan(0);

    for (const call of errors.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(STAGED_GIFT_ID);
      expect(JSON.stringify(call)).not.toContain(TENANT_ID);
    }

    expect(mocks.revalidateTag).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("revalidates admin contributions cache when close_returned_staged_gift commits a change, and skips it when nothing changed", async () => {
    sessionWith({
      approve_and_post_staged_gift: {
        data: null,
        error: {
          code: "23514",
          message: "Pre-posted reversals exhaust gift balance.",
        },
      },
      close_returned_staged_gift: {
        data: { status: "voided", changed: true },
        error: null,
      },
    });

    const changedResponse = await post(approveBody);
    const changedBody: unknown = await changedResponse.json();

    expect(changedResponse.status).toBe(409);
    expect(errorAnswer.parse(changedBody).error).toBe(RETURNED_GIFT_MESSAGE);
    expect(mocks.revalidateTag.mock.calls).toEqual([
      ["admin:contributions", "max"],
      [`admin:contributions:tenant:${TENANT_ID}`, "max"],
      ["admin:contributions:list", "max"],
      ["admin:contributions:staged-gifts", "max"],
      ["admin:contributions:summary", "max"],
    ]);

    mocks.revalidateTag.mockClear();

    sessionWith({
      approve_and_post_staged_gift: {
        data: null,
        error: {
          code: "23514",
          message: "Pre-posted reversals exhaust gift balance.",
        },
      },
      close_returned_staged_gift: {
        data: { status: "refunded", changed: false },
        error: null,
      },
    });

    const unchangedResponse = await post(approveBody);
    const unchangedBody: unknown = await unchangedResponse.json();

    expect(unchangedResponse.status).toBe(409);
    expect(errorAnswer.parse(unchangedBody).error).toBe(RETURNED_GIFT_MESSAGE);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });
});

describe("session action receipt evidence", () => {
  it("accepts evidence on resends and normalizes the parent delivery with or without evidence", () => {
    const upperResendOf = "55555555-5555-4555-8555-5555555555AA";

    const withEvidence = actionRequestSchema.safeParse({
      ...resendBody,
      payload: { resendOf: upperResendOf },
      receiptEvidence: {
        kind: "provider_case",
        identifier: "case-1",
        reference: "CASE-101",
      },
    });

    expect(withEvidence.success).toBe(true);
    expect(withEvidence.data?.payload.resendOf).toBe(
      upperResendOf.toLowerCase(),
    );

    const withoutEvidence = actionRequestSchema.safeParse({
      ...resendBody,
      payload: { resendOf: upperResendOf },
    });

    expect(withoutEvidence.success).toBe(true);
    expect(withoutEvidence.data?.payload.resendOf).toBe(
      upperResendOf.toLowerCase(),
    );
  });

  it("answers 400 and makes no RPC call when approval or relink carries any receiptEvidence", async () => {
    const evidences: Json[] = [
      {
        kind: "provider_case",
        identifier: "case-1",
        reference: "CASE-101",
      },
      null,
      "",
      {},
    ];

    for (const body of [approveBody, relinkBody]) {
      for (const receiptEvidence of evidences) {
        const { calls } = sessionWith({});
        const response = await post({ ...body, receiptEvidence });

        expect(
          response.status,
          `${body.actionType} ${JSON.stringify(receiptEvidence)}`,
        ).toBe(400);
        expect(calls).toEqual([]);
        expect(mocks.loadContributionDetail).not.toHaveBeenCalled();
      }
    }
  });
});
