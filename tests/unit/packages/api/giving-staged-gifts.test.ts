import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

import {
  canTransitionStagedGift,
  rejectRetiredCrmPostingRetry,
  stageGiftFromStripeDonation,
} from "../../../../packages/api/src/giving/staged-gifts";

describe("giving staged gift helpers", () => {
  it("allows review-safe transitions and blocks terminal churn", () => {
    expect(canTransitionStagedGift("received", "ready_to_post")).toBe(true);
    expect(canTransitionStagedGift("ready_to_post", "posted")).toBe(true);
    expect(canTransitionStagedGift("posted", "ready_to_post")).toBe(false);
    expect(canTransitionStagedGift("voided", "ready_to_post")).toBe(false);
  });

  it("mirrors the database's close and reopen of an unposted gift whose amount went back", () => {
    expect(canTransitionStagedGift("needs_review", "refunded")).toBe(true);
    expect(canTransitionStagedGift("needs_review", "voided")).toBe(true);
    expect(canTransitionStagedGift("refunded", "voided")).toBe(true);
    expect(canTransitionStagedGift("refunded", "needs_review")).toBe(true);
    expect(canTransitionStagedGift("voided", "refunded")).toBe(true);
    expect(canTransitionStagedGift("voided", "needs_review")).toBe(true);
    expect(canTransitionStagedGift("refunded", "posted")).toBe(false);
    expect(canTransitionStagedGift("voided", "posted")).toBe(false);
  });

  it("rejects retired CRM posting retries", () => {
    expect(() => rejectRetiredCrmPostingRetry()).toThrow(
      /Twenty CRM posting is retired/,
    );
  });
});

const baseDonation = {
  id: "donation-abc",
  tenant_id: "tenant-abc",
  donor_id: "donor-abc",
  missionary_id: null,
  fund_id: "fund-abc",
  amount: 5000,
  currency: "usd",
  status: "completed",
  stripe_payment_intent_id: "pi_abc",
  stripe_charge_id: "ch_abc",
};

const stagedGiftDbRow = {
  id: "sg-abc",
  tenant_id: "tenant-abc",
  donation_id: "donation-abc",
  donor_id: "donor-abc",
  missionary_id: null,
  fund_id: "fund-abc",
  stripe_raw_event_id: null,
  stripe_event_id: "evt_abc",
  stripe_payment_intent_id: "pi_abc",
  stripe_charge_id: "ch_abc",
  amount: 5000,
  currency: "usd",
  status: "received",
  donor_match_status: "matched",
  allocation_status: "single_allocation",
  review_reason: null,
  receipt_status: "pending",
  crm_post_status: "not_required",
  crm_outbound_job_id: null,
  twenty_record_id: null,
  metadata: { source: "stripe_webhook" },
};

const baseStageInput = {
  donation: baseDonation,
  rawEventId: null,
  stripeEventId: "evt_abc",
  stripePaymentIntentId: "pi_abc",
  stripeChargeId: "ch_abc",
};

function stagingClient(
  overrides: {
    gift?: typeof stagedGiftDbRow | null;
    inserted?: typeof stagedGiftDbRow | null;
    allocation?: string;
    duplicate?: boolean;
    auditFailure?: boolean;
  } = {},
) {
  const allocationReads = vi.fn();
  const allocationInserts = vi.fn();
  const auditInserts = vi.fn();

  const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);
    const writing = init?.method === "POST";

    if (pathname === "/rest/v1/staged_gifts") {
      if (writing) {
        return Response.json(
          overrides.inserted === undefined
            ? stagedGiftDbRow
            : overrides.inserted,
        );
      }

      return Response.json(
        overrides.gift === null ? [] : [overrides.gift ?? stagedGiftDbRow],
      );
    }

    if (pathname === "/rest/v1/staged_gift_allocations") {
      if (!writing) {
        allocationReads();

        return Response.json(
          overrides.allocation ? [{ id: overrides.allocation }] : [],
        );
      }

      allocationInserts();

      return overrides.duplicate
        ? Response.json(
            { message: "duplicate key value", code: "23505" },
            { status: 409 },
          )
        : new Response(null, { status: 201 });
    }

    if (pathname === "/rest/v1/staged_gift_audit_events" && writing) {
      auditInserts();

      return overrides.auditFailure
        ? Response.json({ message: "audit write failed" }, { status: 400 })
        : new Response(null, { status: 201 });
    }

    throw new Error(`Unexpected gift request ${pathname}`);
  });

  return { supabaseAdmin, allocationReads, allocationInserts, auditInserts };
}

