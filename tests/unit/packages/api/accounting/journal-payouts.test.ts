import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { stripeBalanceOn } from "../../../../../packages/api/src/admin/accounting/journal-stripe-balance";
import { compileQuickBooksJournals } from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  CHECKING,
  GENERAL,
  WATER,
  arrived,
  cameBack,
  compiled,
  credit,
  debit,
  effect,
  gift,
  only,
  payout,
  quickBooks,
  reasons,
  release,
  xero,
} from "./journal-fixture";

import type { JournalOutcome } from "../../../../../packages/api/src/admin/accounting/journal-entry";
import type {
  JournalRelease,
  PayoutEffect,
} from "../../../../../packages/api/src/admin/accounting/journal-input";

const left = (amount = 1050, date = "2027-12-30", id = "po-1") =>
  payout("payout_left", id, date, amount, [
    debit("payout_in_transit", GENERAL, amount),
    credit("processor_clearing", GENERAL, amount),
  ]);

const inBoth = (given: JournalRelease): JournalOutcome[] => [
  compileQuickBooksJournals(given, quickBooks()),
  compileXeroJournals(given, xero()),
];

describe("payouts", () => {
  it("nets the Funds of one payout to the amount at the bank", () => {
    const journal = only(
      compileQuickBooksJournals(
        release([
          payout("payout_arrived", "po-1", "2027-12-05", 9000, [
            debit("bank", WATER, 9525),
            credit("bank", GENERAL, 525),
            credit("payout_in_transit", WATER, 9525),
            debit("payout_in_transit", GENERAL, 525),
          ]),
        ]),
        quickBooks(),
      ),
    );

    expect(
      journal.lines.map(({ side, accountId, cents }) => [
        side,
        accountId,
        cents,
      ]),
    ).toEqual([
      ["debit", "10", 9000],
      ["credit", "90", 9000],
    ]);
  });

  it("turns around when Stripe took money from the bank", () => {
    const taken = release([
      payout("payout_arrived", "po-1", "2027-12-05", -525, [
        credit("bank", GENERAL, 525),
        debit("payout_in_transit", GENERAL, 525),
      ]),
    ]);

    expect(
      only(compileQuickBooksJournals(taken, quickBooks())).lines.map(
        ({ side, accountId, cents }) => [side, accountId, cents],
      ),
    ).toEqual([
      ["debit", "90", 525],
      ["credit", "10", 525],
    ]);
    expect(
      compiled(compileXeroJournals(taken, xero())).bankLines.map(
        ({ cents }) => cents,
      ),
    ).toEqual([-525]);
  });

  it("writes nothing for a payout that came back before it reached the bank", () => {
    const outcome = compiled(
      compileQuickBooksJournals(
        release([
          payout("payout_left", "po-1", "2027-12-05", 1050, [
            debit("payout_in_transit", GENERAL, 1050),
            credit("processor_clearing", GENERAL, 1050),
          ]),
          payout("payout_returned", "po-1", "2027-12-08", 1050, [
            debit("processor_clearing", GENERAL, 1050),
            credit("payout_in_transit", GENERAL, 1050),
          ]),
        ]),
        quickBooks(),
      ),
    );

    expect(outcome.journals).toEqual([]);
    expect(outcome.withoutJournal).toHaveLength(2);
  });
});

