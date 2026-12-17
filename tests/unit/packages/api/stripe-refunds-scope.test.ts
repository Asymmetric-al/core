import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import type Stripe from "../../../../packages/api/node_modules/stripe/esm/stripe.esm.node";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  applyRefundedChargeToDonation,
  describeStripeRefundError,
  submitRefundParameters,
  createRefundReconciler,
} from "../../../../packages/api/src/stripe/refunds";

import type { ContributionRefundAttempt } from "../../../../packages/api/src/admin/contribution-operations/store";

type RefundStore = Parameters<typeof createRefundReconciler>[0];

const h = {
  converge: vi.fn<RefundStore["convergePendingContributionRefundWorkflow"]>(),
  finalizeAttempt: vi.fn<RefundStore["finalizeContributionRefundAttempt"]>(),
  release: vi.fn<RefundStore["releaseContributionRefundClaim"]>(),
  note: vi.fn<RefundStore["noteContributionRefundRecovery"]>(async () => true),
  standing: vi.fn<RefundStore["isContributionRefundReplayCurrent"]>(),
  loadAttempt:
    vi.fn<RefundStore["loadContributionRefundAttemptByProviderReference"]>(),
};

const {
  reconcileAgedClaimedContributionRefundAttempt,
  reconcileStripeRefundLifecycle,
} = createRefundReconciler({
  convergePendingContributionRefundWorkflow: h.converge,
  finalizeContributionRefundAttempt: h.finalizeAttempt,
  advanceContributionRefundAttempt: async ({ attempt }) => attempt,
  releaseContributionRefundClaim: h.release,
  noteContributionRefundRecovery: h.note,
  isContributionRefundReplayCurrent: h.standing,
  loadContributionRefundAttemptByProviderReference: h.loadAttempt,
});

const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const TENANT_B = "00000000-0000-4000-8000-00000000000b";

type Row = Record<string, string | number | string[] | null>;

const gift = (over: Row) => ({
  donor_id: null,
  missionary_id: null,
  fund_id: null,
  amount: 5000,
  currency: "usd",
  status: "completed",
  stripe_charge_id: null,
  stripe_refund_ids: null,
  intake_format: "legacy_header",
  ...over,
});

const ROWS: Row[] = [
  gift({
    id: "don_a",
    tenant_id: TENANT_A,
    stripe_payment_intent_id: "pi_shared",
  }),
  gift({
    id: "don_b",
    tenant_id: TENANT_B,
    stripe_payment_intent_id: "pi_shared",
  }),
  gift({
    id: "don_b_only",
    tenant_id: TENANT_B,
    stripe_payment_intent_id: "pi_b_only",
  }),
  gift({
    id: "don_line",
    tenant_id: TENANT_A,
    stripe_payment_intent_id: "pi_line",
    intake_format: "line_based",
  }),
  gift({
    id: "don_kept",
    tenant_id: TENANT_A,
    stripe_payment_intent_id: "pi_kept",
    stripe_refund_ids: ["re_existing"],
  }),
];

const refundPatch = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.array(z.string()), z.null()]),
);

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

