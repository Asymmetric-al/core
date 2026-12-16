import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sweepAgedPendingContributionRefunds } from "../../../../../packages/api/src/admin/contribution-operations/pending-refund-sweep";
import { toApiHttpError } from "../../../../../packages/api/src/shared/http-errors";
import {
  adoptLegacyRefundForReview,
  advanceContributionRefundAttempt,
  convergePendingContributionRefundWorkflow,
  finalizeContributionRefundAttempt,
  isContributionRefundReplayCurrent,
  listLegacyRefundsForReview,
  loadContributionRefundAttempt,
  loadContributionRefundAttemptByProviderReference,
  noteContributionRefundRecovery,
  releaseContributionRefundClaim,
} from "../../../../../packages/api/src/admin/contribution-operations/store";

import type { ContributionRefundAttempt } from "../../../../../packages/api/src/admin/contribution-operations/store";
import type { Database, Json, Tables } from "@asym/database/types";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const DONATION = "00000000-0000-4000-8000-0000000000d1";
const ATTEMPT = "00000000-0000-4000-8000-0000000000f1";
const APPROVAL = "00000000-0000-4000-8000-0000000000e1";
const EXECUTION = "00000000-0000-4000-8000-0000000000e2";
const KEY = "contribution-action/tenant/donation/refund/key-1";
const CLAIMED_AT = "2026-12-10T10:00:00.000Z";
const UPDATED_AT = "2026-12-10T10:05:00.000Z";
const TABLE = "/rest/v1/contribution_refund_attempts";
const MARKED_AT = "2026-12-10T10:07:00.000Z";

const LEGACY_REASON =
  "Legacy refund requires staff reconciliation against the original payment. Do not resend.";

interface Wire {
  method: string;
  path: string;
  query: [string, string][];
  body: unknown;
}

interface Reply {
  status: number;
  body: unknown;
}

const rows = (body: unknown): Reply => ({ status: 200, body });

const refused = (code: string, message: string): Reply => ({
  status: 400,
  body: { code, message, details: null, hint: null },
});

function wireClient(reply: (wire: Wire) => Reply) {
  const requests: Wire[] = [];

  const client = createClient<Database>(
    "http://127.0.0.1:54321",
    "service-role-fixture",
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : input);
          const text = await new Response(init?.body).text();

          const wire: Wire = {
            method: init?.method ?? "GET",
            path: url.pathname,
            query: [...url.searchParams],
            body: text === "" ? undefined : JSON.parse(text),
          };

          requests.push(wire);
          const answer = reply(wire);

          return new Response(
            answer.body === undefined ? "" : JSON.stringify(answer.body),
            {
              status: answer.status,
              headers: { "content-type": "application/json" },
            },
          );
        },
      },
    },
  );

  return { client, requests };
}

type RefundParameters = NonNullable<
  Parameters<typeof advanceContributionRefundAttempt>[0]["parameters"]
>;

type StoredColumn =
  | keyof Tables<"contribution_refund_attempts">
  | "applied"
  | "reason";

const refundParameters: RefundParameters = {
  payment_intent: "pi_1",
  amount: 5000,
  reason: "requested_by_customer",
  metadata: { refund_attempt_id: ATTEMPT, refund_idempotency_key: KEY },
  reverse_transfer: false,
};

const recoveryContext = {
  approvalId: APPROVAL,
  executionAuditId: EXECUTION,
  parameters: refundParameters,
  charge: { id: "ch_1", amountRefunded: 0 },
  reviewNote: { by: "automation", tags: ["first"] },
};

function storedRow(overrides: Partial<Record<StoredColumn, Json>> = {}) {
  return {
    id: ATTEMPT,
    tenant_id: TENANT,
    donation_id: DONATION,
    idempotency_key: KEY,
    requested_amount: 5000,
    state: "claimed",
    provider_outcome: null,
    recovery_context: recoveryContext,
    provider_reference_id: null,
    correction_id: null,
    claimed_at: CLAIMED_AT,
    finalized_at: null,
    created_at: CLAIMED_AT,
    updated_at: UPDATED_AT,
    ...overrides,
  };
}

const mappedAttempt: ContributionRefundAttempt = {
  id: ATTEMPT,
  tenantId: TENANT,
  donationId: DONATION,
  idempotencyKey: KEY,
  requestedAmount: 5000,
  state: "claimed",
  providerOutcome: null,
  recoveryContext,
  providerReferenceId: null,
  correctionId: null,
  claimedAt: CLAIMED_AT,
  finalizedAt: null,
  createdAt: CLAIMED_AT,
  updatedAt: UPDATED_AT,
};