describe("a payout that arrived and came back in one release", () => {
  const both = (reachedBank?: "no" | "yes") =>
    release([left(), arrived(), cameBack()], 12, reachedBank);

  it("waits until somebody says whether it reached the bank", () => {
    for (const outcome of inBoth(both())) {
      expect(outcome).toMatchObject({
        outcome: "waits",
        waits: [{ reason: "payout_answer_missing", repair: "source" }],
      });
    }
  });

  it("needs no entry when it never reached the bank", () => {
    for (const outcome of inBoth(both("no"))) {
      const { bankLines, journals, withoutJournal } = compiled(outcome);

      expect([journals, bankLines]).toEqual([[], []]);
      expect(withoutJournal).toEqual([
        { factId: "po-1:payout_arrived", because: "payout_came_back" },
        { factId: "po-1:payout_left", because: "only_inside_stripe_balance" },
        { factId: "po-1:payout_returned", because: "payout_came_back" },
      ]);
    }
  });

  it("gives two entries on their own days when it did", () => {
    const { journals } = compiled(
      compileQuickBooksJournals(both("yes"), quickBooks()),
    );

    expect(
      journals.map(({ date, lines, reference }) => [
        reference,
        date,
        ...lines.map(({ accountId, cents, side }) => [side, accountId, cents]),
      ]),
    ).toEqual([
      [
        "QNV6-12-2712P1",
        "2027-12-31",
        ["debit", "10", 1050],
        ["credit", "90", 1050],
      ],
      [
        "QNV6-12-2801P2",
        "2028-01-04",
        ["debit", "90", 1050],
        ["credit", "10", 1050],
      ],
    ]);
    expect(
      compiled(compileXeroJournals(both("yes"), xero())).bankLines.map(
        ({ cents, date }) => [date, cents],
      ),
    ).toEqual([
      ["2027-12-31", 1050],
      ["2028-01-04", -1050],
    ]);
  });

  it("gives both entries of one month a number of their own", () => {
    const { journals } = compiled(
      compileQuickBooksJournals(
        release(
          [arrived(1050, "2027-12-10"), cameBack(1050, "2027-12-12")],
          12,
          "yes",
        ),
        quickBooks(),
      ),
    );

    expect(journals.map(({ reference }) => reference)).toEqual([
      "QNV6-12-2712P1",
      "QNV6-12-2712P2",
    ]);
  });

  it("puts the arrival first when both are on one day", () => {
    const { journals } = compiled(
      compileQuickBooksJournals(
        release(
          [
            { ...cameBack(1050, "2027-12-31"), factId: "a" },
            { ...arrived(), factId: "b" },
          ],
          12,
          "yes",
        ),
        quickBooks(),
      ),
    );

    expect(journals.map(({ sources }) => sources)).toEqual([["b"], ["a"]]);
  });

  it("does not send an arrival that never reached the bank", () => {
    for (const outcome of inBoth(release([arrived()], 12, "no"))) {
      expect(reasons(outcome)).toEqual(["payout_return_missing"]);
    }

    expect(
      only(
        compileQuickBooksJournals(
          release([cameBack()], 13, "no"),
          quickBooks(),
        ),
      ).date,
    ).toBe("2028-01-04");
  });
});

describe("what a payout is refused for", () => {
  const { destinationId: _, ...bare } = arrived();
  const nowhere: PayoutEffect = { ...bare, destinationId: null };

  const cases: [string, PayoutEffect[], string][] = [
    [
      "two arrivals",
      [arrived(), { ...arrived(), factId: "again" }],
      "several_payouts",
    ],
    [
      "a return with the sign of an arrival",
      [{ ...arrived(), event: "payout_returned" }],
      "payout_amount_differs",
    ],
    [
      "a payout that left and touched the bank",
      [{ ...arrived(), event: "payout_left" }],
      "payout_amount_differs",
    ],
    [
      "an arrival without the bank",
      [{ ...left(), event: "payout_arrived" }],
      "payout_amount_differs",
    ],
    [
      "another amount",
      [{ ...arrived(), payoutAmount: 1051 }],
      "payout_amount_differs",
    ],
    [
      "debits that are not the credits",
      [
        {
          ...arrived(),
          lines: [
            debit("bank", GENERAL, 1050),
            credit("payout_in_transit", GENERAL, 1049),
          ],
        },
      ],
      "effect_unbalanced",
    ],
    [
      "lines that are not of a payout",
      [
        {
          ...arrived(),
          lines: [
            ...arrived().lines,
            debit("processor_fee", GENERAL, 50),
            credit("contribution_income", GENERAL, 50),
          ],
        },
      ],
      "payout_other_lines",
    ],
    [
      "a fee while it leaves",
      [
        {
          ...left(),
          lines: [
            ...left().lines,
            debit("processor_fee", GENERAL, 50),
            credit("contribution_income", GENERAL, 50),
          ],
        },
      ],
      "payout_other_lines",
    ],
  ];

  it.each(cases)("%s", (_name, effects, reason) => {
    for (const outcome of inBoth(release(effects))) {
      expect(reasons(outcome)).toEqual([reason]);
    }
  });

  const inQuickBooks = (
    changes: Parameters<typeof quickBooks>[0],
    given = arrived(),
  ) => {
    const outcome = compileQuickBooksJournals(
      release([given]),
      quickBooks(changes),
    );

    return outcome.outcome === "waits"
      ? outcome.waits.map(({ reason, repair, subject }) => [
          reason,
          repair,
          subject,
        ])
      : [];
  };

  const [bank] = quickBooks().banks;

  const bankWith = (change: Partial<NonNullable<typeof bank>["account"]>) => ({
    banks: quickBooks().banks.map((one) => ({
      ...one,
      account: { ...one.account, ...change },
    })),
  });

  it("its bank account", () => {
    const at = { destinationId: CHECKING };

    expect(inQuickBooks({ banks: [] })).toEqual([
      ["bank_account_missing", "mapping", at],
    ]);
    expect(
      inQuickBooks({ banks: [...quickBooks().banks, ...quickBooks().banks] }),
    ).toEqual([["bank_account_ambiguous", "mapping", at]]);
    expect(inQuickBooks({}, nowhere)).toEqual([
      [
        "payout_without_destination",
        "source",
        { factId: "po-1:payout_arrived" },
      ],
    ]);
    expect(inQuickBooks(bankWith({ type: "Other Current Asset" }))).toEqual([
      ["bank_account_expected", "mapping", { ...at, accountId: "10" }],
    ]);
    expect(inQuickBooks(bankWith({ active: false }))).toEqual([
      ["account_not_active", "provider", { accountId: "10" }],
    ]);
    expect(inQuickBooks(bankWith({ currency: "CAD" }))).toEqual([
      ["account_in_other_currency", "mapping", { accountId: "10" }],
    ]);
  });
});

