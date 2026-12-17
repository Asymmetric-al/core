import type { JsonObject } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { assert, describe, expect, it, vi } from "vitest";

import {
  convergePendingContributionRefundWorkflow,
  loadContributionRefundAttemptByProviderReference,
} from "../../../../../packages/api/src/admin/contribution-operations/store";
import { correctionStatusForProviderOutcome } from "../../../../../packages/api/src/admin/contribution-operations/types";
import { applyRefundedChargeToDonation } from "../../../../../packages/api/src/stripe/refunds";

import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import { z } from "zod";

const providerOutcome = z.record(z.string(), z.json());

const TENANT_ID = "tenant-1";
const DONATION_ID = "donation-1";
const IDEMPOTENCY_KEY = "contribution-action/tenant-1/donation-1/refund/key-1";

type Row = JsonObject;

type Charge = Parameters<typeof applyRefundedChargeToDonation>[1];

type RefundPage = NonNullable<Charge["refunds"]>;

type Refund = RefundPage["data"][number];

type Reader = NonNullable<
  Parameters<typeof applyRefundedChargeToDonation>[2]["stripe"]
>;

interface RecordedUpdate {
  table: string;
  patch: Row;
  filters: Row;
}

interface SupabaseStubOptions {
  donation: Row;
  stagedGift?: Row;
  donationUpdateError?: string | null;
  refundAttempts?: Row[];
  corrections?: Row[];
}

