import { DonorCommitment } from "../../../../packages/api/src/donate/recurring-contract";
import type { RecurringPause } from "../../../../packages/api/src/donate/recurring-contract";
import { getDemoDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/demo-snapshot";
import type {
  DonorPortalDonation,
  DonorPortalRecurringGift,
  DonorPortalSnapshot,
  DonorWallet,
} from "@asym/database/hooks";
import { assert, describe, expect, it } from "vitest";

import {
  giveHref,
  givenThisYear,
  lastSupported,
  nextScheduledGift,
  noNextGift,
  noNextGiftNote,
  overviewAlerts,
  statementPromptYear,
  supportedMissionaries,
} from "../../../../apps/donor/features/donor/components/overview/overview-model";

const NOW = new Date(2026, 10, 11, 12);

const jordan = { id: "m-jordan", name: "Jordan Hale", avatarUrl: null };
const team = { id: "m-team", name: "Field Team 1", avatarUrl: null };

const donation = (
  overrides: Partial<DonorPortalDonation>,
): DonorPortalDonation => ({
  id: "d",
  date: "2026-11-05T15:00:00.000Z",
  amountCents: 5000,
  amount: 50,
  currency: "usd",
  status: "Paid",
  type: "Recurring",
  method: "Card",
  statementYear: 2026,
  designation: {
    id: "m-jordan",
    name: "Jordan Hale",
    type: "missionary",
    avatarUrl: null,
  },
  missionary: jordan,
  fund: null,
  ...overrides,
});

const recurring = (
  overrides: Partial<DonorPortalRecurringGift>,
): DonorPortalRecurringGift => ({
  id: "r",
  amountCents: 5000,
  amount: 50,
  currency: "usd",
  frequency: "monthly",
  status: "active",
  startedAt: null,
  endsAt: null,
  nextChargeAt: "2026-12-05",
  stripeSubscriptionId: null,
  paymentMethodLabel: "",
  totalPaidCents: 0,
  totalExpectedCents: 0,
  paymentsCompleted: 0,
  paymentsRemaining: null,
  designation: {
    id: "m-jordan",
    name: "Jordan Hale",
    type: "missionary",
    avatarUrl: null,
  },
  missionary: jordan,
  fund: null,
  ...overrides,
});

const portal = getDemoDonorPortalSnapshot(
  "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
);

const snapshot = (
  overrides: Partial<DonorPortalSnapshot> = {},
): DonorPortalSnapshot => ({
  ...portal,
  summary: { ...portal.summary, statementYears: [2025, 2026] },
  donations: [
    donation({ id: "d3", date: "2026-11-05T15:00:00.000Z" }),
    donation({
      id: "d2",
      date: "2026-10-20T15:00:00.000Z",
      status: "Failed",
      missionary: team,
      designation: {
        id: "m-team",
        name: "Field Team 1",
        type: "missionary",
        avatarUrl: null,
      },
      amount: 30,
      amountCents: 3000,
    }),
    donation({
      id: "d1",
      date: "2026-03-01T15:00:00.000Z",
      status: "Processing",
      amount: 20,
      amountCents: 2000,
    }),
    donation({ id: "d0", date: "2025-12-01T15:00:00.000Z" }),
  ],
  recurringGifts: [
    recurring({ id: "r1" }),
    recurring({
      id: "r2",
      missionary: team,
      nextChargeAt: "2026-11-20",
      amount: 30,
      amountCents: 3000,
    }),
    recurring({ id: "r3", status: "cancelled", nextChargeAt: "2026-11-12" }),
  ],
  ...overrides,
});

const wallet = (expMonth: number, expYear: number): DonorWallet => ({
  status: "linked",
  methods: [
    {
      id: "pm",
      kind: "card",
      brand: "visa",
      last4: "4242",
      expMonth,
      expYear,
      isDefault: true,
      recurringGiftIds: ["r1"],
    },
  ],
});

describe("donor overview", () => {
  it("raises a failed gift and a card about to expire, with a way to fix each", () => {
    const alerts = overviewAlerts({
      snapshot: snapshot(),
      wallet: wallet(12, 2026),
      now: NOW,
    });

    expect(alerts).toEqual([
      {
        id: "failed-d2",
        title: "A gift didn’t go through",
        detail:
          "Your $30.00 gift to Field Team 1 on Oct 20 didn’t go through. Check your card or choose another way to pay.",
        href: "/donor-dashboard/wallet",
        action: "Update payment method",
      },
      {
        id: "expiring-pm",
        title: "Your card expires soon",
        detail:
          "Your Visa ending in 4242 expires at the end of December. Our records link it to 1 recurring gift.",
        href: "/donor-dashboard/wallet",
        action: "Update card",
      },
    ]);
  });

  it("AL-2681 part C-3, ruling 4: with billing unavailable a failed gift is still raised, with no way into the wallet, and no card alert", () => {
    const alerts = overviewAlerts({
      snapshot: snapshot(),
      wallet: { status: "unavailable", methods: [] },
      now: NOW,
    });

    expect(alerts).toEqual([
      {
        id: "failed-d2",
        title: "A gift didn’t go through",
        detail:
          "Your $30.00 gift to Field Team 1 on Oct 20 didn’t go through. Check your card or choose another way to pay.",
      },
    ]);
  });

  it("AL-2681 part C-3 fix round B3: while the wallet has not answered, a failed gift is raised with no way into the wallet", () => {
    const alerts = overviewAlerts({
      snapshot: snapshot(),
      wallet: undefined,
      now: NOW,
    });

    expect(alerts).toEqual([
      {
        id: "failed-d2",
        title: "A gift didn’t go through",
        detail:
          "Your $30.00 gift to Field Team 1 on Oct 20 didn’t go through. Check your card or choose another way to pay.",
      },
    ]);
  });

  it.each([
    ["linked", "Update payment method"],
    ["not_linked", "Go to payment methods"],
  ] as const)(
    "keeps the failed gift link for a %s wallet without promising an unavailable update",
    (status, action) => {
      const alerts = overviewAlerts({
        snapshot: snapshot({
          donations: [donation({ status: "Failed", type: "One-Time" })],
          recurringGifts: [],
        }),
        wallet: { status, methods: [] },
        now: NOW,
      });

      expect(alerts[0]).toMatchObject({
        title: "A gift didn’t go through",
        href: "/donor-dashboard/wallet",
        action,
      });
    },
  );

  it("stays quiet when the card is fine and the failed gift is now paid", () => {
    const alerts = overviewAlerts({
      snapshot: snapshot({
        donations: [
          donation({
            id: "later",
            date: "2026-11-01T15:00:00.000Z",
            missionary: team,
          }),
          donation({
            id: "failed",
            date: "2026-10-20T15:00:00.000Z",
            status: "Paid",
            missionary: team,
          }),
        ],
      }),
      wallet: wallet(4, 2029),
      now: NOW,
    });

    expect(alerts).toEqual([]);
  });

  it("says when a failed gift was started, not that it was given that day", () => {
    const [alert] = overviewAlerts({
      snapshot: snapshot({
        donations: [
          donation({
            id: "failed",
            date: new Date(2026, 9, 20, 12).toISOString(),
            dateKind: "started",
            status: "Failed",
            missionary: team,
          }),
        ],
      }),
      wallet: wallet(4, 2029),
      now: NOW,
    });

    expect(alert?.detail).toContain("Field Team 1, started Oct 20, didn’t go");
    expect(alert?.detail).not.toContain("on Oct 20");
  });

  it("raises nothing for a failed gift with no date, whose age nobody knows", () => {
    const alerts = overviewAlerts({
      snapshot: snapshot({
        donations: [
          donation({
            id: "undated",
            date: "",
            status: "Failed",
            missionary: team,
          }),
        ],
      }),
      wallet: wallet(4, 2029),
      now: NOW,
    });

    expect(alerts).toEqual([]);
  });

  it("does not treat another recipient or gift type as recovery", () => {
    const failed = donation({
      id: "failed",
      date: "2026-10-20T15:00:00.000Z",
      status: "Failed",
      missionary: team,
    });

    const alertsAfter = (later: Partial<DonorPortalDonation>) =>
      overviewAlerts({
        snapshot: snapshot({
          donations: [
            donation({
              id: "later",
              date: "2026-11-01T15:00:00.000Z",
              ...later,
            }),
            failed,
          ],
        }),
        wallet: wallet(4, 2029),
        now: NOW,
      }).map((alert) => alert.id);

    expect(alertsAfter({ missionary: team, type: "One-Time" })).toEqual([
      "failed-failed",
    ]);
    expect(
      alertsAfter({
        missionary: { id: "m-other", name: "Field Team 1", avatarUrl: null },
      }),
    ).toEqual(["failed-failed"]);
  });

  it.each(["fund-water", "fund-books"])(
    "keeps a failed gift visible after a separate paid gift to %s",
    (paidFundId) => {
      const failed = donation({
        id: "failed-water",
        date: "2026-10-20T15:00:00.000Z",
        status: "Failed",
        fund: { id: "fund-water", name: "Water" },
        designation: {
          id: "fund-water",
          name: "Water",
          type: "fund",
          avatarUrl: null,
        },
      });

      const later = donation({
        id: "paid-books",
        date: "2026-11-01T15:00:00.000Z",
        fund: { id: paidFundId, name: "Fund" },
        designation: {
          id: paidFundId,
          name: "Fund",
          type: "fund",
          avatarUrl: null,
        },
      });

      const alerts = (paid: DonorPortalDonation) =>
        overviewAlerts({
          snapshot: snapshot({ donations: [paid, failed] }),
          wallet: undefined,
          now: NOW,
        }).map((alert) => alert.id);

      expect(alerts(later)).toEqual(["failed-failed-water"]);
    },
  );

  it("finds the next scheduled gift among active recurring gifts", () => {
    expect(nextScheduledGift(snapshot(), NOW)).toEqual({
      amount: "$30.00",
      name: "Field Team 1",
      date: "2026-11-20",
    });
  });

  it("says why there is no next gift without calling active gifts paused", () => {
    const only = (status: string) =>
      snapshot({ recurringGifts: [recurring({ status, nextChargeAt: null })] });

    expect(noNextGiftNote(only("active"))).toBe(
      "Your next gift date isn’t set yet.",
    );
    expect(noNextGiftNote(only("paused"))).toBe(
      "Your recurring gifts are paused.",
    );
    expect(noNextGiftNote(only("cancelled"))).toBe(
      "Set up a monthly gift on any missionary’s page.",
    );
  });

  describe("a monthly gift without a next date", () => {
    const monthly = (
      state: RecurringPause["state"] | null,
      startsOn: string | null = "2026-11-01",
      status: "active" | "pending" = "active",
      atProvider: Pick<RecurringPause, "provider_paused"> = {},
      invoiceStatus: "payment_failed" | null = null,
    ) =>
      DonorCommitment.parse({
        group_id: "8d0f6c1e-9c1f-4a57-9a3c-0c6a3f1d2b4e",
        status,
        revision: 1,
        ctrl_state: "managed",
        amount_cents: 5000,
        currency: "usd",
        lines: [],
        giving_tz: "UTC",
        anchor_date: "2026-01-10",
        next_date: null,
        cover_fees: false,
        pm_brand: null,
        pm_last4: null,
        pm_exp_month: null,
        pm_exp_year: null,
        pause: state && {
          state,
          starts_on: startsOn,
          resumes_on: null,
          ...atProvider,
        },
        invoice_status: invoiceStatus,
      });

    const paused = "Your recurring gifts are paused.";
    const unset = "Your next gift date isn’t set yet.";

    const changed =
      "Your monthly gift was changed at the payment provider. The organization can tell you whether it will be charged.";

    const unconfirmed =
      "We couldn’t confirm whether your monthly gift is paused. The organization can tell you whether it will be charged.";

    const pausedThere = monthly("changed", null, "active", {
      provider_paused: true,
    });

    it.each([
      [[pausedThere], paused],
      [[pausedThere, monthly("paused")], paused],
      [[pausedThere, monthly("changed")], changed],
      [[monthly("uncertain")], unconfirmed],
      [[monthly("resume_uncertain", null)], unconfirmed],
      [[monthly("paused"), monthly("uncertain")], unconfirmed],
      [[monthly("changed"), monthly("uncertain")], changed],
      [[monthly("uncertain"), monthly(null)], unset],
      [[monthly("paused")], paused],
      [[monthly("resume_blocked", null)], paused],
      [[monthly("paused"), monthly("resume_blocked", null)], paused],
      [[monthly("changed")], changed],
      [[monthly("paused"), monthly("changed")], changed],
      [[monthly("paused"), monthly(null)], unset],
      [[monthly("requested")], unset],
      [[monthly("paused"), monthly(null, null, "pending")], unset],
      [[monthly("changed"), monthly(null, null, "pending")], unset],
    ])("says why it has none %#", (gifts, note) => {
      expect(noNextGift(snapshot({ recurringGifts: [] }), gifts)).toEqual({
        value: "None scheduled",
        note,
      });
    });

    it.each([
      ["a paused gift", [monthly("paused")]],
      ["a gift changed at the provider", [monthly("changed")]],
      ["an active gift without a date", [monthly(null)]],
    ])("names a failed first payment beside %s", (_, others) => {
      const failed = monthly(null, null, "pending", {}, "payment_failed");

      expect(
        noNextGiftNote(snapshot({ recurringGifts: [] }), [...others, failed]),
      ).toBe("The first payment of one of your recurring gifts failed.");
    });

    it.each(["monthly", "quarterly"])(
      "names a failed first payment beside an older active %s gift",
      (frequency) => {
        const older = snapshot({
          recurringGifts: [recurring({ frequency, nextChargeAt: null })],
        });

        const failed = monthly(null, null, "pending", {}, "payment_failed");

        expect(noNextGiftNote(older, [failed])).toBe(
          "The first payment of one of your recurring gifts failed.",
        );
      },
    );

    it("names the failed first payment of an only monthly gift", () => {
      const failed = monthly(null, null, "pending", {}, "payment_failed");

      expect(noNextGiftNote(snapshot({ recurringGifts: [] }), [failed])).toBe(
        "The first payment of your monthly gift failed.",
      );
    });

    it("does not call every gift paused while an older one is active", () => {
      const older = snapshot({
        recurringGifts: [recurring({ nextChargeAt: null })],
      });

      expect(noNextGiftNote(older, [monthly("paused")])).toBe(unset);
    });
  });

  it("totals paid gifts this year and names what is still processing", () => {
    expect(givenThisYear(snapshot(), NOW)).toEqual({
      totals: [{ currency: "USD", paidUnits: 5000, processingUnits: 2000 }],
      paidCount: 1,
      complete: true,
    });
  });

  it("offers last year’s statement from January to April only", () => {
    expect(statementPromptYear(snapshot(), new Date(2027, 1, 3))).toBe(2026);
    expect(statementPromptYear(snapshot(), NOW)).toBeNull();
  });

  it("knows who the donor last gave to, for giving again", () => {
    expect(lastSupported(snapshot())).toEqual(jordan);
  });

  it("finds the workers among the purposes of a split gift", () => {
    const split = donation({
      id: "split",
      date: "2026-11-08T15:00:00.000Z",
      designation: {
        id: null,
        name: "3 purposes",
        type: "general",
        avatarUrl: null,
      },
      missionary: null,
      purposes: [
        { id: "f-1", name: "Water Wells", type: "fund", amountCents: 1000 },
        {
          id: "m-team",
          name: "Field Team 1",
          type: "missionary",
          amountCents: 1500,
        },
        {
          id: "m-jordan",
          name: "Jordan Hale",
          type: "missionary",
          amountCents: 2500,
        },
      ],
    });

    const gifts = snapshot({
      donations: [
        donation({
          id: "older",
          missionary: { id: "m-kofi", name: "Kofi Mensah", avatarUrl: null },
        }),
        split,
      ],
      recurringGifts: [],
    });

    expect(lastSupported(gifts)).toEqual(team);
    expect(
      supportedMissionaries(gifts, NOW)
        .map((person) => person.name)
        .sort(),
    ).toEqual(["Field Team 1", "Jordan Hale", "Kofi Mensah"]);
    expect(
      overviewAlerts({
        snapshot: snapshot({ donations: [{ ...split, status: "Failed" }] }),
        wallet: undefined,
        now: NOW,
      })[0]?.detail,
    ).toMatch(/^Your \$50\.00 gift to 3 purposes on Nov 8 /);
  });

  it.each([
    ["the split gift comes last", false],
    ["the split gift comes first", true],
  ])("keeps a worker's photo when %s", (_when, splitFirst) => {
    const pictured = { ...jordan, avatarUrl: "/photos/jordan.jpg" };
    const single = donation({ id: "single", missionary: pictured });

    const split = donation({
      id: "split",
      missionary: null,
      purposes: [
        { id: "f-1", name: "Water Wells", type: "fund", amountCents: 1000 },
        {
          id: jordan.id,
          name: jordan.name,
          type: "missionary",
          amountCents: 4000,
        },
      ],
    });

    expect(
      supportedMissionaries(
        snapshot({
          donations: splitFirst ? [split, single] : [single, split],
          recurringGifts: [],
        }),
        NOW,
      ),
    ).toEqual([pictured]);
  });
});

describe("giveHref", () => {
  // Public missionary pages are still samples, so giving again goes straight
  // to checkout for the missionary account the donor already supports.
  it("opens checkout for that missionary", () => {
    expect(giveHref("m-jordan")).toBe("/checkout?missionary_id=m-jordan");
    expect(giveHref("a b")).toBe("/checkout?missionary_id=a%20b");
  });
});

describe("givenThisYear completeness", () => {
  const thisYear = (id: string) =>
    donation({ id, date: "2026-02-01T15:00:00.000Z" });

  it("distinguishes a missing history from a complete empty list", () => {
    expect(givenThisYear({ donationsComplete: true }, NOW)).toBeNull();
    expect(givenThisYear({ donations: [] }, NOW)).toEqual({
      totals: [],
      paidCount: 0,
      complete: true,
    });
  });

  it("is complete when the portal loaded every gift", () => {
    const year = givenThisYear(snapshot({ donations: [thisYear("a")] }), NOW);
    assert.isNotNull(year);
    expect(year.complete).toBe(true);
  });

  it("is incomplete when the gift list was capped inside this year", () => {
    const year = givenThisYear(
      snapshot({ donationsComplete: false, donations: [thisYear("a")] }),
      NOW,
    );

    expect(year).toMatchObject({
      totals: [{ currency: "USD", paidUnits: 5000 }],
      paidCount: 1,
      complete: false,
    });
  });

  it("a payment started last year does not prove a capped list reaches last year", () => {
    const year = givenThisYear(
      snapshot({
        donationsComplete: false,
        donations: [
          thisYear("a"),
          donation({
            id: "b",
            date: "2025-12-31",
            dateKind: "started",
            status: "Processing",
          }),
        ],
      }),
      NOW,
    );

    expect(year).toMatchObject({ complete: false });
  });

  it("is complete when a capped list already reaches last year", () => {
    const year = givenThisYear(
      snapshot({
        donationsComplete: false,
        donations: [thisYear("a"), donation({ id: "b", date: "2025-12-31" })],
      }),
      NOW,
    );

    expect(year).toMatchObject({
      totals: [{ currency: "USD", paidUnits: 5000 }],
      paidCount: 1,
      complete: true,
    });
  });
});

describe("givenThisYear refunds", () => {
  it("keeps annual paid and processing amounts in their source currencies", () => {
    const year = givenThisYear(
      snapshot({
        donations: [
          donation({
            id: "us",
            amountCents: 5000,
            currency: "usd",
            refundedAmountCents: 500,
          }),
          donation({ id: "jp", amountCents: 1250, currency: "jpy" }),
          donation({
            id: "pending-jp",
            amountCents: 800,
            currency: "jpy",
            status: "Processing",
          }),
        ],
      }),
      NOW,
    );

    assert.isNotNull(year);
    expect(year.totals).toEqual([
      { currency: "JPY", paidUnits: 1250, processingUnits: 800 },
      { currency: "USD", paidUnits: 4500, processingUnits: 0 },
    ]);
    expect(year.paidCount).toBe(2);
  });

  it("counts a partly refunded gift at what the donor still gave", () => {
    const year = givenThisYear(
      snapshot({
        donations: [
          donation({
            id: "a",
            amount: 100,
            amountCents: 10_000,
            refundedAmount: 40,
          }),
          donation({
            id: "b",
            amount: 30,
            amountCents: 3000,
            refundedAmount: 30,
          }),
        ],
      }),
      NOW,
    );

    expect(year).toMatchObject({
      totals: [{ currency: "USD", paidUnits: 6000 }],
      paidCount: 1,
    });
  });
});
