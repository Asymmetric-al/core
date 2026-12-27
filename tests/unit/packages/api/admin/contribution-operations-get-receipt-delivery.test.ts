import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import "next/dist/server/node-environment-baseline";
import { postgrestRequestUrl } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  administrator,
  OTHER_TENANT,
  callerHeaders,
  strictReadFetch,
} from "./organization-funds-fixture";
import type { stubCommands } from "./contribution-route-fixture";
import type { Caller } from "./organization-funds-fixture";
import {
  actionWithDetail,
  unexpectedTransport,
  getAdminClient,
  inContributionRequest,
  stubCaller,
} from "./contribution-route-fixture";
import { NextRequest } from "next/server";
import { afterAll, assert, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { contributionDetailAnswerSchema } from "../../../../../packages/api/src/admin/contribution-operations/answers";
import { buildContributionDetail } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";
import {
  GET,
  actionRequestSchema,
} from "../../../../../packages/api/src/admin/contribution-operations/route";

import type { ContributionDetailInput } from "../../../../../packages/api/src/admin/contribution-operations/detail-read-model";

import { SupabaseClient } from "@supabase/supabase-js";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { inngest } from "../../../../../packages/api/src/workflows/inngest/client";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "receipt-history-fixture");
});

afterAll(expectUnusedAdminClient);

const finance = {
  ...administrator,
  isTenantAdmin: false,
  profileId: "profile-1",
  email: "finance@example.test",
};

const care = {
  ...finance,
  staffRole: "development" as const,
  profileId: "profile-2",
  email: "care@example.test",
};

let caller: Caller;

const authorize = vi.fn<Parameters<typeof stubCommands>[2]>();

const loadDetail =
  vi.fn<
    typeof import("../../../../../packages/api/src/admin/contribution-operations/store").loadContributionDetailFromSupabase
  >();

const submit = actionWithDetail(loadDetail);

function observeDirectReads() {
  return vi.spyOn(SupabaseClient.prototype, "from");
}

function observeDispatch() {
  return vi.spyOn(inngest, "send").mockResolvedValue({ ids: [] });
}

let directReads: ReturnType<typeof observeDirectReads>;
let dispatch: ReturnType<typeof observeDispatch>;

async function POST(request: NextRequest) {
  const observed = stubCaller(caller, async (input, init) => {
    const url = postgrestRequestUrl(input);

    if (
      url.pathname === "/rest/v1/contribution_approval_policies" &&
      url.searchParams.get("tenant_id") === `eq.${caller.tenantId}`
    ) {
      return Response.json([]);
    }

    if (url.pathname !== "/rest/v1/rpc/request_receipt_resend") {
      throw new Error(`Unexpected resend request ${url.pathname}`);
    }

    const args = z
      .record(z.string(), z.json())
      .parse(await new Request(input, init).json());

    const { data, error } = await authorize("request_receipt_resend", args);

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
  });

  const start = directReads.mock.calls.length;

  const response = await inContributionRequest(request, async () => {
    const work = workAsyncStorage.getStore();
    assert.isDefined(work);

    const scheduled = vi
      .spyOn(work.afterContext, "after")
      .mockImplementation(() => {});

    const result = await submit(request);
    expect(scheduled).not.toHaveBeenCalled();

    return result;
  });

  expect(getAdminClient).not.toHaveBeenCalled();
  expect(directReads.mock.calls.slice(start)).toEqual([["profiles"]]);
  expect(observed.from.mock.calls).not.toContainEqual([
    "contribution_operation_audit_events",
  ]);
  expect(unexpectedTransport).not.toHaveBeenCalled();

  return response;
}

const replayFixture = {
  key: "",
  gift: "80000000-0000-4000-8000-000000000003",
  parent: "80000000-0000-4000-8000-000000000004",
};

interface RecordedDelivery {
  status: string;
  purpose: string;
  source_id: string;
  error_code: string | null;
}

const recordedDelivery: RecordedDelivery = {
  status: "complained",
  purpose: "receipt",
  source_id: "staged-1",
  error_code: null,
};

function deliveryRows() {
  const current = {
    id: "80000000-0000-4000-8000-000000000001",
    tenant_id: finance.tenantId,
    staged_gift_id: "staged-1",
    ...recordedDelivery,
    recipient_id: "donor-1",
    requested_at: "2026-01-01",
  };

  return [
    current,
    {
      ...current,
      id: "other",
      tenant_id: OTHER_TENANT,
      requested_at: "2026-02-01",
    },
    {
      ...current,
      id: "auth",
      purpose: "auth_recovery",
      requested_at: "2026-03-01",
    },
  ];
}