function donationRow(overrides: Row = {}) {
  return {
    id: DONATION_ID,
    tenant_id: TENANT_ID,
    donor_id: null,
    missionary_id: null,
    fund_id: null,
    amount: 5000,
    currency: "usd",
    status: "completed",
    stripe_payment_intent_id: "pi_1",
    stripe_charge_id: "ch_1",
    intake_format: "legacy_header",
    refund_amount: 0,
    refunded_at: null,
    pledge_id: null,
    gift_date: "2026-06-01",
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function readyToPostStagedGift() {
  return {
    id: "staged-gift-1",
    tenant_id: TENANT_ID,
    donation_id: DONATION_ID,
    amount: 5000,
    currency: "usd",
    intake_format: "legacy_header",
    status: "ready_to_post",
    metadata: {},
  };
}

function refundAttemptRow(overrides: Row = {}) {
  return {
    id: "refund-attempt-1",
    tenant_id: TENANT_ID,
    donation_id: DONATION_ID,
    idempotency_key: IDEMPOTENCY_KEY,
    requested_amount: 5000,
    state: "claimed",
    provider_outcome: null,
    provider_reference_id: null,
    correction_id: null,
    finalized_at: null,
    created_at: "2026-07-10T17:00:00.000Z",
    updated_at: "2026-07-10T17:00:00.000Z",
    ...overrides,
  };
}

function expandedCharge(overrides: Partial<Charge>): Charge {
  return {
    id: "ch_1",
    object: "charge",
    payment_intent: "pi_1",
    amount: 10_000,
    amount_captured: 10_000,
    amount_refunded: 5000,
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
    created: 1_780_272_000,
    currency: "usd",
    customer: null,
    description: null,
    disputed: false,
    failure_balance_transaction: null,
    failure_code: null,
    failure_message: null,
    fraud_details: null,
    livemode: false,
    metadata: {},
    on_behalf_of: null,
    outcome: null,
    paid: true,
    payment_method: null,
    payment_method_details: null,
    receipt_email: null,
    receipt_number: null,
    receipt_url: null,
    refunded: false,
    review: null,
    shipping: null,
    source: null,
    source_transfer: null,
    statement_descriptor: null,
    statement_descriptor_suffix: null,
    status: "succeeded",
    transfer_data: null,
    transfer_group: null,
    ...overrides,
  };
}

class TableQuery {
  private filters: Row = {};
  private patch: Row | null = null;
  private upsertPayload: Row | null = null;
  private ignoreDuplicates = false;

  private readonly table: string;
  private readonly rows: Row[];
  private readonly updates: RecordedUpdate[];
  private readonly updateError: string | null;

  constructor(
    table: string,
    rows: Row[],
    updates: RecordedUpdate[],
    updateError: string | null,
  ) {
    this.table = table;
    this.rows = rows;
    this.updates = updates;
    this.updateError = updateError;
  }

  update(patch: Row) {
    this.patch = patch;

    return this;
  }

  insert(row: Row) {
    this.rows.push(row);

    return Promise.resolve({ data: null, error: null });
  }

  upsert(payload: Row, options?: { ignoreDuplicates?: boolean }) {
    this.upsertPayload = payload;
    this.ignoreDuplicates = options?.ignoreDuplicates ?? false;

    return this;
  }

  where(column: string, value: string | null) {
    this.filters[column] = value;
  }

  private match(): Row[] {
    return this.rows.filter((row) =>
      Object.entries(this.filters).every(([key, value]) => {
        const jsonPath = /^(.+)->>(.+)$/.exec(key);

        if (!jsonPath) {
          return row[key] === value;
        }

        const [, column, field] = jsonPath;

        assert.isDefined(column);
        assert.isDefined(field);

        const jsonValue = row[column];

        return isRecord(jsonValue) && jsonValue[field] === value;
      }),
    );
  }

  result() {
    if (this.upsertPayload) {
      if (this.table === "staged_gift_audit_events") {
        if (!this.rows.some((row) => row.id === this.upsertPayload?.id)) {
          this.rows.push(this.upsertPayload);
        }

        return { data: null, error: null };
      }

      const existing = this.rows.find(
        (row) =>
          row.tenant_id === this.upsertPayload?.tenant_id &&
          row.idempotency_key === this.upsertPayload?.idempotency_key,
      );

      if (existing && this.ignoreDuplicates) {
        return { data: [], error: null };
      }

      const now = new Date().toISOString();

      const inserted = {
        id: `refund-attempt-${this.rows.length + 1}`,
        provider_outcome: null,
        provider_reference_id: null,
        finalized_at: null,
        created_at: now,
        updated_at: now,
        ...this.upsertPayload,
      };

      this.rows.push(inserted);

      return { data: [inserted], error: null };
    }

    if (this.patch) {
      if (this.updateError) {
        return { data: null, error: { message: this.updateError } };
      }

      const matchedRows = this.match();

      for (const row of matchedRows) {
        Object.assign(row, this.patch);
      }

      if (this.table === "donations") {
        this.updates.push({
          table: this.table,
          patch: this.patch,
          filters: this.filters,
        });
      }

      return { data: matchedRows, error: null };
    }

    return { data: this.match(), error: null };
  }
}

function createSupabaseStub(options: SupabaseStubOptions) {
  const updates: RecordedUpdate[] = [];
  const refundAttempts = options.refundAttempts ?? [];
  const corrections = options.corrections ?? [];
  const stagedGiftAuditEvents: Row[] = [];

  const tables = new Map<string, Row[]>(
    Object.entries({
      donations: [options.donation],
      staged_gifts: options.stagedGift ? [options.stagedGift] : [],
      staged_gift_audit_events: stagedGiftAuditEvents,
      contribution_corrections: corrections,
      contribution_refund_attempts: refundAttempts,
    }),
  );

  let claimTick = 0;
  const nextIso = () => new Date(Date.now() + ++claimTick).toISOString();

  function rpc(name: string, args: Row) {
    if (name === "converge_contribution_refund_attempt_locked") {
      const existing = refundAttempts.find(
        (row) =>
          row.tenant_id === args.p_tenant_id &&
          row.id === args.p_attempt_id &&
          row.state === "finalized",
      );

      const currentStatus = providerOutcome
        .nullish()
        .parse(existing?.provider_outcome)?.status;

      const nextOutcome = providerOutcome.parse(args.p_provider_outcome);

      if (
        !existing ||
        (currentStatus !== "pending" && currentStatus !== "requires_action")
      ) {
        return { data: false, error: null };
      }

      const corrId = args.p_correction_id ?? existing.correction_id;

      if (
        z.string().min(1).safeParse(corrId).success &&
        (nextOutcome.status === "succeeded" ||
          nextOutcome.status === "failed" ||
          nextOutcome.status === "canceled")
      ) {
        const corr = corrections.find(
          (c) => c.id === corrId && c.tenant_id === args.p_tenant_id,
        );

        const corrStatus =
          nextOutcome.status === "succeeded" ? "applied" : "failed";

        if (corr && corr.status === "pending") {
          const now = nextIso();
          corr.status = corrStatus;
          corr.provider_outcome = nextOutcome;
          corr.applied_at = corrStatus === "applied" ? now : null;
          corr.failed_at = corrStatus === "failed" ? now : null;
          corr.updated_at = now;
        }
      }

      existing.provider_outcome = nextOutcome;
      existing.updated_at = nextIso();

      return { data: true, error: null };
    }

    return { data: null, error: null };
  }

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const name = z.string().parse(pathname.split("/").at(-1));

    const values = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    if (pathname.includes("/rpc/")) {
      return Response.json(rpc(name, values).data);
    }

    const rows = tables.get(name);

    if (!rows) {
      throw new Error(`unexpected table ${name}`);
    }

    const query = new TableQuery(
      name,
      rows,
      updates,
      name === "donations" ? (options.donationUpdateError ?? null) : null,
    );

    const headers = new Headers(init?.headers);

    if (init?.method === "PATCH") {
      query.update(values);
    }

    if (init?.method === "POST") {
      const prefer = headers.get("prefer") ?? "";

      if (!prefer.includes("resolution=")) {
        await query.insert(values);

        return new Response(null, { status: 204 });
      }

      query.upsert(values, {
        ignoreDuplicates: prefer.includes("ignore-duplicates"),
      });
    }

    for (const [column, value] of searchParams) {
      if (value.startsWith("eq.")) {
        query.where(column, value.slice(3));
      }

      if (value === "is.null") {
        query.where(column, null);
      }
    }

    const { data, error } = query.result();

    if (error) {
      return Response.json(error, { status: 400 });
    }

    if (headers.get("accept") === "application/vnd.pgrst.object+json") {
      if (!data?.[0]) {
        return Response.json({ message: "not found" }, { status: 406 });
      }

      return Response.json(data[0]);
    }

    return Response.json(data);
  });

  return {
    client,
    updates,
    refundAttempts,
    corrections,
    stagedGiftAuditEvents,
  };
}