function donationsDb(rows: Row[] = ROWS) {
  const reads: Row[] = [];

  const stagedReads =
    vi.fn<(input: { tenantId: string; donationId: string }) => void>();

  const stagedUpdates = vi.fn<
    (patch: import("@asym/database/types").JsonObject) => Response
  >(() => Response.json({ id: "staged_1" }));

  let stagedTenant: string | null = null;
  const updates: { values: Row; filters: Row }[] = [];

  const client = createFakeSupabaseClient(
    checkedFetch(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);

      if (pathname === "/rest/v1/staged_gifts" && init?.method === "GET") {
        const tenantId = z
          .string()
          .startsWith("eq.")
          .parse(searchParams.get("tenant_id"))
          .slice(3);

        const donationId = z
          .string()
          .startsWith("eq.")
          .parse(searchParams.get("donation_id"))
          .slice(3);

        stagedReads({ tenantId, donationId });

        if (
          !rows.some(
            (row) => row.tenant_id === tenantId && row.id === donationId,
          )
        ) {
          throw new Error("Unexpected staged gift tenant or donation");
        }

        stagedTenant = tenantId;

        return Response.json([
          { id: "staged_1", tenant_id: tenantId, donation_id: donationId },
        ]);
      }

      if (
        pathname === "/rest/v1/staged_gifts" &&
        init?.method === "PATCH" &&
        stagedTenant !== null &&
        searchParams.get("tenant_id") === `eq.${stagedTenant}` &&
        searchParams.get("id") === "eq.staged_1"
      ) {
        const patch = await parsePostgrestJsonBody(
          init,
          z.record(z.string(), z.json()),
        );

        return stagedUpdates(patch);
      }

      if (
        pathname === "/rest/v1/staged_gift_audit_events" &&
        init?.method === "POST" &&
        stagedTenant !== null
      ) {
        await parsePostgrestJsonBody(
          init,
          z.looseObject({
            tenant_id: z.literal(stagedTenant),
            staged_gift_id: z.literal("staged_1"),
          }),
        );

        return new Response(null, { status: 204 });
      }

      if (pathname !== "/rest/v1/donations") {
        throw new Error(`The refund write must not touch ${pathname}`);
      }

      const filters: Row = {};

      for (const [column, value] of searchParams) {
        if (column === "select") {
          continue;
        }

        if (!value.startsWith("eq.")) {
          throw new Error(`Unexpected refund filter ${column}`);
        }

        filters[column] = value.slice(3);
      }

      if (init?.method === "PATCH") {
        const values = await parsePostgrestJsonBody(init, refundPatch);
        updates.push({ values, filters });

        return new Response(null, { status: 204 });
      }

      if (init?.method !== "GET") {
        throw new Error("Unexpected donation operation");
      }

      reads.push({ ...filters });

      const hits = rows.filter((row) =>
        Object.entries(filters).every(([c, v]) => row[c] === v),
      );

      return hits.length > 1
        ? Response.json(
            {
              code: "PGRST116",
              message: "JSON object requested, multiple rows returned",
            },
            { status: 406 },
          )
        : Response.json(hits);
    }),
  );

  return { client, reads, updates, stagedReads, stagedUpdates };
}

type ChargeOverrides = {
  amount_refunded?: number;
  currency?: string;
  livemode?: boolean;
  refunds?: {
    object: "list";
    has_more: boolean;
    data: { id: string; object: "refund" }[];
  };
};

function providerRefund(input: {
  id: string;
  object?: "refund";
  status: "succeeded" | "failed" | "canceled" | null;
  charge?: string | Stripe.Charge;
  failure_reason?: string;
  amount?: number;
  currency?: string;
}) {
  return {
    object: "refund",
    amount: 5000,
    balance_transaction: null,
    charge: null,
    created: 0,
    currency: "usd",
    metadata: null,
    payment_intent: null,
    reason: null,
    receipt_number: null,
    source_transfer_reversal: null,
    transfer_reversal: null,
    ...input,
  } satisfies Stripe.Refund;
}

function charge(paymentIntent: string, over: ChargeOverrides = {}) {
  const amountRefunded = over.amount_refunded ?? 5000;

  const result = {
    id: "ch_1",
    object: "charge",
    amount: 5000,
    amount_captured: 5000,
    amount_refunded: amountRefunded,
    application: null,
    application_fee: null,
    application_fee_amount: null,
    balance_transaction: null,
    billing_details: {
      address: null,
      email: null,
      name: null,
      phone: null,
      tax_id: null,
    },
    calculated_statement_descriptor: null,
    captured: true,
    created: 0,
    currency: over.currency ?? "usd",
    customer: null,
    description: null,
    disputed: false,
    failure_balance_transaction: null,
    failure_code: null,
    failure_message: null,
    fraud_details: null,
    livemode: over.livemode ?? false,
    metadata: {},
    on_behalf_of: null,
    outcome: null,
    paid: true,
    payment_intent: paymentIntent,
    payment_method: null,
    payment_method_details: null,
    receipt_email: null,
    receipt_number: null,
    receipt_url: null,
    refunded: amountRefunded === 5000,
    review: null,
    shipping: null,
    source: null,
    source_transfer: null,
    statement_descriptor: null,
    statement_descriptor_suffix: null,
    status: "succeeded",
    transfer_data: null,
    transfer_group: null,
  } satisfies Stripe.Charge;

  if ("refunds" in over && over.refunds === undefined) {
    return result;
  }

  const embedded = over.refunds ?? {
    object: "list",
    has_more: false,
    data: [{ id: "re_1", object: "refund" }],
  };

  return {
    ...result,
    refunds: {
      ...embedded,
      url: "/v1/charges/ch_1/refunds",
      data: embedded.data.map((refund) =>
        providerRefund({ ...refund, status: null }),
      ),
    },
  } satisfies Stripe.Charge;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.converge.mockResolvedValue({ converged: true });
});

