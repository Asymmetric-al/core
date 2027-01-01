import { describe, expect, it } from "vitest";

import { buildDonorPortalSnapshot } from "../../../../../packages/api/src/donor-portal/model";
import type {
  DonorPortalDonationRow,
  DonorPostedGiftLine,
} from "../../../../../packages/api/src/donor-portal/model";

type SnapshotInput = Parameters<typeof buildDonorPortalSnapshot>[0];

type IntakeLine = NonNullable<DonorPortalDonationRow["lines"]>[number];

const water = { fund_id: "fund-water", fund_name: "Water Wells" };
const relief = { fund_id: "fund-relief", fund_name: "Winter Relief" };

const jordan = {
  missionary_id: "worker-jordan",
  worker_public_name: "Jordan Hale",
};

const processingCosts = {
  fund_id: "fund-fees",
  fund_name: "Processing costs",
  is_fee_cover: true,
};

const profile: SnapshotInput["profile"] = {
  id: "profile-1",
  email: null,
  first_name: "Ada",
  last_name: null,
  full_name: null,
  display_name: null,
  phone: null,
  avatar_url: null,
};

const donor: SnapshotInput["donor"] = {
  id: "donor-1",
  tenant_id: "tenant-1",
  name: null,
  email: null,
  phone: null,
  mobile: null,
  preferred_contact: null,
  avatar_url: null,
  location: null,
  status: "active",
  giving_preferences: {},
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
};

function intake(
  amount: number,
  lines: (Partial<IntakeLine> & { amount: number })[],
  header: Partial<DonorPortalDonationRow> = {},
): DonorPortalDonationRow {
  return {
    id: "gift-1",
    amount,
    currency: "usd",
    status: "completed",
    donation_type: "one_time",
    payment_method: "card",
    is_recurring: false,
    recurring_interval: null,
    gift_date: "2026-05-01T00:00:00.000Z",
    created_at: "2026-05-01T00:00:00.000Z",
    completed_at: null,
    processed_at: null,
    fund: null,
    missionary: null,
    intake_format: "line_based",
    ...header,
    lines: lines.map((line, index) => ({
      donation_id: "gift-1",
      line_number: index + 1,
      fund_id: null,
      fund_name: null,
      missionary_id: null,
      worker_public_name: null,
      is_fee_cover: false,
      ...line,
    })),
  };
}

function posted(
  lines: (Partial<DonorPostedGiftLine> & {
    given_amount_cents?: number;
    fee_cover_given_cents?: number;
  })[],
): DonorPostedGiftLine[] {
  return lines.map((line) => ({
    posted_gift_id: "posted-1",
    tenant_id: "tenant-1",
    donation_id: "gift-1",
    donor_id: "donor-1",
    legal_entity_id: "issuer-1",
    gift_date: "2026-05-01",
    posted_at: "2026-05-01T09:00:00.000Z",
    currency: "usd",
    recorded_outside_asym: false,
    is_anonymous: false,
    fund_id: null,
    fund_name: null,
    missionary_id: null,
    worker_public_name: null,
    effective_amount_cents: line.given_amount_cents ?? 0,
    ...line,
  }));
}

function snapshotOf(
  donations: DonorPortalDonationRow[],
  postedGiftLines: DonorPostedGiftLine[] = [],
) {
  return buildDonorPortalSnapshot({
    now: new Date("2026-05-15T00:00:00.000Z"),
    profile,
    donor,
    donations,
    postedGiftLines,
    pledges: [],
    feedPreferences: null,
  });
}

function giftOf(...input: Parameters<typeof snapshotOf>) {
  const [gift, ...others] = snapshotOf(...input).donations;

  expect(others).toEqual([]);

  return gift;
}