const load = (
  client: ReturnType<typeof wireClient>["client"],
  overrides: { donationId?: string; requestedAmount?: number } = {},
) =>
  loadContributionRefundAttempt({
    supabaseAdmin: client,
    tenantId: TENANT,
    idempotencyKey: KEY,
    donationId: overrides.donationId ?? DONATION,
    requestedAmount: overrides.requestedAmount ?? 5000,
  });

describe("contribution_refund_attempts reads on the service client", () => {
  it("reads one attempt by tenant and idempotency key and maps every column, the whole recovery context included", async () => {
    const { client, requests } = wireClient(() => rows([storedRow()]));

    await expect(load(client)).resolves.toStrictEqual(mappedAttempt);
    expect(requests).toStrictEqual([
      {
        method: "GET",
        path: TABLE,
        query: [
          ["select", "*"],
          ["tenant_id", `eq.${TENANT}`],
          ["idempotency_key", `eq.${KEY}`],
        ],
        body: undefined,
      },
    ]);
  });

  it("answers no attempt when nothing matches, and refuses one for another gift or amount", async () => {
    await expect(load(wireClient(() => rows([])).client)).resolves.toBeNull();

    const zero = wireClient(() => rows([storedRow({ requested_amount: 0 })]));

    await expect(
      load(zero.client, { requestedAmount: 0 }),
    ).resolves.toMatchObject({ requestedAmount: 0 });
    await expect(load(zero.client)).rejects.toMatchObject({
      status: 409,
      message:
        "This idempotency key is already assigned to another refund request.",
    });

    const negative = wireClient(() =>
      rows([storedRow({ requested_amount: -5000 })]),
    );

    await expect(
      load(negative.client, { requestedAmount: -5000 }),
    ).resolves.toMatchObject({ requestedAmount: -5000 });

    await expect(
      load(wireClient(() => rows([storedRow()])).client, {
        donationId: "00000000-0000-4000-8000-0000000000d2",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("fails a read the database refused, with its message", async () => {
    await expect(
      load(wireClient(() => refused("XX000", "boom")).client),
    ).rejects.toThrow("contribution_refund_attempt_load_failed: boom");
  });

  it.each([
    ["no recovery context", null, null],
    [
      "no approval field on an audit",
      { executionAuditId: EXECUTION },
      { executionAuditId: EXECUTION },
    ],
    ["an empty legacy context", {}, {}],
    [
      "zeroes and false flags",
      {
        needsPerson: false,
        charge: { id: "ch_0", amountRefunded: 0 },
        parameters: {
          amount: 0,
          reverse_transfer: false,
          metadata: { a: null, b: 0 },
        },
      },
      {
        needsPerson: false,
        charge: { id: "ch_0", amountRefunded: 0 },
        parameters: {
          amount: 0,
          reverse_transfer: false,
          metadata: { a: null, b: 0 },
        },
      },
    ],
    ["a legacy mark", { legacy: true }, { legacy: true }],
    ["a claim without an approval", { approvalId: null }, { approvalId: null }],
    [
      "a recorded review",
      { legacy: true, reason: "Check the charge.", needsPerson: true },
      { legacy: true, reason: "Check the charge.", needsPerson: true },
    ],
    [
      "parameters without a charge snapshot",
      { approvalId: APPROVAL, parameters: { charge: "ch_1" }, charge: null },
      { approvalId: APPROVAL, parameters: { charge: "ch_1" }, charge: null },
    ],
    [
      "a pending audit",
      { needsPerson: true, reason: LEGACY_REASON, auditPending: true },
      { needsPerson: true, reason: LEGACY_REASON, auditPending: true },
    ],
    [
      "parameters and a charge snapshot with fields the parser does not name",
      {
        approvalId: APPROVAL,
        parameters: {
          payment_intent: "pi_1",
          amount: 5000,
          payment_method_options: { kept: true },
        },
        charge: { id: "ch_1", amountRefunded: 0, currency: "usd" },
      },
      {
        approvalId: APPROVAL,
        parameters: {
          payment_intent: "pi_1",
          amount: 5000,
          payment_method_options: { kept: true },
        },
        charge: { id: "ch_1", amountRefunded: 0, currency: "usd" },
      },
    ],
  ])("keeps %s as stored", async (_label, stored, expected) => {
    const { client } = wireClient(() =>
      rows([storedRow({ recovery_context: stored })]),
    );

    const attempt = await load(client);

    expect(attempt?.recoveryContext).toStrictEqual(expected);
  });

  it("answers no recovery context for a row that carries none", async () => {
    const { recovery_context: _absent, ...withoutContext } = storedRow();
    const { client } = wireClient(() => rows([withoutContext]));

    await expect(load(client)).resolves.toMatchObject({
      recoveryContext: null,
    });
  });

  it.each([
    ["no outcome", null, null],
    ["a bare value", "succeeded", null],
    ["a list", [{ provider: "stripe", status: "succeeded" }], null],
    ["no status", { provider: "stripe" }, null],
    ["a blank status", { provider: "stripe", status: "   " }, null],
    ["an unknown provider", { provider: "paypal", status: "succeeded" }, null],
    ["a blank provider", { provider: " ", status: "succeeded" }, null],
    [
      "only a provider and status",
      { provider: "stripe", status: " pending " },
      { provider: "stripe", status: " pending " },
    ],
    [
      "optional fields of the wrong kind",
      {
        provider: "platform",
        status: "local_update_failed",
        referenceId: 5,
        errorCode: null,
        errorMessage: "Local update failed.",
        raw: { id: "re_1" },
      },
      {
        provider: "platform",
        status: "local_update_failed",
        referenceId: null,
        errorCode: null,
        errorMessage: "Local update failed.",
      },
    ],
  ])(
    "maps a stored provider outcome with %s as before",
    async (_label, stored, expected) => {
      const { client } = wireClient(() =>
        rows([storedRow({ state: "finalized", provider_outcome: stored })]),
      );

      const attempt = await load(client);

      expect(attempt?.providerOutcome).toStrictEqual(expected);
    },
  );

  it.each([
    ["a state outside claimed and finalized", { state: "pending" }],
    ["no state", { state: null }],
    ["a recovery context that is text", { recovery_context: "legacy" }],
    ["a recovery context that is a list", { recovery_context: [1] }],
    [
      "a review flag that is text",
      { recovery_context: { needsPerson: "yes" } },
    ],
    [
      "an approval id that is a number",
      { recovery_context: { approvalId: 7 } },
    ],
    [
      "a charge snapshot without its refunded amount",
      { recovery_context: { charge: { id: "ch_1" } } },
    ],
    [
      "parameters with a text amount",
      { recovery_context: { parameters: { amount: "5000" } } },
    ],
    [
      "parameters with a reason Stripe does not take",
      { recovery_context: { parameters: { reason: "because" } } },
    ],
    ["parameters that are text", { recovery_context: { parameters: "pi_1" } }],
  ])(
    "refuses a row with %s instead of passing it on",
    async (_label, override) => {
      const { client } = wireClient(() => rows([storedRow(override)]));

      await expect(load(client)).rejects.toThrow(
        "contribution_refund_attempt_row_invalid",
      );
    },
  );

  it.each([
    {
      problem: "invalid recovery context",
      row: storedRow({ recovery_context: { legacy: "yes" } }),
    },
    {
      problem: "no amount",
      row: { ...storedRow(), requested_amount: undefined },
    },
    { problem: "null amount", row: storedRow({ requested_amount: null }) },
    {
      problem: "text instead of cents",
      row: storedRow({ requested_amount: "not-a-number" }),
    },
    {
      problem: "numeric string instead of cents",
      row: storedRow({ requested_amount: "5000" }),
    },
    { problem: "fractional cents", row: storedRow({ requested_amount: 1.25 }) },
    {
      problem: "unsafe integer cents",
      row: storedRow({ requested_amount: Number.MAX_SAFE_INTEGER + 1 }),
    },
    {
      problem: "NaN on the wire",
      row: storedRow({ requested_amount: Number.NaN }),
    },
  ])(
    "classifies malformed server rows as internal errors for every individual refund reader ($problem)",
    async ({ row }) => {
      const { client } = wireClient(() => rows([row]));

      const operations = [
        () => load(client),
        () =>
          loadContributionRefundAttemptByProviderReference({
            supabaseAdmin: client,
            tenantId: TENANT,
            providerReferenceId: "re_1",
          }),
        () =>
          advanceContributionRefundAttempt({
            supabaseAdmin: client,
            attempt: mappedAttempt,
          }),
        () =>
          finalizeContributionRefundAttempt({
            supabaseAdmin: client,
            attempt: mappedAttempt,
            providerOutcome: { provider: "stripe", status: "pending" },
          }),
      ];

      for (const read of operations) {
        const failure = await read().catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(Error);
        expect(toApiHttpError(failure, "Internal error").status).toBe(500);
        expect(failure).toMatchObject({
          message: "contribution_refund_attempt_row_invalid",
        });
      }
    },
  );

  it("reads by provider reference within the tenant", async () => {
    const stored = storedRow({
      state: "finalized",
      provider_reference_id: "re_1",
      provider_outcome: {
        provider: "stripe",
        status: "pending",
        referenceId: "re_1",
      },
      finalized_at: UPDATED_AT,
    });

    const { client, requests } = wireClient(() => rows([stored]));

    await expect(
      loadContributionRefundAttemptByProviderReference({
        supabaseAdmin: client,
        tenantId: TENANT,
        providerReferenceId: "re_1",
      }),
    ).resolves.toStrictEqual({
      ...mappedAttempt,
      state: "finalized",
      providerReferenceId: "re_1",
      providerOutcome: {
        provider: "stripe",
        status: "pending",
        referenceId: "re_1",
      },
      finalizedAt: UPDATED_AT,
    });
    expect(requests.map(({ query }) => query)).toStrictEqual([
      [
        ["select", "*"],
        ["tenant_id", `eq.${TENANT}`],
        ["provider_reference_id", "eq.re_1"],
      ],
    ]);

    await expect(
      loadContributionRefundAttemptByProviderReference({
        supabaseAdmin: wireClient(() => rows([])).client,
        tenantId: TENANT,
        providerReferenceId: "re_1",
      }),
    ).resolves.toBeNull();
  });

  it("lists legacy refunds for review in id order after the cursor, and fails a refused read", async () => {
    const { client, requests } = wireClient(() =>
      rows([
        storedRow(),
        storedRow({ id: "00000000-0000-4000-8000-0000000000f2" }),
      ]),
    );

    const listed = await listLegacyRefundsForReview({
      supabaseAdmin: client,
      afterId: ATTEMPT,
      cutoff: "2026-12-07T00:00:00.000Z",
    });

    expect(listed).toStrictEqual([
      mappedAttempt,
      { ...mappedAttempt, id: "00000000-0000-4000-8000-0000000000f2" },
    ]);
    expect(requests[0]?.query).toStrictEqual([
      ["select", "*"],
      [
        "or",
        "(state.eq.claimed,and(state.eq.finalized,provider_outcome->>status.in.(pending,requires_action,unknown,local_update_failed)))",
      ],
      [
        "or",
        "(recovery_context->>needsPerson.is.null,recovery_context->>auditPending.eq.true)",
      ],
      ["updated_at", "lte.2026-12-07T00:00:00.000Z"],
      ["order", "id.asc"],
      ["limit", "25"],
      ["id", `gt.${ATTEMPT}`],
    ]);

    await expect(
      listLegacyRefundsForReview({
        supabaseAdmin: wireClient(() => rows([])).client,
        afterId: null,
        cutoff: "2026-12-07T00:00:00.000Z",
      }),
    ).resolves.toStrictEqual([]);

    await expect(
      listLegacyRefundsForReview({
        supabaseAdmin: wireClient(() => refused("XX000", "boom")).client,
        afterId: null,
        cutoff: "2026-12-07T00:00:00.000Z",
      }),
    ).rejects.toThrow("Could not read legacy refunds for review.");
  });
});

describe("contribution refund attempt commands on the service client", () => {
  it("advances an attempt with null parameters by default and maps the returned row", async () => {
    const { client, requests } = wireClient(() =>
      rows([storedRow({ updated_at: "2026-12-10T10:06:00.000Z" })]),
    );

    await expect(
      advanceContributionRefundAttempt({
        supabaseAdmin: client,
        attempt: mappedAttempt,
      }),
    ).resolves.toStrictEqual({
      ...mappedAttempt,
      updatedAt: "2026-12-10T10:06:00.000Z",
    });
    expect(requests).toStrictEqual([
      {
        method: "POST",
        path: "/rest/v1/rpc/advance_contribution_refund_attempt",
        query: [],
        body: {
          p_tenant_id: TENANT,
          p_attempt_id: ATTEMPT,
          p_expected_updated_at: UPDATED_AT,
          p_parameters: null,
          p_charge_snapshot: null,
        },
      },
    ]);
  });

  it("advances an attempt with its refund parameters and charge snapshot", async () => {
    const { client, requests } = wireClient(() => rows([]));

    await expect(
      advanceContributionRefundAttempt({
        supabaseAdmin: client,
        attempt: mappedAttempt,
        parameters: refundParameters,
        charge: { id: "ch_1", amountRefunded: 0 },
      }),
    ).resolves.toBeNull();
    expect(requests[0]?.body).toStrictEqual({
      p_tenant_id: TENANT,
      p_attempt_id: ATTEMPT,
      p_expected_updated_at: UPDATED_AT,
      p_parameters: refundParameters,
      p_charge_snapshot: { id: "ch_1", amountRefunded: 0 },
    });

    await expect(
      advanceContributionRefundAttempt({
        supabaseAdmin: wireClient(() => refused("42501", "not yours")).client,
        attempt: mappedAttempt,
      }),
    ).rejects.toThrow("not yours");
  });

  it("finalizes with the sanitized outcome and nulls for what it does not have, and reads the answer", async () => {
    const { client, requests } = wireClient(() =>
      rows([
        storedRow({
          state: "finalized",
          provider_outcome: { provider: "stripe", status: "failed" },
          finalized_at: UPDATED_AT,
          applied: true,
          reason: "claim_superseded",
        }),
      ]),
    );

    await expect(
      finalizeContributionRefundAttempt({
        supabaseAdmin: client,
        attempt: mappedAttempt,
        providerOutcome: {
          provider: "stripe",
          status: "failed",
          errorCode: "card_declined",
          errorMessage: "Your card was declined: 4242",
          raw: { secret: "kept out" },
        },
      }),
    ).resolves.toStrictEqual({
      attempt: {
        ...mappedAttempt,
        state: "finalized",
        providerOutcome: { provider: "stripe", status: "failed" },
        finalizedAt: UPDATED_AT,
      },
      applied: true,
      reason: "claim_superseded",
    });
    expect(requests).toStrictEqual([
      {
        method: "POST",
        path: "/rest/v1/rpc/finalize_contribution_refund_attempt_locked",
        query: [],
        body: {
          p_tenant_id: TENANT,
          p_idempotency_key: KEY,
          p_expected_updated_at: UPDATED_AT,
          p_provider_outcome: {
            provider: "stripe",
            status: "failed",
            errorCode: "card_declined",
            errorMessage:
              "Provider action failed. Check provider logs for details.",
          },
          p_recovered: false,
          p_holder_context: null,
          p_provider_reference_id: null,
        },
      },
    ]);
  });

  it("finalizes a recovered attempt with its holder and reference, and reads an unknown reason as finalized", async () => {
    const { client, requests } = wireClient(() =>
      rows([
        storedRow({
          state: "finalized",
          provider_reference_id: "re_1",
          applied: false,
          reason: "something_else",
        }),
      ]),
    );

    const result = await finalizeContributionRefundAttempt({
      supabaseAdmin: client,
      attempt: mappedAttempt,
      recovered: true,
      holderContext: {
        actorProfileId: null,
        sourceSurface: "automation",
        stagedGiftId: null,
        reason: "Recovered",
      },
      providerOutcome: {
        provider: "platform",
        status: "local_update_failed",
        referenceId: "re_1",
        errorMessage: "Local update failed.",
      },
    });

    expect(result).toMatchObject({ applied: false, reason: "finalized" });
    expect(requests[0]?.body).toStrictEqual({
      p_tenant_id: TENANT,
      p_idempotency_key: KEY,
      p_expected_updated_at: UPDATED_AT,
      p_provider_outcome: {
        provider: "platform",
        status: "local_update_failed",
        referenceId: "re_1",
        errorMessage: "Local update failed.",
      },
      p_recovered: true,
      p_holder_context: {
        actorProfileId: null,
        sourceSurface: "automation",
        stagedGiftId: null,
        reason: "Recovered",
      },
      p_provider_reference_id: "re_1",
    });
  });

  it("fails a finalize that answers no row or that the database refused", async () => {
    const outcome = { provider: "stripe" as const, status: "succeeded" };

    await expect(
      finalizeContributionRefundAttempt({
        supabaseAdmin: wireClient(() => rows([])).client,
        attempt: mappedAttempt,
        providerOutcome: outcome,
      }),
    ).rejects.toThrow(
      "contribution_refund_attempt_finalize_failed: missing row",
    );

    await expect(
      finalizeContributionRefundAttempt({
        supabaseAdmin: wireClient(() => refused("40001", "retry")).client,
        attempt: mappedAttempt,
        providerOutcome: outcome,
      }),
    ).rejects.toThrow("contribution_refund_attempt_finalize_failed: retry");
  });

  it("releases, notes and checks a claim with the attempt's own identity, and answers the database's boolean", async () => {
    const answers = [true, false];

    for (const answer of answers) {
      const { client, requests } = wireClient(() => rows(answer));

      await expect(
        releaseContributionRefundClaim({
          supabaseAdmin: client,
          attempt: mappedAttempt,
        }),
      ).resolves.toBe(answer);
      await expect(
        noteContributionRefundRecovery({
          supabaseAdmin: client,
          attempt: mappedAttempt,
          reason: "Check the charge.",
          needsPerson: false,
        }),
      ).resolves.toBe(answer);
      await expect(
        isContributionRefundReplayCurrent(client, mappedAttempt),
      ).resolves.toBe(answer);

      expect(requests.map(({ path, body }) => [path, body])).toStrictEqual([
        [
          "/rest/v1/rpc/release_contribution_refund_claim_locked",
          {
            p_tenant_id: TENANT,
            p_idempotency_key: KEY,
            p_expected_updated_at: UPDATED_AT,
            p_correction_request_id: null,
          },
        ],
        [
          "/rest/v1/rpc/note_contribution_refund_recovery",
          {
            p_tenant_id: TENANT,
            p_attempt_id: ATTEMPT,
            p_expected_updated_at: UPDATED_AT,
            p_reason: "Check the charge.",
            p_needs_person: false,
          },
        ],
        [
          "/rest/v1/rpc/contribution_refund_replay_current",
          {
            p_tenant_id: TENANT,
            p_attempt_id: ATTEMPT,
            p_expected_updated_at: UPDATED_AT,
          },
        ],
      ]);
    }

    const failing = wireClient(() => refused("XX000", "boom")).client;

    await expect(
      releaseContributionRefundClaim({
        supabaseAdmin: failing,
        attempt: mappedAttempt,
        correctionRequestId: APPROVAL,
      }),
    ).rejects.toThrow("contribution_refund_attempt_release_failed: boom");
    await expect(
      noteContributionRefundRecovery({
        supabaseAdmin: failing,
        attempt: mappedAttempt,
        reason: "r",
        needsPerson: true,
      }),
    ).rejects.toThrow("boom");
    await expect(
      isContributionRefundReplayCurrent(failing, mappedAttempt),
    ).rejects.toThrow("boom");
  });

  it.each([
    { answer: null },
    { answer: "true" },
    { answer: 1 },
    { answer: {} },
    { answer: [true] },
  ])("treats %j as no authority for a refund", async ({ answer }) => {
    const { client } = wireClient(() => rows(answer));
    const args = { supabaseAdmin: client, attempt: mappedAttempt };
    await expect(
      noteContributionRefundRecovery({
        ...args,
        reason: "Verify",
        needsPerson: true,
      }),
    ).resolves.toBe(false);
    await expect(releaseContributionRefundClaim(args)).resolves.toBe(false);
    await expect(
      isContributionRefundReplayCurrent(client, mappedAttempt),
    ).resolves.toBe(false);
    await expect(
      convergePendingContributionRefundWorkflow({
        supabaseAdmin: client,
        attempt: {
          ...mappedAttempt,
          state: "finalized",
          providerOutcome: { provider: "stripe", status: "pending" },
        },
        providerOutcome: { provider: "stripe", status: "succeeded" },
      }),
    ).resolves.toStrictEqual({ converged: false });

    const finalized = wireClient(() =>
      rows([storedRow({ applied: answer, reason: "finalized" })]),
    );

    await expect(
      finalizeContributionRefundAttempt({
        supabaseAdmin: finalized.client,
        attempt: mappedAttempt,
        providerOutcome: { provider: "stripe", status: "succeeded" },
      }),
    ).resolves.toMatchObject({ applied: false });
  });

  it("converges only a finalized pending attempt, naming its correction or null", async () => {
    const pending = {
      ...mappedAttempt,
      state: "finalized" as const,
      providerOutcome: { provider: "stripe" as const, status: "pending" },
    };

    const skipped = wireClient(() => rows(true));

    for (const attempt of [
      mappedAttempt,
      {
        ...pending,
        providerOutcome: { provider: "stripe" as const, status: "succeeded" },
      },
      { ...pending, providerOutcome: null },
    ]) {
      await expect(
        convergePendingContributionRefundWorkflow({
          supabaseAdmin: skipped.client,
          attempt,
          providerOutcome: { provider: "stripe", status: "succeeded" },
        }),
      ).resolves.toStrictEqual({ converged: false });
    }

    expect(skipped.requests).toStrictEqual([]);

    const { client, requests } = wireClient(() => rows(true));

    await expect(
      convergePendingContributionRefundWorkflow({
        supabaseAdmin: client,
        attempt: pending,
        providerOutcome: {
          provider: "stripe",
          status: "succeeded",
          referenceId: "re_1",
        },
      }),
    ).resolves.toStrictEqual({ converged: true });
    expect(requests[0]?.body).toStrictEqual({
      p_tenant_id: TENANT,
      p_attempt_id: ATTEMPT,
      p_provider_outcome: {
        provider: "stripe",
        status: "succeeded",
        referenceId: "re_1",
      },
      p_correction_id: null,
    });
  });
});

describe("legacy refund adoption round trip", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(MARKED_AT));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const legacyContext = { legacy: true, reviewNote: { by: "automation" } };

  const finalizedLegacy = storedRow({
    state: "finalized",
    provider_outcome: { provider: "stripe", status: "pending" },
    recovery_context: legacyContext,
    finalized_at: UPDATED_AT,
  });

  it("reports a missing final cursor and never reprocesses the first page", async () => {
    const page = Array.from({ length: 25 }, (_, index) =>
      storedRow({
        id:
          index === 24
            ? ""
            : `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        recovery_context: null,
      }),
    );

    const { client, requests } = wireClient((wire) =>
      rows(wire.path === TABLE ? page : true),
    );

    const result = await sweepAgedPendingContributionRefunds({
      supabaseAdmin: client,
      startAfter: null,
      maxPages: 2,
    });

    expect(result).toStrictEqual({
      scanned: 25,
      adopted: 24,
      failed: 1,
      scanFailed: true,
    });
    expect(requests.filter(({ path }) => path === TABLE)).toHaveLength(1);
    expect(requests.filter(({ path }) => path !== TABLE)).toHaveLength(24);
  });

  it.each([
    { name: "a number", finalId: 123, startAfter: null, reads: 1 },
    { name: "an object", finalId: {}, startAfter: null, reads: 1 },
    { name: "a wrapped null", finalId: null, startAfter: ATTEMPT, reads: 2 },
    {
      name: "a wrapped missing ID",
      finalId: undefined,
      startAfter: ATTEMPT,
      reads: 2,
    },
    { name: "a wrapped number", finalId: 123, startAfter: ATTEMPT, reads: 2 },
  ])(
    "reports a lost cursor for $name without dropping the last refund or issuing a bogus read",
    async ({ finalId, startAfter, reads }) => {
      const page = Array.from({ length: 24 }, (_, index) =>
        storedRow({
          id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
          recovery_context: null,
        }),
      );

      const { client, requests } = wireClient((wire) => {
        if (wire.path !== TABLE) {
          return rows(true);
        }

        return rows(
          wire.query.some(([key]) => key === "id")
            ? []
            : [
                ...page,
                { ...storedRow({ recovery_context: null }), id: finalId },
              ],
        );
      });

      await expect(
        sweepAgedPendingContributionRefunds({
          supabaseAdmin: client,
          startAfter,
          maxPages: 2,
        }),
      ).resolves.toStrictEqual({
        scanned: 25,
        adopted: 24,
        failed: 1,
        scanFailed: true,
      });
      expect(requests.filter(({ path }) => path === TABLE)).toHaveLength(reads);
      expect(requests.filter(({ path }) => path !== TABLE)).toHaveLength(24);
    },
  );

  it("counts invalid refunds individually and scans past an invalid last row into the next page", async () => {
    const page = Array.from({ length: 26 }, (_, index) =>
      storedRow({
        id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        recovery_context: index === 1 || index === 24 ? ["bad"] : null,
      }),
    );

    const { client, requests } = wireClient((wire) => {
      if (wire.path === TABLE) {
        return rows(
          wire.query.some(([key]) => key === "id")
            ? page.slice(25)
            : page.slice(0, 25),
        );
      }

      return rows(true);
    });

    const result = await sweepAgedPendingContributionRefunds({
      supabaseAdmin: client,
      startAfter: null,
      maxPages: 2,
    });

    expect(result).toStrictEqual({ scanned: 26, adopted: 24, failed: 2 });
    const reads = requests.filter(({ path }) => path === TABLE);
    expect(reads).toHaveLength(2);
    expect(reads[1]?.query).toContainEqual([
      "id",
      "gt.00000000-0000-4000-8000-000000000025",
    ]);
    expect(
      requests
        .filter(({ path }) => path !== TABLE)
        .map(({ path, body }) => [path, body]),
    ).toStrictEqual(
      page
        .filter((_, i) => i !== 1 && i !== 24)
        .map(({ id }) => [
          "/rest/v1/rpc/note_contribution_refund_recovery",
          {
            p_tenant_id: TENANT,
            p_attempt_id: id,
            p_expected_updated_at: UPDATED_AT,
            p_reason: LEGACY_REASON,
            p_needs_person: true,
          },
        ]),
    );
  });

  it.each([
    { context: null },
    { context: [1] },
    { context: "bad" },
    { context: {} },
    { context: { auditPending: "true" } },
  ])("never audits or overwrites a malformed mark %j", async ({ context }) => {
    const { client, requests } = wireClient(() =>
      rows([
        {
          id: ATTEMPT,
          tenant_id: TENANT,
          donation_id: DONATION,
          updated_at: MARKED_AT,
          recovery_context: context,
        },
      ]),
    );

    await expect(
      adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: {
          ...mappedAttempt,
          state: "finalized",
          recoveryContext: null,
        },
      }),
    ).rejects.toThrow("Could not preserve the legacy refund for review.");
    expect(requests.map(({ method, path }) => [method, path])).toStrictEqual([
      ["PATCH", TABLE],
    ]);
  });

  it("keeps every stored recovery key through the mark and the finish, and writes one audit event", async () => {
    const marked = {
      id: ATTEMPT,
      tenant_id: TENANT,
      donation_id: DONATION,
      updated_at: MARKED_AT,
      recovery_context: {
        ...legacyContext,
        needsPerson: true,
        reason: LEGACY_REASON,
        auditPending: true,
      },
    };

    let patches = 0;

    const { client, requests } = wireClient((wire) => {
      if (wire.method === "GET") {
        return rows([finalizedLegacy]);
      }

      if (wire.path === "/rest/v1/contribution_operation_audit_events") {
        return { status: 201, body: undefined };
      }

      patches += 1;

      return rows(patches === 1 ? [marked] : [{ id: ATTEMPT }]);
    });

    const attempt = await load(client);

    expect(attempt).not.toBeNull();

    if (attempt === null) {
      throw new Error("Missing finalized refund");
    }

    await expect(
      adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt,
      }),
    ).resolves.toBe(true);

    const [, mark, audit, finish] = requests;

    expect(mark).toStrictEqual({
      method: "PATCH",
      path: TABLE,
      query: [
        ["tenant_id", `eq.${TENANT}`],
        ["id", `eq.${ATTEMPT}`],
        ["state", "eq.finalized"],
        ["updated_at", `eq.${UPDATED_AT}`],
        [
          "provider_outcome->>status",
          "in.(pending,requires_action,unknown,local_update_failed)",
        ],
        ["recovery_context->>needsPerson", "is.null"],
        ["select", "id,tenant_id,donation_id,updated_at,recovery_context"],
      ],
      body: {
        recovery_context: {
          legacy: true,
          reviewNote: { by: "automation" },
          needsPerson: true,
          reason: LEGACY_REASON,
          auditPending: true,
        },
        updated_at: MARKED_AT,
      },
    });
    expect(audit).toMatchObject({
      method: "POST",
      path: "/rest/v1/contribution_operation_audit_events",
      body: {
        id: ATTEMPT,
        tenant_id: TENANT,
        donation_id: DONATION,
        reason: LEGACY_REASON,
        downstream_effects: {
          eventKind: "legacy_refund_review_handoff",
          refundAttemptId: ATTEMPT,
          needsPerson: true,
        },
      },
    });
    expect(finish).toStrictEqual({
      method: "PATCH",
      path: TABLE,
      query: [
        ["tenant_id", `eq.${TENANT}`],
        ["id", `eq.${ATTEMPT}`],
        ["updated_at", `eq.${MARKED_AT}`],
        ["select", "id"],
      ],
      body: {
        recovery_context: {
          legacy: true,
          reviewNote: { by: "automation" },
          needsPerson: true,
          reason: LEGACY_REASON,
        },
        updated_at: MARKED_AT,
      },
    });
    expect(requests).toHaveLength(4);
  });

  it("finishes a pending mark with the reason the mark recorded", async () => {
    const pendingAttempt: ContributionRefundAttempt = {
      ...mappedAttempt,
      state: "finalized",
      recoveryContext: {
        needsPerson: true,
        reason: "Recorded by the first sweep.",
        auditPending: true,
      },
    };

    const { client, requests } = wireClient((wire) =>
      wire.path === "/rest/v1/contribution_operation_audit_events"
        ? { status: 201, body: undefined }
        : rows([
            {
              id: ATTEMPT,
              tenant_id: TENANT,
              donation_id: DONATION,
              updated_at: UPDATED_AT,
              recovery_context: {
                needsPerson: true,
                reason: "Recorded by the first sweep.",
                auditPending: true,
              },
            },
          ]),
    );

    await expect(
      adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: pendingAttempt,
      }),
    ).resolves.toBe(true);

    const [, audit, finish] = requests;

    expect(audit?.body).toMatchObject({
      reason: "Recorded by the first sweep.",
    });
    expect(finish?.body).toStrictEqual({
      recovery_context: {
        needsPerson: true,
        reason: "Recorded by the first sweep.",
      },
      updated_at: MARKED_AT,
    });
  });

  it("finishes a pending mark with the default reason when the recorded one is not text", async () => {
    const pendingAttempt: ContributionRefundAttempt = {
      ...mappedAttempt,
      state: "finalized",
      recoveryContext: {
        approvalId: null,
        needsPerson: true,
        reason: LEGACY_REASON,
        auditPending: true,
      },
    };

    const { client, requests } = wireClient((wire) =>
      wire.path === "/rest/v1/contribution_operation_audit_events"
        ? { status: 201, body: undefined }
        : rows([
            {
              id: ATTEMPT,
              tenant_id: TENANT,
              donation_id: DONATION,
              updated_at: UPDATED_AT,
              recovery_context: {
                needsPerson: true,
                reason: 42,
                auditPending: true,
              },
            },
          ]),
    );

    await expect(
      adoptLegacyRefundForReview({
        supabaseAdmin: client,
        attempt: pendingAttempt,
      }),
    ).resolves.toBe(true);

    const [mark, audit, finish] = requests;

    expect(mark?.query).toContainEqual([
      "recovery_context->>auditPending",
      "eq.true",
    ]);
    expect(mark?.body).toStrictEqual({ updated_at: MARKED_AT });
    expect(audit?.body).toMatchObject({ reason: LEGACY_REASON });
    expect(finish?.body).toMatchObject({
      recovery_context: { needsPerson: true, reason: 42 },
    });
  });
});