describe("the figure for the month's end", () => {
  const figure = (
    releases: Pick<JournalRelease, "effects" | "reachedBank">[],
    lastDay = "2027-12-31",
  ) => stripeBalanceOn(releases, { currency: "USD", lastDay });

  const givenGift = { effects: [gift("gift-1", "2027-12-05", GENERAL)] };

  const withPayout = (reachedBank?: "no" | "yes") => [
    givenGift,
    release([left(), arrived(), cameBack()], 12, reachedBank),
  ];

  it("leaves out an arrival that never was, until the return", () => {
    expect(figure(withPayout("no"))).toEqual({
      outcome: "counted",
      atStripe: 0,
      onItsWay: 1050,
      inDisputes: 0,
      total: 1050,
    });
    expect(figure(withPayout("no"), "2028-01-31")).toEqual({
      outcome: "counted",
      atStripe: 1050,
      onItsWay: 0,
      inDisputes: 0,
      total: 1050,
    });
    expect(figure(withPayout("yes"))).toMatchObject({ total: 0 });
    expect(figure(withPayout())).toMatchObject({
      outcome: "waits",
      waits: [{ reason: "payout_answer_missing" }],
    });
  });

  it("refuses what the entries refuse, and a day that is none", () => {
    const [one] = givenGift.effects;

    if (one === undefined) {
      throw new Error("the fixture has no gift");
    }

    const why = (effects: JournalRelease["effects"]) => {
      const found = figure([givenGift, { effects }]);

      return found.outcome === "waits"
        ? found.waits.map(({ reason }) => reason)
        : [];
    };

    expect(why([one])).toEqual(["effect_repeated"]);
    expect(why([{ ...one, factId: "b", currency: "cad" }])).toEqual([
      "foreign_currency",
    ]);
    expect(why([{ ...one, factId: "b", amountScale: 3 }])).toEqual([
      "amount_scale_not_supported",
    ]);
    expect(
      why([gift("b", "2027-12-05", GENERAL, 999_999_999_999_999)]),
    ).toEqual(["amount_too_large"]);

    for (const lastDay of ["2027-12", "", "31 December 2027", "2027-02-29"]) {
      expect(() => figure([givenGift], lastDay)).toThrow(/date/iu);
    }
  });

  const amount = fc.integer({ min: 1, max: 9_999_999 });
  const day = fc.integer({ min: 0, max: 80 });

  const dateAfter = (days: number) =>
    new Date(Date.UTC(2027, 10, 20 + days)).toISOString().slice(0, 10);

  const drawnPayout = fc.record({
    amount: fc.tuple(amount, fc.boolean()),
    leaves: day,
    takes: fc.integer({ min: 0, max: 6 }),
    fate: fc.constantFrom(
      "arrived" as const,
      "on its way" as const,
      "back before" as const,
      "back, no" as const,
      "back, yes" as const,
      "back, apart" as const,
    ),
    returns: fc.integer({ min: 0, max: 40 }),
  });

  type Drawn = typeof drawnPayout extends fc.Arbitrary<infer One> ? One : never;

  const turned = (one: PayoutEffect, isTaken: boolean): PayoutEffect =>
    isTaken
      ? {
          ...one,
          payoutAmount: -one.payoutAmount,
          lines: one.lines.map((line) => ({
            ...line,
            side: line.side === "debit" ? "credit" : "debit",
          })),
        }
      : one;

  const releasesOf = (drawn: Drawn, index: number, first: number) => {
    const [cents, isTaken] = drawn.amount;
    const id = `po-${index}`;
    const arrivesOn = drawn.leaves + drawn.takes;
    const start = turned(left(cents, dateAfter(drawn.leaves), id), isTaken);
    const middle = turned(arrived(cents, dateAfter(arrivesOn), id), isTaken);

    const end = turned(
      cameBack(cents, dateAfter(arrivesOn + drawn.returns), id),
      isTaken,
    );

    const failed = turned(
      payout("payout_returned", id, dateAfter(arrivesOn), cents, [
        debit("processor_clearing", GENERAL, cents),
        credit("payout_in_transit", GENERAL, cents),
      ]),
      isTaken,
    );

    switch (drawn.fate) {
      case "arrived": {
        return [release([start, middle], first)];
      }

      case "on its way": {
        return [release([start], first)];
      }

      case "back before": {
        return [release([start, failed], first)];
      }

      case "back, no": {
        return [release([start, middle, end], first, "no")];
      }

      case "back, yes": {
        return [release([start, middle, end], first, "yes")];
      }

      case "back, apart": {
        return [release([start, middle], first), release([end], first + 1)];
      }

      default: {
        return drawn.fate satisfies never;
      }
    }
  };

  it("is the sum of the entries after every month, whatever happened", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(amount, day), { minLength: 1, maxLength: 6 }),
        fc.array(fc.tuple(amount, day), { maxLength: 4 }),
        fc.array(drawnPayout, { maxLength: 6 }),
        (gifts, disputes, payouts) => {
          const effects = [
            ...gifts.map(([cents, on], index) =>
              gift(`gift-${index}`, dateAfter(on), WATER, cents),
            ),
            ...disputes.map(([cents, on], index) =>
              effect("dispute_opened", `dispute-${index}`, dateAfter(on), [
                debit("processor_dispute_receivable", WATER, cents),
                credit("processor_clearing", WATER, cents),
              ]),
            ),
          ];

          const releases = [
            ...effects.map((one, index) => release([one], index + 1)),
            ...payouts.flatMap((one, index) =>
              releasesOf(one, index, 100 + 2 * index),
            ),
          ];

          const inQuickBooks = releases.flatMap(
            (one) =>
              compiled(compileQuickBooksJournals(one, quickBooks())).journals,
          );

          const inXero = releases.map((one) =>
            compiled(compileXeroJournals(one, xero())),
          );

          const heldOn = (
            journals: typeof inQuickBooks,
            lastDay: string,
          ): number =>
            journals
              .filter(({ date }) => date <= lastDay)
              .flatMap(({ lines }) => lines)
              .filter(({ role }) => role === "processor_clearing")
              .reduce(
                (sum, { cents, side }) =>
                  sum + (side === "debit" ? cents : -cents),
                0,
              );

          for (const lastDay of [
            "2027-11-30",
            "2027-12-31",
            "2028-01-31",
            "2028-02-29",
            "2028-03-31",
          ]) {
            const counted = figure(releases, lastDay);

            expect(counted).toMatchObject({
              outcome: "counted",
              total: heldOn(inQuickBooks, lastDay),
            });
            expect(counted).toMatchObject({
              total:
                heldOn(
                  inXero.flatMap(({ journals }) => journals),
                  lastDay,
                ) -
                inXero
                  .flatMap(({ bankLines }) => bankLines)
                  .filter(({ date }) => date <= lastDay)
                  .reduce((sum, { cents }) => sum + cents, 0),
            });
          }
        },
      ),
      { seed: 271, numRuns: 300 },
    );
  });
});