const CONTRIBUTION_ID = "11111111-1111-4111-8111-111111111111";

const CURRENT_ADJUSTMENT_ID = "a0000000-0000-4000-8000-000000000002";

type CorrectionRequests = ContributionDetailInput["correctionRequests"];

function detail(input: {
  receiptStatus: string;
  paymentStatus?: string;
  posted?: boolean;
  stagedStatus?: string;
  correctionRequests?: CorrectionRequests;
  adjustments?: ContributionDetailInput["adjustments"];
  giverWithheld?: boolean;
  postedOnly?: boolean;
}) {
  const source: ContributionDetailInput = {
    isLineBasedGift: input.posted ?? false,
    donation: {
      id: CONTRIBUTION_ID,
      tenantId: finance.tenantId,
      donorId: "donor-1",
      missionaryId: null,
      fundId: null,
      amount: 20_000,
      currency: "usd",
      status: input.paymentStatus ?? "completed",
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
    donor: {
      id: "donor-1",
      profileId: null,
      name: "Giver",
      email: "donor@example.test",
      phone: null,
      location: null,
      organization: null,
    },
    stagedGift: {
      id: "staged-1",
      status: input.stagedStatus ?? "posted",
      receiptStatus: input.receiptStatus,
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
    },
    correctionRequests: input.correctionRequests,
    adjustments: input.adjustments,
  };

  return buildContributionDetail(source);
}

function amountRequest(id: string, requestedByProfileId: string) {
  return {
    id,
    actionType: "amount_correction",
    status: "pending",
    reason: "Bank statement shows a different amount",
    requestedByProfileId,
    createdAt: "2026-05-02T00:00:00.000Z",
  };
}

const detailAnswer = z.looseObject({
  contribution: z.looseObject({
    receiptDelivery: z.looseObject({}).nullish(),
    receiptFileVisible: z.boolean().optional(),
    canResolveHolds: z.boolean().optional(),
    canSetDeductibility: z.boolean().optional(),
    correctionRequests: z.array(z.looseObject({})),
  }),
});

const heldDetailAnswer = z.looseObject({
  contribution: z.looseObject({
    stagedGift: z
      .looseObject({ holds: z.array(z.unknown()).optional() })
      .nullable(),
  }),
});

async function readDetail(
  input: Parameters<typeof detail>[0],
  holds: { id: string; reason: string; created_at: string }[] = [],
  states: import("@asym/database/types").Json[] = [],
) {
  const scope = { tenant_id: finance.tenantId, donation_id: CONTRIBUTION_ID };
  const reads: URL[] = [];

  const read = strictReadFetch(
    {
      donations: [
        {
          id: CONTRIBUTION_ID,
          tenant_id: finance.tenantId,
          donor_id: "donor-1",
          amount: 20_000,
          currency: "usd",
          status: input.paymentStatus ?? "completed",
          intake_format: input.posted ? "line_based" : "legacy_header",
          gift_date: "2026-05-01",
          created_at: "2026-05-01T00:00:00.000Z",
          updated_at: "2026-05-01T00:00:00.000Z",
          donation_type: "one_time",
          payment_method: "card",
          is_recurring: false,
          refund_amount: 0,
          source: "online",
          is_anonymous: input.giverWithheld !== undefined,
          giver_withheld: input.giverWithheld ?? false,
          posted_only: input.postedOnly ?? false,
          recorded_outside_asym: input.postedOnly ?? false,
        },
      ],
      donors: [
        {
          id: "donor-1",
          tenant_id: finance.tenantId,
          name: "Giver",
          email: "donor@example.test",
        },
      ],
      staged_gifts: input.postedOnly
        ? []
        : [
            {
              ...scope,
              id: "staged-1",
              status: input.stagedStatus ?? "posted",
              receipt_status: input.receiptStatus,
            },
          ],
      contribution_adjustments: (input.adjustments ?? []).map((row) => ({
        ...scope,
        id: row.id,
        adjustment_type: row.adjustmentType,
        status: row.status,
        effective_values: z.json().parse(row.effectiveValues),
        reason: row.reason,
        actor_profile_id: row.actorProfileId,
        source_surface: row.sourceSurface,
        created_at: row.createdAt,
      })),
      contribution_correction_requests: (input.correctionRequests ?? []).map(
        (row) => ({
          ...scope,
          id: row.id,
          action_type: row.actionType,
          status: row.status,
          reason: row.reason,
          requested_by_profile_id: row.requestedByProfileId,
          created_at: row.createdAt,
        }),
      ),
      contribution_approval_policies: [],
      contribution_receipt_delivery_policies: [],
      contribution_corrections: [],
      contribution_operation_audit_events: [],
      audit_logs: [],
      posted_gifts: [
        { ...scope, id: "posted-1" },
        { ...scope, id: "posted-foreign", tenant_id: OTHER_TENANT },
      ],
      gift_receipt_facts: [
        {
          id: "facts-1",
          tenant_id: finance.tenantId,
          posted_gift_id: "posted-1",
        },
        {
          id: "facts-foreign",
          tenant_id: OTHER_TENANT,
          posted_gift_id: "posted-1",
        },
      ],
      staged_gift_allocations: [],
      gift_disputes: [],
      email_send_logs: deliveryRows(),
    },
    undefined,
    async (name, args) => {
      if (name === "staff_receipt_delivery_states") {
        return Response.json(states);
      }

      if (
        name === "staff_staged_gift_holds" &&
        args.p_staged_gift_id === "staged-1"
      ) {
        return Response.json(holds);
      }

      if (
        name === "staff_posted_contribution_rows" &&
        input.posted &&
        args.p_tenant_id === finance.tenantId
      ) {
        z.tuple([z.literal(CONTRIBUTION_ID)]).parse(args.p_donation_ids);

        return Response.json([
          {
            donation_id: CONTRIBUTION_ID,
            correction_state: "none",
            line_count: 1,
            lines: [
              {
                line_number: 1,
                fund_id: "fund-1",
                fund_name: "General",
                missionary_id: null,
                worker_public_name: null,
                is_fee_cover: false,
                amount: 20_000,
              },
            ],
          },
        ]);
      }

      throw new Error(`Unexpected detail RPC ${name}`);
    },
  );

  const start = directReads.mock.calls.length;

  const observed = stubCaller(caller, async (inputUrl, init) => {
    const url = postgrestRequestUrl(inputUrl);
    reads.push(url);

    return await read(inputUrl, init);
  });

  const fromStart = observed.from.mock.calls.length;
  const rpcStart = observed.rpc.mock.calls.length;

  const request = new NextRequest(
    `https://admin.example.test/api/admin/contribution-operations/${CONTRIBUTION_ID}`,
    { headers: callerHeaders(caller) },
  );

  const response = await inContributionRequest(request, () =>
    GET(request, {
      params: Promise.resolve({ contributionId: CONTRIBUTION_ID }),
    }),
  );

  expect(response.status).toBe(200);
  expect(getAdminClient).not.toHaveBeenCalled();

  expect(directReads.mock.calls.slice(start)).toEqual([["profiles"]]);

  const clients = new Set([
    ...observed.from.mock.contexts.slice(fromStart),
    ...observed.rpc.mock.contexts.slice(rpcStart),
  ]);

  expect(clients.size).toBe(1);
  expect(
    observed.rpc.mock.calls
      .slice(rpcStart)
      .filter(([name]) => name === "staff_receipt_delivery_states"),
  ).toStrictEqual([
    [
      "staff_receipt_delivery_states",
      { p_contribution_ids: [CONTRIBUTION_ID], p_include_attempts: true },
    ],
  ]);

  const attempts = observed.rpc.mock.calls
    .slice(rpcStart)
    .filter(([name]) => name === "staff_gift_receipt_attempt")
    .map(([, args]) => args);

  return { response, reads, attempts };
}

async function contributionOf(input: Parameters<typeof detail>[0]) {
  const { response } = await readDetail(input);

  return detailAnswer.parse(await response.json()).contribution;
}

async function receiptDeliveryOf(input: Parameters<typeof detail>[0]) {
  return (await contributionOf(input)).receiptDelivery;
}

describe("admin/contribution-operations GET: the receipt delivery block", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    replayFixture.key = "";
    Object.assign(recordedDelivery, {
      status: "complained",
      purpose: "receipt",
      source_id: "staged-1",
      error_code: null,
    });
    caller = finance;
    replayFixture.parent = "80000000-0000-4000-8000-000000000004";
    directReads = observeDirectReads();
    dispatch = observeDispatch();
  });

  it("never offers a historical delivery as the parent of an owed replacement", async () => {
    const { response } = await readDetail(
      { receiptStatus: "sent" },
      [],
      [
        {
          contribution_id: CONTRIBUTION_ID,
          state: "owed",
          receipt_status: "pending",
          facts_version: 2,
          receipt_number: 21,
          attempted_at: null,
          next_attempt_at: null,
          reason: null,
          attempt_id: null,
        },
      ],
    );

    const answer = detailAnswer.parse(await response.json()).contribution;
    expect(answer).toMatchObject({
      receiptState: { state: "owed", factsVersion: 2 },
      receiptAttempt: null,
    });
  });

  it("offers evidence on the server answer only for the receipt manager and current deliverable unknown receipt", async () => {
    Object.assign(recordedDelivery, { status: "unknown" });
    const answer = await contributionOf({ receiptStatus: "pending" });
    expect(
      contributionDetailAnswerSchema.parse({
        contribution: answer,
        requestId: "detail",
      }).contribution.receiptAttempt,
    ).toMatchObject({ reconciliation: { kind: "ordinary" } });
    caller = care;
    await expect(
      contributionOf({ receiptStatus: "pending" }),
    ).resolves.toMatchObject({
      receiptAttempt: null,
    });
  });

  it.each([
    { stagedStatus: "refunded", paymentStatus: "completed" },
    { stagedStatus: "posted", paymentStatus: "refunded" },
  ])(
    "withholds ordinary reconciliation for a refunded legacy gift with a previous sent receipt (%o)",
    async (state) => {
      Object.assign(recordedDelivery, { status: "unknown" });

      const contribution = await contributionOf({
        receiptStatus: "sent",
        ...state,
      });

      const { receiptAttempt } = contributionDetailAnswerSchema.parse({
        contribution,
        requestId: "read",
      }).contribution;

      expect(receiptAttempt?.status).toBe("unknown");
      expect(receiptAttempt?.reconciliation).toBeUndefined();
    },
  );

  it("retires corrected snapshot reconciliation while preserving read-only attempt state and holding unlinked posted corrections", async () => {
    Object.assign(recordedDelivery, {
      status: "unknown",
      purpose: "updated_receipt",
      source_id: "a0000000-0000-4000-8000-000000000003",
    });

    const adjustment: NonNullable<
      ContributionDetailInput["adjustments"]
    >[number] = {
      id: CURRENT_ADJUSTMENT_ID,
      adjustmentType: "amount_correction",
      status: "applied",
      effectiveValues: { amountCents: 25_000 },
      reason: "Correct amount",
      actorProfileId: "profile-1",
      sourceSurface: "contribution_hub",
      createdAt: "2026-05-02",
    };

    const input = {
      receiptStatus: "sent",
      adjustments: [adjustment],
    };

    const current = await contributionOf(input);

    const parsedCurrent = contributionDetailAnswerSchema.parse({
      contribution: current,
      requestId: "read",
    }).contribution;

    expect(parsedCurrent.receiptAttempt?.status).toBe("unknown");
    expect(parsedCurrent.receiptAttempt?.reconciliation).toBeUndefined();
    expect("legacyReceipt" in current).toBe(false);
    const posted = await contributionOf({ ...input, posted: true });

    const held = contributionDetailAnswerSchema.parse({
      contribution: posted,
      requestId: "read",
    }).contribution.receiptAttempt;

    expect(held?.postedFileUnlinked).toBe(true);
    expect(held?.reconciliation).toBeUndefined();
    Object.assign(recordedDelivery, {
      purpose: "receipt",
      source_id: "staged-1",
    });
    const superseded = await contributionOf(input);
    expect(
      contributionDetailAnswerSchema.parse({
        contribution: superseded,
        requestId: "read",
      }).contribution.receiptAttempt?.reconciliation,
    ).toBeUndefined();
  });

  it.each([
    ["40001", 409, "The delivery changed."],
    ["42501", 403, "Your active assignment"],
    ["42501", 401, "Sign in again.", "SESSION_EXPIRED"],
    ["42501", 403, "Confirm your identity", "FRESH_PROOF_REQUIRED"],
    ["P0002", 404, "No unknown receipt delivery"],
    ["22023", 400, "The provider evidence"],
  ])(
    "returns a safe staff refusal for %s without calling mail (D-18, AL-2681: the evidence now goes to request_receipt_resend on the caller's session, which records the non-delivery and queues the resend, so its refusal is the one mapped)",
    async (code, status, message, hint?) => {
      const giftId = "80000000-0000-4000-8000-000000000003";
      const parentId = "80000000-0000-4000-8000-000000000004";

      const current = detail({ receiptStatus: "pending" });
      assert.exists(current.stagedGift);
      loadDetail.mockResolvedValue({
        ...current,
        stagedGift: { ...current.stagedGift, id: giftId },
      });

      authorize.mockResolvedValue({
        data: null,
        error: { code, hint, message: "case-private-123" },
      });

      const response = await POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: {
              ...callerHeaders(caller),
              "content-type": "application/json",
            },
            body: JSON.stringify({
              actionType: "resend_receipt",
              contributionId: CONTRIBUTION_ID,
              stagedGiftId: giftId,
              sourceSurface: "contribution_hub",
              payload: { resendOf: parentId },
              idempotencyKey: parentId,
              receiptEvidence: {
                kind: "provider_case",
                reference: "case-private-123",
                identifier: "exact",
              },
            }),
          },
        ),
      );

      const body = await response.text();
      expect(response.status, body).toBe(status);
      expect(body).toContain(message);

      expect(
        z.object({ code: z.string().optional() }).parse(JSON.parse(body)).code,
      ).toBe(hint);

      expect(body).not.toContain("case-private-123");
      expect(authorize).toHaveBeenCalledExactlyOnceWith(
        "request_receipt_resend",
        {
          p_tenant_id: finance.tenantId,
          p_donation_id: CONTRIBUTION_ID,
          p_staged_gift_id: giftId,
          p_resend_of: parentId,
          p_request_key: parentId,
          p_source_surface: "contribution_hub",
          p_evidence: {
            kind: "provider_case",
            reference: "case-private-123",
            identifier: "exact",
          },
        },
      );
      expect(dispatch).not.toHaveBeenCalled();
      expect(unexpectedTransport).not.toHaveBeenCalled();
    },
  );

  it.each(["other_role", "other_organization"])(
    "refuses %s before authorizing or sending",
    async (which) => {
      caller =
        which === "other_role" ? care : { ...finance, tenantId: OTHER_TENANT };
      loadDetail.mockResolvedValue({
        ...detail({ receiptStatus: "pending" }),
        stagedGift: null,
      });
      const id = "80000000-0000-4000-8000-000000000004";

      const response = await POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: {
              ...callerHeaders(caller),
              "content-type": "application/json",
            },
            body: JSON.stringify({
              actionType: "resend_receipt",
              contributionId: CONTRIBUTION_ID,
              stagedGiftId: id,
              sourceSurface: "contribution_hub",
              payload: { resendOf: id },
              idempotencyKey: id,
              receiptEvidence: {
                kind: "provider_case",
                reference: "case-abc",
                identifier: "exact",
              },
            }),
          },
        ),
      );

      expect(response.status, await response.text()).toBe(
        which === "other_role" ? 403 : 404,
      );
      expect(
        loadDetail.mock.calls.map(([input]) => [
          input.tenantId,
          input.contributionId,
        ]),
      ).toStrictEqual(
        which === "other_role" ? [] : [[OTHER_TENANT, CONTRIBUTION_ID]],
      );
      expect(authorize).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it("replays the same linked action by its request key, and refuses a screen whose revision changed before anything is queued (D-18, AL-2681: the replay is now the ledger's answer to the same request key, and the stale-revision 409 holds for every key, as for the other actions)", async () => {
    replayFixture.key = "80000000-0000-4000-8000-000000000009";
    const current = detail({ receiptStatus: "sent" });
    assert.exists(current.stagedGift);
    loadDetail.mockResolvedValue({
      ...current,
      stagedGift: { ...current.stagedGift, id: replayFixture.gift },
      revision: "after-send",
    });

    authorize.mockResolvedValue({
      data: {
        outcome: "replay",
        dispatch_request_id: "80000000-0000-4000-8000-00000000000a",
      },
      error: null,
    });

    const send = (key: string, expectedRevision?: string) =>
      POST(
        new NextRequest(
          "http://localhost/api/admin/contribution-operations/actions",
          {
            method: "POST",
            headers: {
              ...callerHeaders(caller),
              "content-type": "application/json",
            },
            body: JSON.stringify({
              actionType: "resend_receipt",
              contributionId: CONTRIBUTION_ID,
              stagedGiftId: replayFixture.gift,
              sourceSurface: "donor_crm_record",
              expectedRevision,
              payload: { resendOf: replayFixture.parent },
              idempotencyKey: key,
              receiptEvidence: {
                kind: "provider_case",
                reference: "case-abc",
                identifier: "exact",
              },
            }),
          },
        ),
      );

    expect((await send(replayFixture.parent, "before-send")).status).toBe(409);
    expect((await send(replayFixture.key, "before-send")).status).toBe(409);
    expect(authorize).not.toHaveBeenCalled();

    const response = await send(replayFixture.key);
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      result: {
        idempotentReplay: true,
        auditEventId: "80000000-0000-4000-8000-00000000000a",
      },
    });
    expect(authorize).toHaveBeenCalledExactlyOnceWith(
      "request_receipt_resend",
      expect.objectContaining({
        p_request_key: replayFixture.key,
        p_resend_of: replayFixture.parent,
        p_source_surface: "donor_crm_record",
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(directReads).not.toHaveBeenCalledWith(
      "contribution_operation_audit_events",
    );
    expect(getAdminClient).not.toHaveBeenCalled();
  });

  it("normalizes uppercase resendOf UUID at the request boundary before replay matching and audit lookup (T8) (D-18, AL-2681: the lower-case parent now reaches request_receipt_resend, whose ledger context the replay matches)", async () => {
    replayFixture.key = "80000000-0000-4000-8000-000000000009";
    replayFixture.parent = "80000000-0000-4000-8000-00000000abcd";
    const upperParent = replayFixture.parent.toUpperCase();

    const parsed = actionRequestSchema.parse({
      actionType: "resend_receipt",
      contributionId: CONTRIBUTION_ID,
      stagedGiftId: replayFixture.gift,
      sourceSurface: "contribution_hub",
      payload: { resendOf: upperParent },
      idempotencyKey: replayFixture.key,
      receiptEvidence: {
        kind: "provider_case",
        reference: "case-abc",
        identifier: "exact",
      },
    });

    expect(parsed.payload.resendOf).toBe(replayFixture.parent);

    const current = detail({ receiptStatus: "sent" });
    assert.exists(current.stagedGift);
    loadDetail.mockResolvedValue({
      ...current,
      stagedGift: { ...current.stagedGift, id: replayFixture.gift },
      revision: "after-send",
    });

    authorize.mockResolvedValue({
      data: {
        outcome: "replay",
        dispatch_request_id: "80000000-0000-4000-8000-00000000000a",
      },
      error: null,
    });

    const response = await POST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/actions",
        {
          method: "POST",
          headers: {
            ...callerHeaders(caller),
            "content-type": "application/json",
          },
          body: JSON.stringify({
            actionType: "resend_receipt",
            contributionId: CONTRIBUTION_ID,
            stagedGiftId: replayFixture.gift,
            sourceSurface: "contribution_hub",
            payload: { resendOf: upperParent },
            idempotencyKey: replayFixture.key,
            receiptEvidence: {
              kind: "provider_case",
              reference: "case-abc",
              identifier: "exact",
            },
          }),
        },
      ),
    );

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      result: { idempotentReplay: true },
    });
    expect(authorize).toHaveBeenCalledExactlyOnceWith(
      "request_receipt_resend",
      expect.objectContaining({
        p_resend_of: replayFixture.parent,
        p_request_key: replayFixture.key,
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(unexpectedTransport).not.toHaveBeenCalled();
    expect(getAdminClient).not.toHaveBeenCalled();
  });

  it("refuses an evidence command without a parent, an idempotency key or provider proof (D-18, AL-2681: a live action now names its source surface, so the accepted body carries one)", () => {
    const id = "80000000-0000-4000-8000-000000000001";

    const body = {
      actionType: "resend_receipt",
      contributionId: id,
      stagedGiftId: id,
      sourceSurface: "contribution_hub",
      payload: { resendOf: id },
      idempotencyKey: id,
      receiptEvidence: {
        kind: "provider_case",
        identifier: "exact-key",
        reference: "case-327",
      },
    };

    expect(actionRequestSchema.parse(body)).toMatchObject(body);

    for (const input of [
      { ...body, idempotencyKey: null },
      { ...body, payload: {} },
      {
        ...body,
        receiptEvidence: {
          kind: "donor_report",
          identifier: "exact-key",
          reference: "donor",
        },
      },
      { ...body, receiptEvidence: { ...body.receiptEvidence, reference: "" } },
      { ...body, receiptEvidence: { ...body.receiptEvidence, identifier: "" } },
    ]) {
      expect(actionRequestSchema.safeParse(input).success).toBe(false);
    }
  });

  it("passes the recorded corrected-PDF refusal through the detail parser only for receipt managers", async () => {
    Object.assign(recordedDelivery, {
      status: "not_sent",
      error_code: "corrected_receipt_file_unavailable",
    });
    const contribution = await contributionOf({ receiptStatus: "sent" });

    const answer = contributionDetailAnswerSchema.parse({
      requestId: "read",
      contribution,
    });

    expect(answer.contribution.receiptAttempt).toMatchObject({
      refusal: "corrected_receipt_file_unavailable",
    });
    caller = care;
    await expect(
      contributionOf({ receiptStatus: "sent" }),
    ).resolves.toMatchObject({
      receiptAttempt: null,
    });
  });

  it("the detail parser retains the authorized receipt download and reviewed delivery reference", async () => {
    const contribution = await contributionOf({ receiptStatus: "sent" });

    const attempt = {
      id: "80000000-0000-4000-8000-000000000001",
      status: "complained",
    };

    expect(contribution).toMatchObject({
      receiptAttempt: attempt,
      receiptFileVisible: true,
    });

    const parsed = contributionDetailAnswerSchema.parse({
      requestId: "detail",
      contribution: {
        ...contribution,
        receiptFileVisible: true,
        receiptAttempt: attempt,
      },
    });

    expect(parsed.contribution).toMatchObject({
      receiptFileVisible: true,
      receiptAttempt: attempt,
    });
  });

  it("omits legacyReceipt and never queries snapshots while keeping read-only receiptAttempt and receiptFileVisible", async () => {
    const contribution = await contributionOf({
      receiptStatus: "sent",
      adjustments: [
        {
          id: CURRENT_ADJUSTMENT_ID,
          adjustmentType: "amount_correction",
          status: "applied",
          effectiveValues: { amountCents: 25_000 },
          reason: "Corrected amount",
          actorProfileId: "finance",
          sourceSurface: "contribution_hub",
          createdAt: "2026-05-01T01:00:00Z",
        },
      ],
    });

    const answer = contributionDetailAnswerSchema.parse({
      requestId: "detail",
      contribution,
    });

    expect("legacyReceipt" in contribution).toBe(false);
    expect(answer.contribution.receiptDelivery).toBeNull();
    expect(answer.contribution.receiptFileVisible).toBe(true);
    expect(answer.contribution.receiptAttempt).toMatchObject({
      id: "80000000-0000-4000-8000-000000000001",
      status: "complained",
    });
  });

  it.each([true, false, undefined])(
    "preserves the no-contact flag (%s) when the client reads a contribution",
    async (doNotContact) => {
      const contribution = await contributionOf({ receiptStatus: "sent" });

      const donor = {
        email: "donor@example.test",
        doNotEmail: false,
        ...(doNotContact === undefined ? undefined : { doNotContact }),
      };

      const body = contributionDetailAnswerSchema.parse({
        requestId: "req-contact",
        contribution: {
          ...contribution,
          receiptDelivery: {
            options: [],
            defaultChoice: null,
            deferReasonRequired: true,
            requireDeliveryAction: false,
            donor,
          },
        },
      });

      expect(body.contribution.receiptDelivery?.donor).toEqual(donor);
    },
  );

  it.each([
    { receiptStatus: "pending" },
    { receiptStatus: "failed" },
    { receiptStatus: "sent" },
    { receiptStatus: "not_required" },
    { receiptStatus: "suppressed" },
    { receiptStatus: "pending", paymentStatus: "processing" },
    { receiptStatus: "failed", paymentStatus: "processing" },
  ])(
    "GET returns null receiptDelivery for every receipt status after snapshot retirement: %o",
    async (input) => {
      await expect(receiptDeliveryOf(input)).resolves.toBeNull();
    },
  );

  it("GET answers each legacy correction request with its id, action, status, reason, requester id and time alone: no decision flag, requester name, proposed change or receipt proposal", async () => {
    const answered = await contributionOf({
      receiptStatus: "sent",
      correctionRequests: [
        amountRequest("request-own", "profile-1"),
        amountRequest("request-other", "profile-2"),
      ],
    });

    expect(answered.correctionRequests).toEqual(
      ["request-own", "request-other"].map((id) => ({
        id,
        actionType: "amount_correction",
        status: "pending",
        reason: "Bank statement shows a different amount",
        requestedByProfileId: id === "request-own" ? "profile-1" : "profile-2",
        createdAt: "2026-05-02T00:00:00.000Z",
      })),
    );
  });

  it("(note 9) GET answers receiptFileVisible true for staff who hold the organization's PDF capability, with or without a delivery block", async () => {
    expect(
      (await contributionOf({ receiptStatus: "sent" })).receiptFileVisible,
    ).toBe(true);
    expect(
      (await contributionOf({ receiptStatus: "not_required" }))
        .receiptFileVisible,
    ).toBe(true);
  });

  it("(note 9) GET answers receiptFileVisible false for staff without the organization's PDF capability", async () => {
    caller = care;
    expect(
      (await contributionOf({ receiptStatus: "sent" })).receiptFileVisible,
    ).toBe(false);
    expect(
      (await contributionOf({ receiptStatus: "not_required" }))
        .receiptFileVisible,
    ).toBe(false);
  });

  it.each([
    { giverWithheld: true, receiptFileVisible: false },
    { giverWithheld: false, receiptFileVisible: true },
  ])(
    "(AL-2671) GET of an anonymous gift answers receiptFileVisible $receiptFileVisible to staff who hold the organization's PDF capability when its giver is withheld: $giverWithheld",
    async ({ giverWithheld, receiptFileVisible }) => {
      const contribution = await contributionOf({
        receiptStatus: "sent",
        giverWithheld,
      });

      expect(contribution.receiptFileVisible).toBe(receiptFileVisible);
    },
  );

  it("(AL-2681) GET answers canResolveHolds true for finance staff who hold contributions.apply_corrections, and the answer schema keeps it", async () => {
    const contribution = await contributionOf({
      receiptStatus: "pending",
      stagedStatus: "needs_review",
    });

    expect(
      contributionDetailAnswerSchema.parse({
        contribution,
        requestId: "detail",
      }).contribution.canResolveHolds,
    ).toBe(true);
  });

  it("(AL-575) GET answers canSetDeductibility for finance staff only, on a closed gift too", async () => {
    expect(
      contributionDetailAnswerSchema.parse({
        contribution: await contributionOf({
          receiptStatus: "sent",
          stagedStatus: "refunded",
        }),
        requestId: "detail",
      }).contribution.canSetDeductibility,
    ).toBe(true);

    caller = care;
    expect(
      (await contributionOf({ receiptStatus: "sent" })).canSetDeductibility,
    ).toBe(false);
  });

  it.each([
    { postedOnly: false, offered: true },
    { postedOnly: true, offered: false },
  ])(
    "(AL-2671) GET answers canSetDeductibility $offered to finance staff on a posted gift recorded outside Asym: $postedOnly",
    async ({ postedOnly, offered }) => {
      const contribution = await contributionOf({
        receiptStatus: "not_required",
        posted: true,
        postedOnly,
      });

      expect(contribution.canSetDeductibility).toBe(offered);
      expect(contribution.receiptFileVisible).toBe(offered);
    },
  );

  it.each(["refunded", "voided", "failed"])(
    "(AL-2681) GET answers canResolveHolds false on a %s gift, even for finance staff, because a closed gift's holds stay as evidence",
    async (stagedStatus) => {
      expect(
        (
          await contributionOf({
            receiptStatus: "pending",
            stagedStatus,
          })
        ).canResolveHolds,
      ).toBe(false);
    },
  );

  it("(AL-2681) GET answers canResolveHolds false for staff without contributions.apply_corrections", async () => {
    caller = care;
    expect(
      (
        await contributionOf({
          receiptStatus: "pending",
          stagedStatus: "needs_review",
        })
      ).canResolveHolds,
    ).toBe(false);
  });

  it("(AL-2681) GET reads the detail, the crm approval policy and the receipt attempt on the caller's session, never a service-role client, and answers a held gift's holds", async () => {
    const hold = {
      id: "hold-1",
      reason: "restricted_worker",
      label: null,
      createdAt: "2026-05-01T00:00:00.000Z",
      resolvedAt: null,
      resolutionReason: null,
    };

    const { response, reads, attempts } = await readDetail(
      { receiptStatus: "pending", stagedStatus: "needs_review" },
      [{ id: hold.id, reason: hold.reason, created_at: hold.createdAt }],
    );

    const params = (table: string) =>
      reads
        .filter(({ pathname }) => pathname === `/rest/v1/${table}`)
        .map(({ searchParams }) => searchParams);

    expect(
      params("rpc/staff_gift_list").map((query) => [
        query.get("tenant_id"),
        query.get("id"),
      ]),
    ).toEqual([[`eq.${finance.tenantId}`, `eq.${CONTRIBUTION_ID}`]]);
    expect(
      params("contribution_approval_policies").map((query) => [
        query.get("tenant_id"),
        query.get("select"),
      ]),
    ).toEqual([
      [
        `eq.${finance.tenantId}`,
        "ownership_mode,suppressed_gates,stronger_approval_categories",
      ],
    ]);
    expect(params("email_send_logs")).toEqual([]);

    const anyId: unknown = expect.any(String);

    expect(attempts).toEqual([
      { p_staged_gift_id: "staged-1" },
      { p_staged_gift_id: "staged-1", p_parent_id: anyId },
    ]);

    const body = heldDetailAnswer.parse(await response.json());

    expect(body.contribution.stagedGift?.holds).toEqual([hold]);
  });
});