describe("webhook refund store convergence and provider status classification", () => {
  it.each([
    ["succeeded", "applied"],
    ["failed", "failed"],
  ] as const)(
    "converges a linked pending attempt to %s without leaving its correction pending",
    async (providerStatus, correctionStatus) => {
      const correctionId = "correction-1";

      const stub = createSupabaseStub({
        donation: donationRow(),
        corrections: [
          {
            id: correctionId,
            tenant_id: TENANT_ID,
            donation_id: DONATION_ID,
            status: "pending",
            applied_at: null,
            failed_at: null,
          },
        ],
        refundAttempts: [
          refundAttemptRow({
            state: "finalized",
            provider_reference_id: "re_pending_1",
            correction_id: correctionId,
            provider_outcome: {
              provider: "stripe",
              status: "pending",
              referenceId: "re_pending_1",
            },
            finalized_at: "2026-07-10T17:01:00.000Z",
          }),
        ],
      });

      const attempt = await loadContributionRefundAttemptByProviderReference({
        supabaseAdmin: stub.client,
        tenantId: TENANT_ID,
        providerReferenceId: "re_pending_1",
      });

      assert.isNotNull(attempt);

      const result = await convergePendingContributionRefundWorkflow({
        supabaseAdmin: stub.client,
        attempt,
        providerOutcome: {
          provider: "stripe",
          status: providerStatus,
          referenceId: "re_pending_1",
        },
      });

      expect(result).toEqual({ converged: true });
      const timestamp: unknown = expect.any(String);
      expect(stub.corrections[0]).toMatchObject({
        status: correctionStatus,
        applied_at: correctionStatus === "applied" ? timestamp : null,
        failed_at: correctionStatus === "failed" ? timestamp : null,
      });
      const refundAttempt = stub.refundAttempts[0];
      assert.isDefined(refundAttempt);
      expect(refundAttempt.provider_outcome).toMatchObject({
        status: providerStatus,
        referenceId: "re_pending_1",
      });
    },
  );

  it("keeps terminal attempt and correction state monotonic on duplicate events", async () => {
    const stub = createSupabaseStub({
      donation: donationRow(),
      corrections: [
        {
          id: "correction-1",
          tenant_id: TENANT_ID,
          donation_id: DONATION_ID,
          status: "applied",
          applied_at: "2026-07-10T17:02:00.000Z",
          failed_at: null,
        },
      ],
      refundAttempts: [
        refundAttemptRow({
          state: "finalized",
          provider_reference_id: "re_terminal_1",
          correction_id: "correction-1",
          provider_outcome: {
            provider: "stripe",
            status: "succeeded",
            referenceId: "re_terminal_1",
          },
          finalized_at: "2026-07-10T17:01:00.000Z",
        }),
      ],
    });

    const attempt = await loadContributionRefundAttemptByProviderReference({
      supabaseAdmin: stub.client,
      tenantId: TENANT_ID,
      providerReferenceId: "re_terminal_1",
    });

    assert.isNotNull(attempt);

    const result = await convergePendingContributionRefundWorkflow({
      supabaseAdmin: stub.client,
      attempt,
      providerOutcome: {
        provider: "stripe",
        status: "failed",
        referenceId: "re_terminal_1",
      },
    });

    expect(result).toEqual({ converged: false });
    const correction = stub.corrections[0];
    assert.isDefined(correction);
    expect(correction.status).toBe("applied");
    const refundAttempt1 = stub.refundAttempts[0];
    assert.isDefined(refundAttempt1);
    expect(refundAttempt1.provider_outcome).toMatchObject({
      status: "succeeded",
    });
  });

  it("classifies provider outcome statuses three ways", () => {
    expect(correctionStatusForProviderOutcome("pending")).toBe("pending");
    expect(correctionStatusForProviderOutcome("failed")).toBe("failed");
    expect(correctionStatusForProviderOutcome("local_update_failed")).toBe(
      "failed",
    );
    expect(correctionStatusForProviderOutcome("canceled")).toBe("failed");
    expect(correctionStatusForProviderOutcome("requires_action")).toBe(
      "failed",
    );
    expect(correctionStatusForProviderOutcome("succeeded")).toBe("applied");
    expect(correctionStatusForProviderOutcome("queued_for_replay")).toBe(
      "applied",
    );
    expect(correctionStatusForProviderOutcome(null)).toBe("applied");
  });
});