describe("stageGiftFromStripeDonation resilience", () => {
  it("repairs a missing allocation on webhook retry (second call inserts allocation)", async () => {
    const { supabaseAdmin, allocationReads, allocationInserts } =
      stagingClient();

    const result = await stageGiftFromStripeDonation({
      ...baseStageInput,
      supabaseAdmin,
    });

    expect(result.id).toBe("sg-abc");
    expect(allocationReads.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(allocationInserts).toHaveBeenCalledOnce();
  });

  it("does not duplicate allocation when one already exists on retry", async () => {
    const { supabaseAdmin, allocationInserts } = stagingClient({
      allocation: "alloc-existing",
    });

    const result = await stageGiftFromStripeDonation({
      ...baseStageInput,
      supabaseAdmin,
    });

    expect(result.id).toBe("sg-abc");
    expect(allocationInserts).not.toHaveBeenCalled();
  });

  it("does not recreate full initial allocation when reviewed admin-split rows exist", async () => {
    const { supabaseAdmin, allocationInserts } = stagingClient({
      allocation: "alloc-reviewed-split",
    });

    await stageGiftFromStripeDonation({
      ...baseStageInput,
      supabaseAdmin,
    });

    expect(allocationInserts).not.toHaveBeenCalled();
  });

  it("skips allocation read and insert entirely for zero-amount gift", async () => {
    const { supabaseAdmin, allocationReads, allocationInserts } = stagingClient(
      { gift: { ...stagedGiftDbRow, amount: 0 } },
    );

    const zeroDonation = { ...baseDonation, amount: 0 };

    const result = await stageGiftFromStripeDonation({
      ...baseStageInput,
      donation: zeroDonation,
      supabaseAdmin,
    });

    expect(result.amount).toBe(0);
    expect(allocationReads).not.toHaveBeenCalled();
    expect(allocationInserts).not.toHaveBeenCalled();
  });

  it("does not throw when audit event insert fails — returns the staged gift", async () => {
    const { supabaseAdmin, auditInserts } = stagingClient({
      gift: null,
      auditFailure: true,
    });

    const result = await stageGiftFromStripeDonation({
      ...baseStageInput,
      supabaseAdmin,
    });

    expect(result.id).toBe("sg-abc");
    expect(auditInserts).toHaveBeenCalledWith();
  });

  it("does not throw when allocation insert returns 23505 (concurrent webhook delivery)", async () => {
    // Simulates two concurrent webhook deliveries for the same payment_intent.
    // The concurrent loser: staged gift already exists (or was just inserted),
    // no allocation row is visible yet (both workers pass the existence check),
    // and the allocation insert races and loses — returning 23505. The function
    // must resolve successfully instead of throwing.
    const { supabaseAdmin, allocationInserts } = stagingClient({
      duplicate: true,
    });

    const result = await stageGiftFromStripeDonation({
      ...baseStageInput,
      supabaseAdmin,
    });

    expect(allocationInserts).toHaveBeenCalledOnce();
    // Concurrent loser should resolve with the staged gift, not throw.
    expect(result.id).toBe("sg-abc");
  });

  it("throws when staged gift insert returns no row", async () => {
    const { supabaseAdmin } = stagingClient({ gift: null, inserted: null });

    await expect(
      stageGiftFromStripeDonation({
        ...baseStageInput,
        supabaseAdmin,
      }),
    ).rejects.toThrow("Staged gift insert returned no row.");
  });
});
