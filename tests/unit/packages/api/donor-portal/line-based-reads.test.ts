import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";

import { buildDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/model";
import {
  COUNTED_INTAKE_FILTER,
  isCountedIntake,
  loadLineBasedGiftLines,
} from "../../../../../packages/api/src/shared/line-based-gifts";
import { donationStatusSchema } from "../../../../../packages/database/collections/schemas/giving";

import type { DonorPortalDonationRow } from "../../../../../packages/api/src/donor-portal/model";
import type { Database } from "@asym/database/types";

const profile = {
  id: "p1",
  email: "giver@example.test",
  first_name: "Pat",
  last_name: "Giver",
  full_name: null,
  display_name: null,
  phone: null,
  avatar_url: null,
};

const donor = {
  id: "d1",
  tenant_id: "t1",
  profile_id: null,
  missionary_id: null,
  name: "Pat Giver",
  email: null,
  phone: null,
  mobile: null,
  preferred_contact: null,
  avatar_url: null,
  location: null,
  status: null,
  giving_preferences: null,
  total_given: null,
  first_gift_date: null,
  last_gift_date: null,
  last_gift_amount: null,
  gift_count: null,
  frequency: null,
  joined_date: null,
  receipt_email_frequency: null,
  default_update_frequency: null,
  preferred_language: null,
  do_not_contact: null,
  do_not_email: null,
  has_active_pledge: null,
  stripe_customer_configured: false,
};

const row = (
  over: Partial<DonorPortalDonationRow>,
): DonorPortalDonationRow => ({
  id: "g1",
  amount: 10_300,
  currency: "usd",
  status: "completed",
  donation_type: null,
  payment_method: "card",
  is_recurring: false,
  recurring_interval: null,
  gift_date: "2026-11-27T00:00:00Z",
  created_at: "2026-11-27T00:00:00Z",
  completed_at: null,
  processed_at: null,
  stripe_payment_intent_id: null,
  stripe_charge_id: null,
  fund: null,
  missionary: null,
  ...over,
});

const snapshot = (donations: DonorPortalDonationRow[]) =>
  buildDonorPortalSnapshot({
    profile,
    donor,
    donations,
    pledges: [],
    feedPreferences: null,
    now: new Date("2026-11-27T12:00:00Z"),
  });

describe("AL-2681 WP8a part 2 rest, PR 1: what a person reads of a line-based gift (plan :1161, :1162; R-35; ADR 0008)", () => {
  it("abandoned joins the browser's donation statuses", () => {
    expect(donationStatusSchema.parse("abandoned")).toBe("abandoned");
  });

  it("an unpaid or abandoned line-based intake counts nowhere; a legacy row keeps every status it has", () => {
    expect(COUNTED_INTAKE_FILTER).toBe(
      "intake_format.eq.legacy_header,status.in.(processing,completed,failed,refunded)",
    );

    for (const status of ["pending", "abandoned"]) {
      expect(isCountedIntake({ intake_format: "line_based", status })).toBe(
        false,
      );
    }

    for (const status of ["processing", "completed", "failed", "refunded"]) {
      expect(isCountedIntake({ intake_format: "line_based", status })).toBe(
        true,
      );
    }

    for (const status of ["pending", "abandoned", "completed"]) {
      expect(isCountedIntake({ intake_format: "legacy_header", status })).toBe(
        true,
      );
    }
  });

  it("a paid line-based gift waiting for review reads Received (not yet receipted) and is designated from its first donor line by the worker's public name; a posted one reads Paid; a declined one Failed; a legacy gift reads as before", () => {
    const lines = [
      {
        donation_id: "g1",
        line_number: 1,
        fund_id: null,
        fund_name: null,
        missionary_id: "m1",
        worker_public_name: "Field Partner",
        is_fee_cover: false,
        amount: 10_000,
      },
      {
        donation_id: "g1",
        line_number: 2,
        fund_id: "f-fee",
        fund_name: "Fee cover",
        missionary_id: null,
        worker_public_name: null,
        is_fee_cover: true,
        amount: 300,
      },
    ];

    const built = snapshot([
      row({
        id: "g1",
        intake_format: "line_based",
        staged_gift: { status: "needs_review" },
        lines,
      }),
      row({
        id: "g2",
        intake_format: "line_based",
        staged_gift: { status: "posted" },
        lines: lines.map((l) => ({ ...l, donation_id: "g2" })),
      }),
      row({
        id: "g3",
        intake_format: "line_based",
        status: "failed",
        lines: [],
      }),
      row({
        id: "g4",
        intake_format: "legacy_header",
        fund: { id: "f1", name: "Building" },
      }),
    ]);

    const byId = Object.fromEntries(built.donations.map((d) => [d.id, d]));
    expect(byId.g1).toMatchObject({
      status: "Received",
      designation: { id: "m1", name: "Field Partner", type: "missionary" },
      missionary: { id: "m1", name: "Field Partner" },
      fund: null,
    });
    expect(defined(byId.g2).status).toBe("Paid");
    expect(defined(byId.g3).status).toBe("Failed");
    expect(byId.g4).toMatchObject({
      status: "Paid",
      designation: { id: "f1", name: "Building", type: "fund" },
    });
  });

  function pagedRpc(pages: unknown[][]) {
    const ranges: [number, number][] = [];
    const orders: string[] = [];
    const rpc = vi.fn();

    const client = createClient<Database>(
      "http://127.0.0.1:54321",
      "test-anon-key",
      {
        auth: { autoRefreshToken: false, persistSession: false },
        global: {
          fetch: async (input, init) => {
            const url = new URL(
              input instanceof Request ? input.url : String(input),
            );

            const fn = url.pathname.replace(/^\/rest\/v1\/rpc\//, "");

            const args: unknown = await new Response(init?.body).json();

            rpc(fn, args);

            const orderParam = url.searchParams.get("order");

            if (orderParam) {
              for (const part of orderParam.split(",")) {
                orders.push(part.replace(/\.(asc|desc)$/, ""));
              }
            }

            const offset = Number(url.searchParams.get("offset") ?? 0);
            const limit = Number(url.searchParams.get("limit") ?? 0);

            if (limit > 0) {
              ranges.push([offset, offset + limit - 1]);
            }

            return Response.json(pages.shift() ?? []);
          },
        },
      },
    );

    return { client, rpc, ranges, orders };
  }

  const lineRow = (donation: string, number: number) => ({
    donation_id: donation,
    line_number: number,
    fund_id: "f1",
    fund_name: "Building",
    missionary_id: null,
    worker_public_name: null,
    is_fee_cover: false,
    amount: "500",
  });

  it("the lines read goes through public.line_based_gift_lines for the tenant and the named intakes only, in a fixed order, and nothing is read for none", async () => {
    const { client, rpc, orders } = pagedRpc([[lineRow("g1", 1)]]);
    const lines = await loadLineBasedGiftLines(client, "t1", ["g1"]);
    expect(rpc).toHaveBeenCalledWith("line_based_gift_lines", {
      p_tenant_id: "t1",
      p_donation_ids: ["g1"],
    });
    expect(orders).toEqual(["donation_id", "line_number"]);
    expect(lines.get("g1")).toEqual([expect.objectContaining({ amount: 500 })]);
    const { client: noneClient, rpc: none } = pagedRpc([]);
    expect((await loadLineBasedGiftLines(noneClient, "t1", [])).size).toBe(0);
    expect(none).not.toHaveBeenCalled();
  });

  it("F12: the lines read pages past the Data API's row cap, 500 lines a page, until a short page", async () => {
    const first = Array.from({ length: 500 }, (_, i) =>
      lineRow(`g${Math.floor(i / 5)}`, (i % 5) + 1),
    );

    const second = [lineRow("g100", 1), lineRow("g100", 2)];
    const { client, ranges } = pagedRpc([first, second]);
    const ids = Array.from({ length: 101 }, (_, i) => `g${i}`);
    const lines = await loadLineBasedGiftLines(client, "t1", ids);
    expect(ranges).toEqual([
      [0, 499],
      [500, 999],
    ]);
    expect([...lines.values()].flat()).toHaveLength(502);
    expect(lines.get("g100")).toHaveLength(2);
  });

  it("F6 + never line 6: the portal's figures count only Paid (posted or legacy settled) gifts; a Received (in-review) or failed gift counts nowhere; a line-based gift has no legacy receipt link or statement year until WP8c", () => {
    const fundLine = (donation: string, fund: string, amount: number) => [
      {
        donation_id: donation,
        line_number: 1,
        fund_id: fund,
        fund_name: `Fund ${fund}`,
        missionary_id: null,
        worker_public_name: null,
        is_fee_cover: false,
        amount,
      },
    ];

    const built = buildDonorPortalSnapshot({
      profile,
      donor: { ...donor, total_given: 2500, gift_count: 1 },
      donations: [
        row({
          id: "declined",
          intake_format: "line_based",
          status: "failed",
          amount: 7000,
          lines: fundLine("declined", "f-declined", 7000),
        }),
        row({
          id: "received",
          intake_format: "line_based",
          staged_gift: { status: "needs_review" },
          amount: 10_300,
          lines: fundLine("received", "f-received", 10_300),
        }),
        row({
          id: "posted",
          intake_format: "line_based",
          staged_gift: { status: "posted" },
          amount: 5000,
          lines: fundLine("posted", "f-posted", 5000),
        }),
        row({
          id: "legacy",
          intake_format: "legacy_header",
          amount: 2500,
          gift_date: "2025-03-01T00:00:00Z",
          fund: { id: "f-legacy", name: "Building" },
        }),
      ],
      pledges: [],
      feedPreferences: null,
      now: new Date("2026-11-27T12:00:00Z"),
    });

    expect(built.summary).toMatchObject({
      yearToDateCents: 5000,
      lifetimeGivenCents: 7500,
      giftCount: 2,
      supportedDesignationCount: 2,
      receiptCount: 1,
      statementYears: [2025],
      latestImpactLabel: "Fund f-posted",
    });
    const byId = Object.fromEntries(built.donations.map((d) => [d.id, d]));

    for (const id of ["declined", "received", "posted"]) {
      expect(byId[id]).toMatchObject({ statementYear: null });
      expect("receiptUrl" in defined(byId[id])).toBe(false);
    }

    expect(byId.legacy).toMatchObject({
      statementYear: 2025,
    });
    expect("receiptUrl" in defined(byId.legacy)).toBe(false);
  });

  it("a paid line-based gift closed by a lost dispute before posting reads Reversed, counts in no paid figure and has no statement year; one closed by refunds alone reads Refunded", () => {
    const fundLine = (donation: string, amount: number) => [
      {
        donation_id: donation,
        line_number: 1,
        fund_id: `f-${donation}`,
        fund_name: `Fund ${donation}`,
        missionary_id: null,
        worker_public_name: null,
        is_fee_cover: false,
        amount,
      },
    ];

    const built = buildDonorPortalSnapshot({
      profile,
      donor,
      donations: [
        row({
          id: "reversed",
          intake_format: "line_based",
          status: "completed",
          staged_gift: { status: "voided" },
          amount: 10_300,
          lines: fundLine("reversed", 10_300),
        }),
        row({
          id: "refunded",
          intake_format: "line_based",
          status: "completed",
          staged_gift: { status: "refunded" },
          amount: 4000,
          lines: fundLine("refunded", 4000),
        }),
        row({
          id: "posted",
          intake_format: "line_based",
          staged_gift: { status: "posted" },
          amount: 5000,
          lines: fundLine("posted", 5000),
        }),
      ],
      pledges: [],
      feedPreferences: null,
      now: new Date("2026-11-27T12:00:00Z"),
    });

    const byId = Object.fromEntries(built.donations.map((d) => [d.id, d]));
    expect(byId.reversed).toMatchObject({
      status: "Reversed",
      statementYear: null,
    });
    expect(byId.refunded?.status).toBe("Refunded");
    expect(built.summary).toMatchObject({
      yearToDateCents: 5000,
      lifetimeGivenCents: 5000,
      giftCount: 1,
    });
  });

  it("shows a fully reversed posted gift as refunded and excludes it from paid giving figures and impact", () => {
    const reversedId = "reversed";

    const built = buildDonorPortalSnapshot({
      profile,
      donor,
      donations: [
        row({
          id: reversedId,
          intake_format: "line_based",
          staged_gift: { status: "posted" },
          lines: [{ ...lineRow(reversedId, 1), amount: 10_300 }],
        }),
        row({
          id: "paid",
          intake_format: "legacy_header",
          amount: 2500,
          gift_date: "2026-11-26T00:00:00Z",
          fund: { id: "f-paid", name: "Clean Water" },
        }),
      ],
      pledges: [],
      feedPreferences: null,
      now: new Date("2026-11-27T12:00:00Z"),
      postedGiftLines: [
        {
          tenant_id: donor.tenant_id,
          donor_id: donor.id,
          donation_id: reversedId,
          posted_gift_id: "posted-reversed",
          legal_entity_id: "entity-1",
          fund_id: "f1",
          missionary_id: null,
          gift_date: "2026-11-27",
          currency: "usd",
          effective_amount_cents: 0,
          recorded_outside_asym: false,
          is_anonymous: false,
          posted_at: "2026-11-27T00:00:00Z",
        },
      ],
    });

    expect
      .soft(
        built.donations.find((gift) => gift.id === reversedId),
        "the posted gift with zero effective cents must display as refunded",
      )
      .toMatchObject({
        status: "Refunded",
        amountCents: 0,
        statementYear: 2026,
      });
    expect(
      built.summary,
      "only the positive gift contributes to year-to-date giving, gift count, designations, and impact",
    ).toMatchObject({
      yearToDateCents: 2500,
      giftCount: 1,
      supportedDesignationCount: 1,
      latestImpactLabel: "Clean Water",
    });
  });

  it("offers the signed-in giver an annual download for a posted-only year including an anonymous import, without inventing receipt files", () => {
    const built = buildDonorPortalSnapshot({
      profile,
      donor,
      donations: [],
      pledges: [],
      feedPreferences: null,
      postedGiftLines: [
        {
          tenant_id: donor.tenant_id,
          donor_id: donor.id,
          donation_id: null,
          posted_gift_id: "bank-import",
          legal_entity_id: "entity-1",
          fund_id: null,
          missionary_id: null,
          gift_date: "2024-12-31",
          currency: "usd",
          effective_amount_cents: 2500,
          recorded_outside_asym: true,
          is_anonymous: true,
          posted_at: "2026-01-01T00:00:00Z",
        },
      ],
    });

    expect(built.profile.displayName).toBe("Pat Giver");
    expect(built.donations).toMatchObject([
      { id: "bank-import", statementYear: 2024 },
    ]);
    expect("receiptUrl" in defined(built.donations[0])).toBe(false);
    expect(built.summary.statementYears).toEqual([2024]);
  });

  it("includes a year whose only gift is a fully refunded non-donation posted gift in statementYears", () => {
    const built = buildDonorPortalSnapshot({
      profile,
      donor,
      donations: [],
      pledges: [],
      feedPreferences: null,
      postedGiftLines: [
        {
          tenant_id: donor.tenant_id,
          donor_id: donor.id,
          donation_id: null,
          posted_gift_id: "offline-fully-refunded",
          legal_entity_id: "entity-1",
          fund_id: "f1",
          missionary_id: null,
          gift_date: "2023-06-15",
          currency: "usd",
          effective_amount_cents: 0,
          recorded_outside_asym: false,
          is_anonymous: false,
          posted_at: "2023-06-15T00:00:00Z",
        },
      ],
    });

    expect(built.summary.statementYears).toEqual([2023]);
  });

  it("shows the financial reversal separately from refunds and subtracts both exactly once", () => {
    const built = buildDonorPortalSnapshot({
      donor,
      profile,
      feedPreferences: null,
      pledges: [],
      now: new Date("2026-11-27"),
      donations: [
        row({
          id: "intake",
          amount: 10_000,
          refund_amount: 1000,
          intake_format: "line_based",
          staged_gift: { status: "posted" },
        }),
      ],
      postedGiftLines: [
        {
          tenant_id: donor.tenant_id,
          donor_id: donor.id,
          legal_entity_id: "issuer",
          fund_id: "fund",
          missionary_id: null,
          gift_date: "2026-11-27",
          currency: "usd",
          is_anonymous: false,
          posted_at: "2026-11-27",
          donation_id: "intake",
          posted_gift_id: "gift",
          effective_amount_cents: 6000,
          reversed_amount_cents: 3000,
          recorded_outside_asym: false,
        },
      ],
    });

    expect(built.donations[0]).toMatchObject({
      amountCents: 10_000,
      refundedAmountCents: 1000,
      reversedAmountCents: 3000,
      status: "Paid",
    });
    expect(built.summary).toMatchObject({
      yearToDateCents: 6000,
      lifetimeGivenCents: 6000,
      giftCount: 1,
    });
  });

  it("keeps an imported void visible and reports posted refund amounts exactly once", () => {
    const posted = {
      tenant_id: donor.tenant_id,
      donor_id: donor.id,
      legal_entity_id: "issuer",
      fund_id: "fund",
      missionary_id: null,
      gift_date: "2026-11-27",
      currency: "usd",
      is_anonymous: false,
      posted_at: "2026-11-27T00:00:00Z",
    };

    const built = buildDonorPortalSnapshot({
      donor,
      profile,
      feedPreferences: null,
      pledges: [],
      now: new Date("2026-11-27T12:00:00Z"),
      donations: [4000, 10_000].map((refund, i) =>
        row({
          id: `intake-${i}`,
          amount: 10_000,
          refund_amount: refund,
          intake_format: "line_based",
          staged_gift: { status: "posted" },
          stripe_payment_intent_id: "pi_privateReference",
        }),
      ),
      postedGiftLines: [
        {
          ...posted,
          donation_id: "outside-page",
          refundedAmountCents: 10_000,
          posted_gift_id: "older-refund",
          effective_amount_cents: 0,
          recorded_outside_asym: false,
        },
        {
          ...posted,
          donation_id: null,
          posted_gift_id: "import",
          effective_amount_cents: 0,
          given_amount_cents: 11_400,
          fee_cover_given_cents: 200,
          recorded_outside_asym: true,
        },
        {
          ...posted,
          donation_id: "intake-0",
          posted_gift_id: "partial",
          effective_amount_cents: 5950,
          fee_cover_amount_cents: 50,
          recorded_outside_asym: false,
        },
        {
          ...posted,
          donation_id: "intake-1",
          posted_gift_id: "full",
          effective_amount_cents: 0,
          recorded_outside_asym: false,
        },
      ],
    });

    const byId = Object.fromEntries(
      built.donations.map((gift) => [gift.id, gift]),
    );

    expect.soft(byId["older-refund"]).toMatchObject({
      status: "Refunded",
      amountCents: 10_000,
      refundedAmountCents: 10_000,
    });
    expect.soft(byId.import).toMatchObject({
      status: "Voided",
      amountCents: 11_600,
      amount: 116,
      refundedAmountCents: 0,
    });
    expect.soft(byId.import).not.toHaveProperty("reversedAmountCents");
    expect.soft(byId["intake-0"]).toMatchObject({
      status: "Paid",
      amountCents: 10_000,
      refundedAmountCents: 4000,
    });
    expect.soft(byId["intake-1"]).toMatchObject({
      status: "Refunded",
      amountCents: 10_000,
      refundedAmountCents: 10_000,
    });
    expect(built.summary).toMatchObject({
      yearToDateCents: 6000,
      lifetimeGivenCents: 6000,
      giftCount: 1,
    });
    expect(JSON.stringify(built)).not.toContain("pi_privateReference");
  });

  it("issue 2857 item 8: lifetime given and the gift count come from the settled aggregate the service reads with the list's ownership filters, not from the newest 250 gifts", () => {
    const built = buildDonorPortalSnapshot({
      profile,
      donor: { ...donor, total_given: 100, gift_count: 1 },
      donations: [row({ id: "one", amount: 2500 })],
      pledges: [],
      feedPreferences: null,
      now: new Date("2026-11-27T12:00:00Z"),
      lifetime: { givenCents: 1_234_500, giftCount: 312 },
    });

    expect(built.summary).toMatchObject({
      lifetimeGivenCents: 1_234_500,
      giftCount: 312,
    });
  });

  it("F6 + never line 6: with no stored totals, lifetime given and the gift count are only Paid gifts; failed, processing and Received (in-review) gifts are in neither", () => {
    const built = buildDonorPortalSnapshot({
      profile,
      donor,
      donations: [
        row({ id: "failed", intake_format: "legacy_header", status: "failed" }),
        row({
          id: "processing",
          intake_format: "line_based",
          status: "processing",
          amount: 900,
          lines: [],
        }),
        row({ id: "paid", intake_format: "legacy_header", amount: 2500 }),
        row({
          id: "received",
          intake_format: "line_based",
          staged_gift: { status: "needs_review" },
          amount: 10_300,
          lines: [],
        }),
      ],
      pledges: [],
      feedPreferences: null,
      now: new Date("2026-11-27T12:00:00Z"),
    });

    expect(built.summary).toMatchObject({
      lifetimeGivenCents: 2500,
      giftCount: 1,
      receiptCount: 1,
    });
  });
});