describe("legacy charge refund evidence", () => {
  const refund = (
    id: string,
    amount: number,
    status = "succeeded",
  ): Refund => ({
    object: "refund",
    balance_transaction: null,
    created: 1_780_272_100,
    metadata: {},
    payment_intent: "pi_1",
    reason: null,
    receipt_number: null,
    source_transfer_reversal: null,
    transfer_reversal: null,
    id,
    amount,
    status,
    charge: "ch_1",
    currency: "usd",
  });

  const a = refund("re_a", 6000);
  const b = refund("re_b", 1000);

  const page = (data: (typeof a)[], has_more: boolean): RefundPage => ({
    url: "/v1/refunds",
    data,
    has_more,
    object: "list",
  });

  const snapshot = (overrides: Partial<Charge> = {}) =>
    expandedCharge({
      amount: 10_000,
      amount_refunded: 7000,
      currency: "usd",
      livemode: false,
      refunds: page([a], true),
      ...overrides,
    });

  function setup() {
    const donation: Row = donationRow({ amount: 10_000 });
    const stagedGift = readyToPostStagedGift();
    const db = createSupabaseStub({ donation, stagedGift });

    const stripe = {
      refunds: { list: vi.fn<NonNullable<Reader["refunds"]["list"]>>() },
      charges: { retrieve: vi.fn<Reader["charges"]["retrieve"]>() },
    };

    const apply = (charge = snapshot(), tenantId = TENANT_ID) =>
      applyRefundedChargeToDonation(db.client, charge, {
        tenantId,
        stripe,
        knownRefundIds: [a.id],
      });

    return { apply, donation, stripe, db, stagedGift };
  }

  it("discards a partial enumeration if the next page fails", async () => {
    const { apply, donation, stripe } = setup();
    stripe.refunds.list
      .mockResolvedValueOnce(page([b], true))
      .mockRejectedValueOnce(new Error("unavailable"));
    await apply();
    expect(stripe.refunds.list).toHaveBeenCalledTimes(2);
    expect(donation).toMatchObject({
      refund_amount: 7000,
      stripe_refund_ids: [a.id],
    });
  });

  it.each([
    { id: "ch_other" },
    { payment_intent: "pi_other" },
    { currency: "eur" },
    { livemode: true },
  ])("rejects a changed charge identity on refresh %o", async (override) => {
    const { apply, donation, stripe } = setup();
    stripe.refunds.list.mockResolvedValue(page([a], false));
    stripe.charges.retrieve.mockResolvedValue(
      snapshot({ amount_refunded: 6000, ...override }),
    );
    await apply();
    expect(stripe.charges.retrieve).toHaveBeenCalledOnce();
    expect(stripe.refunds.list).toHaveBeenCalledOnce();
    expect(donation).toMatchObject({
      refund_amount: 7000,
      stripe_refund_ids: [a.id],
    });
  });

  it("restores a missing staged audit on replay without rewriting the donation", async () => {
    const { apply, db } = setup();
    const charge = snapshot({ refunds: page([a, b], false) });
    await apply(charge);
    const [audit] = db.stagedGiftAuditEvents.splice(0);
    await apply(charge);
    expect(db.stagedGiftAuditEvents).toEqual([audit]);
    expect(db.updates).toHaveLength(1);
  });

  it.each(["truncated", "absent"])(
    "reads every page of a %s list on the supplied client",
    async (kind) => {
      const { apply, donation, stripe } = setup();
      stripe.refunds.list
        .mockResolvedValueOnce(page([a], true))
        .mockResolvedValueOnce(page([b], false));
      await apply(
        kind === "absent" ? snapshot({ refunds: undefined }) : snapshot(),
      );
      expect(donation).toMatchObject({
        refund_amount: 7000,
        stripe_refund_ids: [a.id, b.id],
      });
      expect(stripe.refunds.list.mock.calls.map(([query]) => query)).toEqual([
        { charge: "ch_1", limit: 100 },
        { charge: "ch_1", limit: 100, starting_after: a.id },
      ]);
      expect(stripe.charges.retrieve).not.toHaveBeenCalled();
    },
  );

  it("uses a complete embedded list without another provider read or a second write or audit on replay", async () => {
    const { apply, donation, stripe, db, stagedGift } = setup();
    const charge = snapshot({ refunds: page([a, b], false) });
    await apply(charge);
    const original = structuredClone({ donation, stagedGift });
    await apply(charge);
    expect(donation.stripe_refund_ids).toEqual([a.id, b.id]);
    expect({ donation, stagedGift }).toEqual(original);
    expect(db.updates).toHaveLength(1);
    expect(db.stagedGiftAuditEvents).toHaveLength(1);
    expect(stripe.refunds.list).not.toHaveBeenCalled();
    expect(stripe.charges.retrieve).not.toHaveBeenCalled();
  });

  it("discards newly listed IDs after two totals disagree and preserves partial evidence", async () => {
    const { apply, donation, stripe } = setup();
    donation.stripe_refund_ids = ["re_older"];
    stripe.refunds.list.mockResolvedValue(
      page([a, refund("re_unproven", 500)], false),
    );
    stripe.charges.retrieve.mockResolvedValue(snapshot());
    await apply();
    expect(stripe.charges.retrieve).toHaveBeenCalledOnce();
    expect(stripe.refunds.list).toHaveBeenCalledTimes(2);
    expect(donation).toMatchObject({
      refund_amount: 7000,
      stripe_refund_ids: ["re_older", a.id],
    });
  });

  it("keeps the partial evidence when equally valued refunds replace known IDs between pages", async () => {
    const { apply, donation, stripe } = setup();
    stripe.refunds.list.mockResolvedValue(
      page([refund("re_replacement", 6000), b], false),
    );
    stripe.charges.retrieve.mockResolvedValue(snapshot());
    await apply();
    expect(stripe.refunds.list).toHaveBeenCalledTimes(2);
    expect(donation.stripe_refund_ids).toEqual([a.id]);
  });

  it("reconciles a changed charge on the second read, discarding the first candidate set", async () => {
    const { apply, donation, stripe } = setup();
    stripe.refunds.list
      .mockResolvedValueOnce(page([a, refund("re_stale", 2000)], false))
      .mockResolvedValueOnce(page([a, b, refund("re_c", 1000)], false));
    stripe.charges.retrieve.mockResolvedValue(
      snapshot({ amount_refunded: 8000 }),
    );
    await apply();
    expect(donation).toMatchObject({
      refund_amount: 8000,
      stripe_refund_ids: [a.id, b.id, "re_c"],
    });
  });

  it("includes active refunds and excludes failed and canceled refunds from verified coverage", async () => {
    const { apply, donation, stripe } = setup();
    stripe.refunds.list.mockResolvedValue(
      page(
        [
          a,
          refund("re_p", 750, "pending"),
          refund("re_r", 250, "requires_action"),
          refund("re_f", 500, "failed"),
          refund("re_x", 200, "canceled"),
        ],
        false,
      ),
    );
    await apply();
    expect(donation.stripe_refund_ids).toEqual([a.id, "re_p", "re_r"]);
    expect(stripe.charges.retrieve).not.toHaveBeenCalled();
  });

  it.each([
    { currency: "eur" },
    { charge: "ch_other" },
    { status: "unrecognized" },
  ])("declines unverified page evidence %o", async (override) => {
    const { apply, donation, stripe } = setup();
    stripe.refunds.list.mockResolvedValue(
      page([a, { ...b, ...override }], false),
    );
    stripe.charges.retrieve.mockResolvedValue(snapshot());
    await apply();
    expect(donation.stripe_refund_ids).toEqual([a.id]);
  });

  it("stops after ten pages and keeps only the existing proof", async () => {
    const { apply, donation, stripe } = setup();
    let n = 0;
    stripe.refunds.list.mockImplementation(async () =>
      page([refund(`re_page_${++n}`, 1)], true),
    );
    await apply();
    expect(stripe.refunds.list).toHaveBeenCalledTimes(10);
    expect(stripe.charges.retrieve).not.toHaveBeenCalled();
    expect(donation.stripe_refund_ids).toEqual([a.id]);
  });

  it("makes no provider read for another organization's donation", async () => {
    const { apply, donation, stripe, db } = setup();
    await apply(snapshot(), "other-tenant");
    expect(db.updates).toHaveLength(0);
    expect(donation.refund_amount).toBe(0);
    expect(stripe.refunds.list).not.toHaveBeenCalled();
    expect(stripe.charges.retrieve).not.toHaveBeenCalled();
  });
});