afterEach(() => {
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

describe("AL-2681 part C-2b, record 955: a refunded charge is applied only to the asking organization's own legacy gift", () => {
  it("matches the asking organization's gift, never another organization's with the same payment, and scopes the write too", async () => {
    const db = donationsDb();

    const outcome = await applyRefundedChargeToDonation(
      db.client,
      charge("pi_shared"),
      { tenantId: TENANT_B },
    );

    expect(outcome).toMatchObject({
      action: "charge_refunded",
      donationId: "don_b",
      tenantId: TENANT_B,
      mutated: true,
    });
    expect(db.reads).toEqual([
      {
        stripe_payment_intent_id: "pi_shared",
        tenant_id: TENANT_B,
        intake_format: "legacy_header",
      },
    ]);
    expect(db.updates).toHaveLength(1);
    const update1 = db.updates[0];
    assert.isDefined(update1);
    expect(update1.filters).toEqual({
      id: "don_b",
      tenant_id: TENANT_B,
    });
    expect(db.stagedReads).toHaveBeenCalledWith(
      expect.objectContaining({ donationId: "don_b", tenantId: TENANT_B }),
    );
  });

  it("does not match another organization's gift even when it is the only one with that payment", async () => {
    const db = donationsDb();

    const outcome = await applyRefundedChargeToDonation(
      db.client,
      charge("pi_b_only"),
      { tenantId: TENANT_A },
    );

    expect(outcome).toMatchObject({
      action: "charge_refund_not_matched",
      handled: true,
    });
    expect(db.updates).toEqual([]);
    expect(db.stagedReads).not.toHaveBeenCalled();
  });

  it("never matches a line-based gift, which belongs to the new intake", async () => {
    const db = donationsDb();

    const outcome = await applyRefundedChargeToDonation(
      db.client,
      charge("pi_line"),
      { tenantId: TENANT_A },
    );

    expect(outcome).toMatchObject({ action: "charge_refund_not_matched" });
    expect(db.updates).toEqual([]);
  });

  it("converges a full refund absolutely: refund amount, status and the refund ids", async () => {
    const db = donationsDb();
    await applyRefundedChargeToDonation(db.client, charge("pi_shared"), {
      tenantId: TENANT_A,
    });
    const update2 = db.updates[0];
    assert.isDefined(update2);
    const refundTime: unknown = expect.any(String);

    expect(update2.values).toMatchObject({
      refund_amount: 5000,
      refunded_at: refundTime,
      status: "refunded",
      stripe_charge_id: "ch_1",
      stripe_refund_ids: ["re_1"],
    });
  });

  it("unions the reported refund ids with the stored ones, and keeps the stored ones when the charge omits its list", async () => {
    const union = donationsDb();
    await applyRefundedChargeToDonation(
      union.client,
      charge("pi_kept", {
        refunds: {
          object: "list",
          has_more: false,
          data: [
            { id: "re_existing", object: "refund" },
            { id: "re_new", object: "refund" },
          ],
        },
      }),
      { tenantId: TENANT_A, knownRefundIds: ["re_known"] },
    );
    const update3 = union.updates[0];
    assert.isDefined(update3);
    expect(update3.values.stripe_refund_ids).toEqual([
      "re_existing",
      "re_new",
      "re_known",
    ]);

    const partial = donationsDb();
    await applyRefundedChargeToDonation(
      partial.client,
      charge("pi_kept", { amount_refunded: 2000, refunds: undefined }),
      { tenantId: TENANT_A },
    );
    const update4 = partial.updates[0];
    assert.isDefined(update4);
    expect(update4.values).toMatchObject({
      refund_amount: 2000,
      status: "completed",
      stripe_refund_ids: ["re_existing"],
    });
  });
});

describe("AL-2681 part C-2b: refund reconciliation lives with the refund helpers, not the retired webhook", () => {
  const pending: ContributionRefundAttempt = {
    id: "attempt-1",
    state: "finalized",
    idempotencyKey: "key-1",
    requestedAmount: 5000,
    providerReferenceId: "re_1",
    correctionId: null,
    claimedAt: "2026-12-01T00:00:00Z",
    createdAt: "2026-12-01T00:00:00Z",
    finalizedAt: "2026-12-01T00:01:00Z",
    updatedAt: "2026-12-01T00:01:00Z",
    tenantId: TENANT_B,
    donationId: "don_b",
    providerOutcome: {
      provider: "stripe",
      status: "pending",
      referenceId: "re_1",
    },
  };

  it.each(["pending", "aged"])(
    "uses only the owning account's existing client for %s recovery",
    async (kind) => {
      const db = donationsDb();

      const attempt = {
        ...pending,
        state: "claimed" as const,
        idempotencyKey: "claimed",
        requestedAmount: 1000,
        correctionId: null,
        providerOutcome: null,
        providerReferenceId: "re_a",
        finalizedAt: null,
        claimedAt: "2026-12-01T00:00:00Z",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      };

      h.loadAttempt.mockResolvedValue(pending);
      h.finalizeAttempt.mockResolvedValue({
        applied: true,
        attempt,
        reason: "finalized",
      });

      const a = {
        id: "re_a",
        charge: "ch_1",
        amount: 2000,
        currency: "usd",
        status: "succeeded",
      };

      const b = { ...a, id: "re_b", amount: 1000 };

      const refund = providerRefund({
        ...a,
        status: "succeeded",
        charge: charge("pi_shared", {
          amount_refunded: 3000,
          currency: "usd",
          livemode: false,
          refunds: undefined,
        }),
      });

      const stripe = {
        charges: { retrieve: vi.fn() },
        refunds: {
          retrieve: vi.fn().mockResolvedValue(refund),
          list: vi.fn().mockResolvedValue({ has_more: false, data: [a, b] }),
        },
      };

      await (kind === "pending"
        ? reconcileStripeRefundLifecycle({
            supabaseAdmin: db.client,
            tenantId: TENANT_B,
            stripe,
            refund,
          })
        : reconcileAgedClaimedContributionRefundAttempt({
            supabaseAdmin: db.client,
            attempt,
            stripe,
          }));

      expect(stripe.refunds.list).toHaveBeenCalledOnce();
      expect(db.updates).toMatchObject([
        {
          filters: { tenant_id: TENANT_B, id: "don_b" },
          values: { stripe_refund_ids: ["re_a", "re_b"], refund_amount: 3000 },
        },
      ]);
    },
  );

  it("converges a succeeded provider refund onto the owning organization's gift only", async () => {
    h.loadAttempt.mockResolvedValue(pending);
    const retrieve = vi.fn().mockResolvedValue(charge("pi_shared"));
    const db = donationsDb();

    const outcome = await reconcileStripeRefundLifecycle({
      stripe: {
        charges: { retrieve },
        refunds: {
          retrieve: async () => {
            throw new Error("Already supplied the provider refund");
          },
        },
      },
      supabaseAdmin: db.client,
      tenantId: TENANT_B,
      refund: providerRefund({
        id: "re_1",
        object: "refund",
        status: "succeeded",
        charge: "ch_1",
      }),
    });

    expect(outcome).toMatchObject({
      action: "refund_succeeded",
      donationId: "don_b",
      providerRefundId: "re_1",
    });
    expect(db.updates.map((u) => u.filters)).toEqual([
      { id: "don_b", tenant_id: TENANT_B },
    ]);
    expect(h.converge).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: pending,
        providerOutcome: {
          provider: "stripe",
          status: "succeeded",
          referenceId: "re_1",
        },
      }),
    );
    expect(retrieve).toHaveBeenCalledWith("ch_1");
  });

  it("AL-2681 part C-2b fix round F3: a succeeded refund whose expanded charge lists no refunds still records its own id on the gift", async () => {
    h.loadAttempt.mockResolvedValue({
      ...pending,
      providerReferenceId: "re_9",
      providerOutcome: {
        provider: "stripe",
        status: "pending",
        referenceId: "re_9",
      },
    });
    const db = donationsDb();
    await reconcileStripeRefundLifecycle({
      supabaseAdmin: db.client,
      tenantId: TENANT_B,
      refund: providerRefund({
        id: "re_9",
        object: "refund",
        status: "succeeded",
        charge: charge("pi_shared", { refunds: undefined }),
      }),
    });
    expect(db.updates).toHaveLength(1);
    expect(db.updates[0]?.values.stripe_refund_ids).toEqual(["re_9"]);
  });

  it("converges a known provider success as a local failure when no gift matches in the owning organization", async () => {
    h.loadAttempt.mockResolvedValue({
      ...pending,
      tenantId: TENANT_A,
      donationId: "don_a",
    });
    const db = donationsDb();
    await expect(
      reconcileStripeRefundLifecycle({
        supabaseAdmin: db.client,
        tenantId: TENANT_A,
        refund: providerRefund({
          id: "re_1",
          object: "refund",
          status: "succeeded",
          charge: charge("pi_b_only"),
        }),
      }),
    ).resolves.toMatchObject({
      action: "refund_local_update_failed",
      donationId: "don_a",
    });
    expect(db.updates).toEqual([]);

    const unmatchedRefund: unknown = expect.objectContaining({
      status: "local_update_failed",
      referenceId: "re_1",
    });

    expect(h.converge).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerOutcome: unmatchedRefund,
      }),
    );
  });

  it("keeps the pending attempt when the provider returns no settlement status", async () => {
    h.loadAttempt.mockResolvedValue(pending);
    await expect(
      reconcileStripeRefundLifecycle({
        supabaseAdmin: donationsDb().client,
        tenantId: TENANT_B,
        refund: providerRefund({ id: "re_1", status: null }),
      }),
    ).resolves.toMatchObject({ action: "refund_pending" });
    expect(h.converge).not.toHaveBeenCalled();
  });

  it("converges a failed provider refund through the pending correction lifecycle", async () => {
    h.loadAttempt.mockResolvedValue(pending);

    const unexpectedRead = vi.fn(async () => {
      throw new Error("A failed refund must not read or write a gift");
    });

    const supabaseAdmin = createFakeSupabaseClient(
      checkedFetch(unexpectedRead),
    );

    const outcome = await reconcileStripeRefundLifecycle({
      supabaseAdmin,
      tenantId: TENANT_B,
      refund: providerRefund({
        id: "re_1",
        object: "refund",
        status: "failed",
        failure_reason: "lost_or_stolen_card",
      }),
    });

    expect(h.loadAttempt).toHaveBeenCalledWith({
      supabaseAdmin,
      tenantId: TENANT_B,
      providerReferenceId: "re_1",
    });

    expect(unexpectedRead).not.toHaveBeenCalled();

    const failedRefund: unknown = expect.objectContaining({
      provider: "stripe",
      referenceId: "re_1",
      status: "failed",
      errorCode: "lost_or_stolen_card",
    });

    expect(h.converge).toHaveBeenCalledWith(
      expect.objectContaining({
        providerOutcome: failedRefund,
      }),
    );
    expect(outcome).toMatchObject({
      action: "refund_failed",
      donationId: "don_b",
      providerRefundId: "re_1",
    });
  });

  it("K3: reconciles a requires_action refund that Stripe later cancels instead of treating it as already reconciled", async () => {
    const requiresActionAttempt: ContributionRefundAttempt = {
      ...pending,
      providerReferenceId: "re_action_1",
      correctionId: null,
      providerOutcome: {
        provider: "stripe",
        status: "requires_action",
        referenceId: "re_action_1",
      },
    };

    h.loadAttempt.mockResolvedValue(requiresActionAttempt);

    const unexpectedRead = vi.fn(async () => {
      throw new Error("A failed refund must not read or write a gift");
    });

    const supabaseAdmin = createFakeSupabaseClient(
      checkedFetch(unexpectedRead),
    );

    const outcome = await reconcileStripeRefundLifecycle({
      supabaseAdmin,
      tenantId: TENANT_B,
      refund: providerRefund({
        id: "re_action_1",
        object: "refund",
        status: "canceled",
      }),
    });

    expect(unexpectedRead).not.toHaveBeenCalled();

    const canceledRefund: unknown = expect.objectContaining({
      provider: "stripe",
      referenceId: "re_action_1",
      status: "canceled",
    });

    expect(h.converge).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: requiresActionAttempt,
        providerOutcome: canceledRefund,
      }),
    );
    expect(outcome).toMatchObject({
      action: "refund_canceled",
      donationId: "don_b",
      providerRefundId: "re_action_1",
    });
  });

  it.each([
    ["StripeInvalidRequestError", 400, "charge_disputed", false],
    ["StripeInvalidRequestError", 404, "resource_missing", false],
    ["StripeAuthenticationError", 401, "invalid_api_key", false],
    ["StripePermissionError", 403, "permission_denied", false],
    ["StripeRateLimitError", 429, "rate_limit", true],
    ["StripeInvalidRequestError", 408, "request_timeout", true],
    ["StripeIdempotencyError", 409, "idempotency_key_in_use", true],
    ["StripeIdempotencyError", 400, "idempotency_error", true],
    ["StripeConnectionError", undefined, "connection", true],
    ["StripeAPIError", 424, "external_dependency_failed", true],
    ["StripeAPIError", 503, "unavailable", true],
  ] as const)(
    "classifies %s %s (%s) when create responds",
    (type, statusCode, code, ambiguous) => {
      expect(
        describeStripeRefundError({ type, statusCode, code }),
      ).toMatchObject({ errorCode: code, ambiguous });
    },
  );

  it.each([
    ["60-second dispatch window", 60_000, 60_000],
    ["23-hour holder cutoff", 23 * 3_600_000, 0],
  ] as const)(
    "F5: %s refuses create at the boundary",
    async (_name, claimAge, tokenAge) => {
      const now = Date.parse("2026-12-02T12:00:00Z");
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      const create = vi.fn().mockResolvedValue({ id: "re_fixture" });

      const holder = {
        id: "attempt",
        tenantId: TENANT_A,
        donationId: "don_a",
        idempotencyKey: "guard",
        requestedAmount: 50,
        state: "claimed" as const,
        providerOutcome: null,
        providerReferenceId: null,
        correctionId: null,
        finalizedAt: null,
        createdAt: new Date(now - claimAge).toISOString(),
        claimedAt: new Date(now - claimAge).toISOString(),
        updatedAt: new Date(now - tokenAge).toISOString(),
      };

      try {
        await expect(
          submitRefundParameters({ create }, { amount: 50 }, holder),
        ).rejects.toThrow(/permission expired/);
        expect(create).not.toHaveBeenCalled();
        clock.mockReturnValue(now - 1);
        await submitRefundParameters({ create }, { amount: 50 }, holder);
        expect(create).toHaveBeenCalledOnce();
      } finally {
        clock.mockRestore();
      }
    },
  );

  it.each([
    {
      donationId: "missing",
      reason:
        "The original payment cannot be identified. Posting remains blocked.",
    },
    {
      donationId: "don_a",
      reason:
        "The provider has no refund that can be matched to this attempt. Finance must reconcile the original payment. Posting remains blocked.",
    },
  ])(
    "propagates a failed manual review write once for $donationId",
    async ({ donationId, reason }) => {
      const failure = new Error("review write failed");
      h.note.mockRejectedValueOnce(failure);

      const attempt = {
        id: "attempt-review",
        tenantId: TENANT_A,
        donationId,
        idempotencyKey: "key-review",
        requestedAmount: 5000,
        state: "claimed" as const,
        providerOutcome: null,
        providerReferenceId: null,
        correctionId: null,
        claimedAt: "2026-12-01T00:00:00.000Z",
        finalizedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };

      const db = donationsDb();

      await expect(
        reconcileAgedClaimedContributionRefundAttempt({
          supabaseAdmin: db.client,
          attempt,
          stripe: {
            refunds: {
              retrieve: vi.fn(),
              list: vi.fn().mockResolvedValue({ data: [], has_more: false }),
            },
            charges: { retrieve: vi.fn() },
          },
        }),
      ).rejects.toBe(failure);

      expect(h.note).toHaveBeenCalledExactlyOnceWith({
        supabaseAdmin: db.client,
        attempt,
        reason,
        needsPerson: true,
      });
    },
  );

  it("K2: a failed read proves nothing after retention, so the next scan can record the refund", async () => {
    const db = donationsDb();

    const attempt = {
      id: "attempt-aged-1",
      tenantId: TENANT_A,
      donationId: "don_a",
      idempotencyKey: "key-aged-1",
      requestedAmount: 5000,
      state: "claimed" as const,
      providerOutcome: null,
      providerReferenceId: null,
      correctionId: null,
      claimedAt: "2026-12-01T00:00:00.000Z",
      finalizedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };

    h.finalizeAttempt.mockResolvedValue({
      attempt: { ...attempt, state: "finalized" },
      applied: true,
      reason: "finalized",
    });

    const noRefundOutcome = await reconcileAgedClaimedContributionRefundAttempt(
      {
        supabaseAdmin: db.client,
        attempt,
        stripe: {
          refunds: {
            retrieve: vi.fn(),
            list: vi.fn().mockResolvedValue({ data: [], has_more: false }),
          },
          charges: { retrieve: vi.fn() },
        },
      },
    );

    expect(noRefundOutcome.action).toBe("refund_claim_needs_review");
    expect(h.finalizeAttempt).not.toHaveBeenCalled();

    expect(h.note).toHaveBeenCalledWith(
      expect.objectContaining({ needsPerson: true }),
    );
    h.release.mockResolvedValueOnce(true);
    const list = vi.fn().mockResolvedValue({ data: [], has_more: false });

    const create = vi
      .fn()
      .mockResolvedValue({ id: "re_replayed", status: "pending" });

    const stripe = {
      refunds: { list, create, retrieve: vi.fn() },
      charges: { retrieve: vi.fn() },
    };

    h.standing.mockResolvedValue(true);
    stripe.charges.retrieve.mockResolvedValue({
      id: "ch_frozen",
      amount_refunded: 1000,
    });

    const unsubmitted = {
      ...attempt,
      recoveryContext: { approvalId: "approval" },
    };

    const released = await reconcileAgedClaimedContributionRefundAttempt({
      supabaseAdmin: db.client,
      attempt: unsubmitted,
      stripe,
    });

    expect(released.action).toBe("refund_claim_expired_uncreated");
    expect(h.release).toHaveBeenCalledExactlyOnceWith({
      supabaseAdmin: db.client,
      attempt: unsubmitted,
      correctionRequestId: "approval",
    });
    h.release.mockClear();
    expect(create).not.toHaveBeenCalled();
    const now = new Date().toISOString();
    const parameters = { payment_intent: "pi_shared", amount: 5000 };

    const submitted = {
      ...attempt,
      claimedAt: now,
      updatedAt: now,
      recoveryContext: {
        approvalId: null,
        parameters,
        charge: { id: "ch_frozen", amountRefunded: 1000 },
      },
    };

    await reconcileAgedClaimedContributionRefundAttempt({
      supabaseAdmin: db.client,
      attempt: submitted,
      stripe,
    });
    expect(create).toHaveBeenCalledExactlyOnceWith(
      parameters,
      expect.objectContaining({
        idempotencyKey: "key-aged-1:refund",
        maxNetworkRetries: 0,
      }),
    );
    list.mockRejectedValueOnce(new Error("unreadable"));
    await reconcileAgedClaimedContributionRefundAttempt({
      supabaseAdmin: db.client,
      attempt: unsubmitted,
      stripe,
    });
    expect(h.release).not.toHaveBeenCalled();
    expect(h.note).toHaveBeenLastCalledWith(
      expect.objectContaining({ needsPerson: false }),
    );
    stripe.charges.retrieve.mockResolvedValueOnce({
      id: "ch_frozen",
      amount_refunded: 2000,
    });
    const amountReason: unknown = expect.stringMatching(/refunded amount/i);

    await expect(
      reconcileAgedClaimedContributionRefundAttempt({
        supabaseAdmin: db.client,
        attempt: submitted,
        stripe,
      }),
    ).resolves.toMatchObject({
      action: "refund_claim_needs_review",
      reason: amountReason,
    });
    h.standing.mockResolvedValueOnce(false);
    const decisionReason: unknown = expect.stringMatching(/decision/i);

    await expect(
      reconcileAgedClaimedContributionRefundAttempt({
        supabaseAdmin: db.client,
        attempt: submitted,
        stripe,
      }),
    ).resolves.toMatchObject({
      action: "refund_claim_needs_review",
      reason: decisionReason,
    });
    expect(create).toHaveBeenCalledOnce();

    const expired = {
      ...submitted,
      claimedAt: new Date(Date.now() - 24 * 3_600_000).toISOString(),
    };

    await reconcileAgedClaimedContributionRefundAttempt({
      supabaseAdmin: db.client,
      attempt: expired,
      stripe,
    });
    expect(create).toHaveBeenCalledOnce();

    h.finalizeAttempt.mockResolvedValue({
      attempt: { ...attempt, state: "finalized" },
      applied: true,
      reason: "finalized",
    });
    create.mockRejectedValueOnce({
      type: "StripeCardError",
      code: "expired_or_canceled_card",
      statusCode: 402,
      headers: {},
    });
    await expect(
      reconcileAgedClaimedContributionRefundAttempt({
        supabaseAdmin: db.client,
        attempt: submitted,
        stripe,
      }),
    ).resolves.toMatchObject({ action: "refund_failed" });

    const declinedPayment: unknown = expect.objectContaining({
      status: "failed",
      errorCode: "expired_or_canceled_card",
    });

    expect(h.finalizeAttempt).toHaveBeenLastCalledWith(
      expect.objectContaining({
        recovered: true,
        providerOutcome: declinedPayment,
      }),
    );
    db.stagedUpdates.mockReturnValueOnce(
      Response.json({ message: "local update failed" }, { status: 400 }),
    );
    list.mockResolvedValueOnce({
      has_more: false,
      data: [
        {
          id: "re_confirmed",
          status: "succeeded",
          metadata: { refund_attempt_id: attempt.id },
          charge: {
            id: "ch_frozen",
            payment_intent: "pi_shared",
            amount: 5000,
            amount_refunded: 5000,
          },
        },
      ],
    });
    await expect(
      reconcileAgedClaimedContributionRefundAttempt({
        supabaseAdmin: db.client,
        attempt: submitted,
        stripe,
      }),
    ).resolves.toMatchObject({ action: "refund_local_update_failed" });

    const pendingReconciliation: unknown = expect.objectContaining({
      status: "local_update_failed",
      referenceId: "re_confirmed",
    });

    expect(h.finalizeAttempt).toHaveBeenLastCalledWith(
      expect.objectContaining({
        recovered: true,
        providerOutcome: pendingReconciliation,
      }),
    );
    const createsBeforeOutage = create.mock.calls.length;
    list.mockRejectedValueOnce(new Error("provider read unavailable"));
    await reconcileAgedClaimedContributionRefundAttempt({
      supabaseAdmin: db.client,
      attempt: expired,
      stripe,
    });
    const providerReason: unknown = expect.stringMatching(/check again/i);

    expect(h.note).toHaveBeenLastCalledWith(
      expect.objectContaining({
        needsPerson: false,
        reason: providerReason,
      }),
    );
    list.mockResolvedValueOnce({
      has_more: false,
      data: [
        {
          id: "re_after_outage",
          status: "pending",
          metadata: { refund_attempt_id: expired.id },
        },
      ],
    });
    await expect(
      reconcileAgedClaimedContributionRefundAttempt({
        supabaseAdmin: db.client,
        attempt: expired,
        stripe,
      }),
    ).resolves.toMatchObject({
      action: "refund_pending",
      providerRefundId: "re_after_outage",
    });

    const confirmedRefund: unknown = expect.objectContaining({
      referenceId: "re_after_outage",
    });

    expect(h.finalizeAttempt).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attempt: expired,
        providerOutcome: confirmedRefund,
      }),
    );
    expect(create).toHaveBeenCalledTimes(createsBeforeOutage);

    const legacyStripe = {
      refunds: {
        list: vi.fn().mockResolvedValue({
          data: [{ id: "re_legacy", metadata: {} }],
          has_more: false,
        }),
        retrieve: vi
          .fn()
          .mockResolvedValue({ id: "re_legacy", status: "pending" }),
      },
      charges: { retrieve: vi.fn() },
      events: {
        list: vi.fn().mockResolvedValue({
          has_more: false,
          data: [
            {
              type: "refund.created",
              request: { idempotency_key: "key-aged-1:refund" },
              data: { object: { id: "re_legacy" } },
            },
          ],
        }),
      },
    };

    await expect(
      reconcileAgedClaimedContributionRefundAttempt({
        supabaseAdmin: db.client,
        attempt,
        stripe: legacyStripe,
      }),
    ).resolves.toMatchObject({ providerRefundId: "re_legacy" });
    expect(legacyStripe.refunds.retrieve).toHaveBeenCalledWith("re_legacy", {
      expand: ["charge"],
    });

    const foundRefundOutcome =
      await reconcileAgedClaimedContributionRefundAttempt({
        supabaseAdmin: db.client,
        attempt,
        stripe: {
          refunds: {
            retrieve: vi.fn(),
            list: vi.fn().mockResolvedValue({
              data: [
                {
                  id: "re_found_1",
                  object: "refund",
                  status: "pending",
                  metadata: { refund_attempt_id: attempt.id },
                },
              ],
              has_more: false,
            }),
          },
          charges: { retrieve: vi.fn() },
        },
      });

    expect(foundRefundOutcome).toMatchObject({
      action: "refund_pending",
      providerRefundId: "re_found_1",
    });

    const recoveredRefund: unknown = expect.objectContaining({
      status: "pending",
      referenceId: "re_found_1",
    });

    expect(h.finalizeAttempt).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attempt,
        providerOutcome: recoveredRefund,
      }),
    );
  });
});
