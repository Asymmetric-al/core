import { assert, describe, expect, it, vi } from "vitest";

import {
  convergePendingContributionRefundWorkflow,
  loadContributionRefundAttemptByProviderReference,
} from "../../../../../packages/api/src/admin/contribution-operations/store";
import { correctionStatusForProviderOutcome } from "../../../../../packages/api/src/admin/contribution-operations/types";
import { applyRefundedChargeToDonation } from "../../../../../packages/api/src/stripe/refunds";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type Stripe from "stripe";
import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import { z } from "zod";

const providerOutcome = z.looseObject({ status: z.string().optional() });

const TENANT_ID = "tenant-1";
const DONATION_ID = "donation-1";
const IDEMPOTENCY_KEY = "contribution-action/tenant-1/donation-1/refund/key-1";

type Row = Record<string, unknown>;

interface RecordedUpdate {
  table: string;
  patch: Record<string, unknown>;
  filters: Record<string, unknown>;
}

interface SupabaseStubOptions {
  donation: Row;
  stagedGift?: Row;
  donationUpdateError?: string | null;
  refundAttempts?: Row[];
  corrections?: Row[];
}

function donationRow(overrides: Row = {}): Row {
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

function refundAttemptRow(overrides: Row = {}): Row {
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

function expandedCharge(overrides: Row = {}): Stripe.Charge {
  return {
    id: "ch_1",
    object: "charge",
    payment_intent: "pi_1",
    amount_refunded: 5000,
    ...overrides,
  } as unknown as Stripe.Charge;
}

class TableQuery {
  private filters: Record<string, unknown> = {};
  private patch: Record<string, unknown> | null = null;
  private upsertPayload: Record<string, unknown> | null = null;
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

  select() {
    return this;
  }

  update(patch: Record<string, unknown>) {
    this.patch = patch;

    return this;
  }

  insert(row: Row) {
    this.rows.push(row);

    return Promise.resolve({ data: null, error: null });
  }

  upsert(
    payload: Record<string, unknown>,
    options?: { ignoreDuplicates?: boolean },
  ) {
    this.upsertPayload = payload;
    this.ignoreDuplicates = options?.ignoreDuplicates ?? false;

    return this;
  }

  eq(column: string, value: unknown) {
    this.filters[column] = value;

    return this;
  }

  is(column: string, value: unknown) {
    this.filters[column] = value;

    return this;
  }

  in() {
    return this;
  }

  order() {
    return this;
  }

  limit() {
    return this;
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

  private result(): { data: unknown; error: { message: string } | null } {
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

  maybeSingle() {
    const { data, error } = this.result();
    const rows = Array.isArray(data) ? data : [];

    return Promise.resolve({ data: rows[0] ?? null, error });
  }

  single() {
    const { data: resultData, error: resultError } = this.result();
    const rows = Array.isArray(resultData) ? resultData : [];
    const data = rows[0] ?? null;

    return Promise.resolve({
      data,
      error: resultError ?? (data ? null : { message: "not found" }),
    });
  }

  then<TResult1, TResult2 = never>(
    onfulfilled?:
      | ((value: {
          data: unknown;
          error: { message: string } | null;
        }) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return Promise.resolve(this.result()).then(onfulfilled, onrejected);
  }
}

function createSupabaseStub(options: SupabaseStubOptions): {
  client: AdminSupabaseClient;
  updates: RecordedUpdate[];
  refundAttempts: Row[];
  corrections: Row[];
  stagedGiftAuditEvents: Row[];
} {
  const updates: RecordedUpdate[] = [];
  const refundAttempts = options.refundAttempts ?? [];
  const corrections = options.corrections ?? [];
  const stagedGiftAuditEvents: Row[] = [];

  const tables: Record<string, Row[]> = {
    donations: [options.donation],
    staged_gifts: options.stagedGift ? [options.stagedGift] : [],
    staged_gift_audit_events: stagedGiftAuditEvents,
    contribution_corrections: corrections,
    contribution_refund_attempts: refundAttempts,
  };

  let claimTick = 0;
  const nextIso = () => new Date(Date.now() + ++claimTick).toISOString();

  const client = {
    async rpc(name: string, args: Record<string, unknown> = {}) {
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
          corrId &&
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
    },
    from(table: string) {
      const rows = tables[table];

      if (!rows) {
        throw new Error(`unexpected table ${table}`);
      }

      return new TableQuery(
        table,
        rows,
        updates,
        table === "donations" ? (options.donationUpdateError ?? null) : null,
      );
    },
  } as unknown as AdminSupabaseClient;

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
      expect(stub.corrections[0]).toMatchObject({
        status: correctionStatus,
        applied_at: correctionStatus === "applied" ? expect.any(String) : null,
        failed_at: correctionStatus === "failed" ? expect.any(String) : null,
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
  const refund = (id: string, amount: number, status = "succeeded") => ({
    id,
    amount,
    status,
    charge: "ch_1",
    currency: "usd",
  });

  const a = refund("re_a", 6000);
  const b = refund("re_b", 1000);

  const page = (data: (typeof a)[], has_more: boolean) => ({
    data,
    has_more,
    object: "list",
  });

  const snapshot = (overrides: Row = {}) =>
    expandedCharge({
      amount: 10_000,
      amount_refunded: 7000,
      currency: "usd",
      livemode: false,
      refunds: page([a], true),
      ...overrides,
    });

  function setup() {
    const donation = donationRow({ amount: 10_000 });
    const stagedGift = readyToPostStagedGift();
    const db = createSupabaseStub({ donation, stagedGift });

    const stripe = {
      refunds: { list: vi.fn() },
      charges: { retrieve: vi.fn() },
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