describe("a gift split over several purposes in the donor portal", () => {
  it("names each purpose with its own amount, and never the first one beside the whole amount", () => {
    const gift = giftOf([
      intake(10_000, [
        { ...water, amount: 4999 },
        { ...jordan, amount: 5001 },
      ]),
    ]);

    expect(gift).toMatchObject({
      amountCents: 10_000,
      designation: {
        id: null,
        name: "2 purposes",
        type: "general",
        avatarUrl: null,
      },
      missionary: null,
      fund: null,
      purposes: [
        {
          id: "fund-water",
          name: "Water Wells",
          type: "fund",
          amountCents: 4999,
        },
        {
          id: "worker-jordan",
          name: "Jordan Hale",
          type: "missionary",
          amountCents: 5001,
        },
      ],
    });
    expect(gift).not.toHaveProperty("feeCoverCents");
  });

  it("keeps one entry for each line, as the receipt does, and counts a repeated purpose once", () => {
    const gift = giftOf([
      intake(6000, [
        { ...water, amount: 1000 },
        { ...relief, amount: 2000 },
        { ...water, amount: 3000 },
      ]),
    ]);

    expect(gift?.designation.name).toBe("2 purposes");
    expect(
      gift?.purposes?.map(({ name, amountCents }) => [name, amountCents]),
    ).toEqual([
      ["Water Wells", 1000],
      ["Winter Relief", 2000],
      ["Water Wells", 3000],
    ]);
  });

  it("shows the fee cover beside the purposes, and not as one of them", () => {
    const gift = giftOf([
      intake(10_330, [
        { ...water, amount: 6000 },
        { ...jordan, amount: 4000 },
        { ...processingCosts, amount: 330 },
      ]),
    ]);

    expect(gift?.designation.name).toBe("2 purposes");
    expect(gift?.purposes?.map((purpose) => purpose.amountCents)).toEqual([
      6000, 4000,
    ]);
    expect(gift?.feeCoverCents).toBe(330);
  });

  it("keeps the full gift to one fund separate from its processing fee", () => {
    const gift = giftOf([
      intake(10_330, [
        { ...water, amount: 10_000 },
        { ...processingCosts, amount: 330 },
      ]),
    ]);

    expect(gift).toMatchObject({
      amountCents: 10_330,
      designation: { id: "fund-water", name: "Water Wells", type: "fund" },
      fund: { id: "fund-water", name: "Water Wells" },
      missionary: null,
      purposes: [
        {
          id: "fund-water",
          name: "Water Wells",
          type: "fund",
          amountCents: 10_000,
        },
      ],
      feeCoverCents: 330,
    });
  });

  it("uses the posted public identity and original fee even after the fee was refunded", () => {
    const snapshot = snapshotOf(
      [intake(10_330, [], { refund_amount: 330 })],
      posted([
        {
          missionary_id: "worker-jordan",
          worker_public_name: "Missionary support",
          given_amount_cents: 10_000,
          fee_cover_given_cents: 330,
          fee_cover_amount_cents: 0,
          is_anonymous: true,
        },
      ]),
    );

    expect(snapshot.donations).toMatchObject([
      {
        id: "gift-1",
        designation: { id: "worker-jordan", name: "Missionary support" },
        missionary: { id: "worker-jordan", name: "Missionary support" },
        fund: null,
        isAnonymous: true,
        amountCents: 10_330,
        refundedAmountCents: 330,
        feeCoverCents: 330,
        purposes: [
          {
            name: "Missionary support",
            amountCents: 10_000,
            keptCents: 10_000,
          },
        ],
      },
    ]);
    expect(snapshot.summary).toMatchObject({
      yearToDateCents: 10_000,
      supportedDesignationCount: 1,
    });
  });

  it.each([
    ["one purpose", [{ ...water, amount: 10_000 }]],
    [
      "a fee that does not reconcile",
      [
        { ...water, amount: 9700 },
        { ...processingCosts, amount: 301 },
      ],
    ],
    [
      "two lines for one purpose",
      [
        { ...water, amount: 2500 },
        { ...water, amount: 7500 },
      ],
    ],
  ])("leaves a gift with %s as it was", (_case, lines) => {
    const gift = giftOf([intake(10_000, lines)]);

    expect(gift).toMatchObject({
      amountCents: 10_000,
      designation: {
        id: "fund-water",
        name: "Water Wells",
        type: "fund",
        avatarUrl: null,
      },
      missionary: null,
      fund: { id: "fund-water", name: "Water Wells" },
    });
    expect(gift).not.toHaveProperty("purposes");
    expect(gift).not.toHaveProperty("feeCoverCents");
  });

  it("leaves an older gift without lines as it was", () => {
    const gift = giftOf([
      intake(2500, [], {
        intake_format: "legacy_header",
        fund: { id: "fund-water", name: "Water Wells" },
      }),
    ]);

    expect(gift?.designation.name).toBe("Water Wells");
    expect(gift?.fund?.name).toBe("Water Wells");
    expect(gift).not.toHaveProperty("purposes");
  });

  it.each([
    ["jpy", 3000, [1200, 1800]],
    ["kwd", 12_345, [2345, 10_000]],
  ])("keeps %s amounts in that currency's own units", (code, total, parts) => {
    const gift = giftOf([
      intake(
        total,
        [
          { ...water, amount: parts[0] ?? 0 },
          { ...relief, amount: parts[1] ?? 0 },
        ],
        { currency: code },
      ),
    ]);

    expect(gift?.currency).toBe(code.toUpperCase());
    expect(gift?.amountCents).toBe(total);
    expect(gift?.purposes?.map((purpose) => purpose.amountCents)).toEqual(
      parts,
    );
  });

  it.each([
    ["partly", 2000, [3200, 4800]],
    ["fully", 10_000, [0, 0]],
  ])(
    "shows a %s refunded gift with what was given for each purpose, adding up to the original amount",
    (_case, refund, left) => {
      const gift = giftOf(
        [
          intake(
            10_000,
            [
              { ...water, amount: left[0] ?? 0 },
              { ...jordan, amount: left[1] ?? 0 },
            ],
            {
              refund_amount: refund,
              status: refund === 10_000 ? "refunded" : "completed",
            },
          ),
        ],
        posted([
          {
            ...water,
            given_amount_cents: 4000,
            effective_amount_cents: left[0],
            refundedAmountCents: refund,
          },
          {
            ...jordan,
            given_amount_cents: 6000,
            effective_amount_cents: left[1],
            refundedAmountCents: refund,
          },
        ]),
      );

      expect(gift).toMatchObject({
        amountCents: 10_000,
        refundedAmountCents: refund,
        designation: { name: "2 purposes" },
        purposes: [
          { name: "Water Wells", amountCents: 4000 },
          { name: "Jordan Hale", amountCents: 6000 },
        ],
      });
    },
  );

  it("shows the purpose that holds the money when a correction moved the first line to zero", () => {
    const gift = giftOf(
      [
        intake(10_000, [
          { ...water, amount: 0 },
          { ...jordan, amount: 6000 },
        ]),
      ],
      posted([
        { ...water, given_amount_cents: 0 },
        { ...jordan, given_amount_cents: 6000 },
      ]),
    );

    expect(gift).toMatchObject({
      amountCents: 6000,
      designation: { id: "worker-jordan", name: "Jordan Hale" },
      missionary: { id: "worker-jordan", name: "Jordan Hale" },
      fund: null,
    });
    expect(gift).not.toHaveProperty("purposes");
  });

  it("shows an imported split gift the same way, with its fee cover", () => {
    const gift = giftOf(
      [],
      posted([
        {
          ...water,
          donation_id: null,
          recorded_outside_asym: true,
          given_amount_cents: 2500,
          fee_cover_amount_cents: 90,
          fee_cover_given_cents: 90,
        },
        {
          ...jordan,
          donation_id: null,
          recorded_outside_asym: true,
          given_amount_cents: 7500,
          fee_cover_amount_cents: 90,
          fee_cover_given_cents: 90,
        },
      ]),
    );

    expect(gift).toMatchObject({
      id: "posted-1",
      amountCents: 10_090,
      designation: { id: null, name: "2 purposes" },
      missionary: null,
      fund: null,
      purposes: [
        { name: "Water Wells", amountCents: 2500 },
        { name: "Jordan Hale", amountCents: 7500 },
      ],
      feeCoverCents: 90,
    });
  });

  it.each([
    [
      "the lines do not add up to the gift",
      intake(9000, [
        { ...water, amount: 4000 },
        { ...jordan, amount: 6000 },
      ]),
      [],
    ],
    [
      "the reader gives no original amounts",
      intake(
        10_000,
        [
          { ...water, amount: 3200 },
          { ...jordan, amount: 4800 },
        ],
        { refund_amount: 2000 },
      ),
      posted([
        { ...water, effective_amount_cents: 3200 },
        { ...jordan, effective_amount_cents: 4800 },
      ]),
    ],
  ])(
    "names the purposes without amounts when %s",
    (_case, donation, postedLines) => {
      const gift = giftOf([donation], postedLines);

      expect(gift?.designation.name).toBe("2 purposes");
      expect(
        gift?.purposes?.map(({ name, amountCents }) => [name, amountCents]),
      ).toEqual([
        ["Water Wells", null],
        ["Jordan Hale", null],
      ]);
      expect(gift).not.toHaveProperty("feeCoverCents");
    },
  );

  it("keeps two workers apart when neither may be named", () => {
    const hidden = { worker_public_name: "Missionary support" };

    const gift = giftOf([
      intake(300, [
        { ...hidden, missionary_id: "worker-a", amount: 100 },
        { ...hidden, missionary_id: "worker-b", amount: 200 },
      ]),
    ]);

    expect(gift?.designation.name).toBe("2 purposes");
    expect(
      gift?.purposes?.map(({ name, amountCents }) => [name, amountCents]),
    ).toEqual([
      ["Missionary support", 100],
      ["Missionary support", 200],
    ]);
  });

  it("counts every purpose of a paid split gift as supported", () => {
    const snapshot = snapshotOf(
      [
        intake(300, [
          { ...water, amount: 100 },
          { ...jordan, amount: 200 },
        ]),
      ],
      posted([
        { ...water, given_amount_cents: 100 },
        { ...jordan, given_amount_cents: 200 },
      ]),
    );

    expect(snapshot.summary.supportedDesignationCount).toBe(2);
  });

  it("carries what each purpose kept, when a refund named one of them", () => {
    const lines = posted([
      { ...jordan, given_amount_cents: 9000, effective_amount_cents: 0 },
      { ...water, given_amount_cents: 1000, effective_amount_cents: 1000 },
    ]);

    const kept = [
      { name: "Jordan Hale", amountCents: 9000, keptCents: 0 },
      { name: "Water Wells", amountCents: 1000, keptCents: 1000 },
    ];

    expect(
      giftOf(
        [
          intake(
            10_000,
            [
              { ...jordan, amount: 9000 },
              { ...water, amount: 1000 },
            ],
            { refund_amount: 9000 },
          ),
        ],
        lines,
      ),
    ).toMatchObject({ purposes: kept });
    expect(
      giftOf(
        [],
        lines.map((line) => ({
          ...line,
          donation_id: null,
          refundedAmountCents: 9000,
        })),
      ),
    ).toMatchObject({ purposes: kept });
  });
});
