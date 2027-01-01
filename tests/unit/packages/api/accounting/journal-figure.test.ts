import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { stripeBalanceOn } from "../../../../../packages/api/src/admin/accounting/journal-stripe-balance";
import { compileQuickBooksJournals } from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  GENERAL,
  NOTHING_AT_START,
  WATER,
  arrived,
  cameBack,
  credit,
  debit,
  effect,
  gift,
  left,
  neverArrived,
  quickBooks,
  reasons,
  release,
  takenFromBank,
  xero,
} from "./journal-fixture";

import type {
  JournalOutcome,
  JournalProvider,
} from "../../../../../packages/api/src/admin/accounting/journal-entry";
import type {
  PayoutEffect,
  ReleasedEffects,
} from "../../../../../packages/api/src/admin/accounting/journal-input";
import type { StripeBalanceQuestion } from "../../../../../packages/api/src/admin/accounting/journal-stripe-balance";

const BOTH: readonly JournalProvider[] = ["quickbooks", "xero"];

const figure = (
  releases: readonly ReleasedEffects[],
  asked: Partial<StripeBalanceQuestion> = {},
) =>
  stripeBalanceOn(releases, {
    provider: "quickbooks",
    currency: "USD",
    lastDay: "2027-12-31",
    start: NOTHING_AT_START,
    ...asked,
  });

const why = (...asked: Parameters<typeof figure>) => {
  const found = figure(...asked);

  return found.outcome === "waits"
    ? found.waits.map(({ reason }) => reason)
    : [];
};

const givenGift = { effects: [gift("gift-1", "2027-12-05", GENERAL)] };

const counted = (
  atStripe: number,
  onItsWay: number,
  assumedNotOnStatement: string[] = [],
) => ({
  outcome: "counted",
  atStripe,
  onItsWay,
  inDisputes: 0,
  total: atStripe + onItsWay,
  assumedNotOnStatement,
  beforeTheStart: [],
});

describe("the figure for the month's end", () => {
  const withPayout = (onBankStatement?: "no" | "yes") => [
    givenGift,
    release([left(), arrived(), cameBack()], 12, { onBankStatement }),
  ];

  it.each(BOTH)(
    "leaves out an arrival that never was, until the return (%s)",
    (provider) => {
      expect(figure(withPayout("no"), { provider })).toEqual(counted(0, 1050));
      expect(
        figure(withPayout("no"), { provider, lastDay: "2028-01-31" }),
      ).toEqual(counted(1050, 0));
      expect(figure(withPayout("yes"), { provider })).toEqual(counted(0, 0));
    },
  );

  it("keeps the money at the processor until the payout leaves", () => {
    expect(figure(withPayout("no"), { lastDay: "2027-12-29" })).toEqual(
      counted(1050, 0),
    );
  });

  it.each(BOTH)(
    "takes a missing answer for no, and names the payout (%s)",
    (provider) => {
      expect(figure(withPayout(), { provider })).toEqual(
        counted(0, 1050, ["po-1"]),
      );
    },
  );

  it.each(BOTH)(
    "names no question that can't change the day (%s)",
    (provider) => {
      for (const lastDay of ["2027-12-29", "2027-12-30"]) {
        expect(figure(withPayout(), { provider, lastDay })).toMatchObject({
          total: 1050,
          assumedNotOnStatement: [],
        });
      }

      expect(figure(withPayout(), { provider, lastDay: "2028-01-04" })).toEqual(
        counted(1050, 0),
      );
    },
  );

  const apart = (onBankStatement?: "no" | "yes") => [
    givenGift,
    release([left(), arrived()], 12),
    release([cameBack()], 13, {
      arrivalEntry: "sent_by_core",
      onBankStatement,
    }),
  ];

  it("joins the steps of a payout over its releases for Xero", () => {
    const provider = "xero";

    expect(figure(apart("no"), { provider })).toEqual(counted(0, 1050));
    expect(figure(apart("yes"), { provider })).toEqual(counted(0, 0));
    expect(figure(apart(), { provider })).toEqual(counted(0, 1050, ["po-1"]));
    expect(figure(apart("no"), { provider, lastDay: "2028-01-31" })).toEqual(
      counted(1050, 0),
    );
  });

  it("counts an arrival whose entry went to QuickBooks, whatever came later", () => {
    for (const answer of ["no", "yes", undefined] as const) {
      expect(figure(apart(answer))).toEqual(counted(0, 0));
    }
  });

  it("waits when two releases of a payout answer differently", () => {
    expect(
      why(
        [
          release([left(), arrived()], 12, { onBankStatement: "yes" }),
          ...apart("no").slice(2),
        ],
        { provider: "xero" },
      ),
    ).toEqual(["payout_answer_missing"]);
  });

  it("does not wait for answers that can't change the day", () => {
    const contradicted = [
      givenGift,
      release([left(), arrived()], 12, { onBankStatement: "yes" }),
      ...apart("no").slice(2),
    ];

    const asked = { provider: "xero" as const };

    expect(figure(contradicted, { ...asked, lastDay: "2027-12-10" })).toEqual(
      counted(1050, 0),
    );
    expect(figure(contradicted, { ...asked, lastDay: "2028-03-31" })).toEqual(
      counted(1050, 0),
    );
    expect(why(contradicted, { ...asked, lastDay: "2028-01-03" })).toEqual([
      "payout_answer_missing",
    ]);
  });

  it("takes the same answer on both releases for one answer", () => {
    const answered = (onBankStatement: "no" | "yes") => [
      givenGift,
      release([left(), arrived()], 12, { onBankStatement }),
      ...apart(onBankStatement).slice(2),
    ];

    expect(figure(answered("no"), { provider: "xero" })).toEqual(
      counted(0, 1050),
    );
    expect(figure(answered("no"))).toEqual(counted(0, 0));

    for (const provider of BOTH) {
      expect(figure(answered("yes"), { provider })).toEqual(counted(0, 0));
      expect(
        figure(answered("no"), { provider, lastDay: "2028-06-30" }),
      ).toEqual(counted(1050, 0));
    }
  });

  it("names a withdrawal without an answer too", () => {
    const taken = [left(), arrived(), cameBack()].map((step) =>
      takenFromBank(step),
    );

    for (const provider of BOTH) {
      expect(figure([release(taken)], { provider })).toEqual(
        counted(1050, -1050, ["po-1"]),
      );
    }
  });

  it("follows the accounting day of a payout that was moved", () => {
    const moved = [
      givenGift,
      release([
        left(),
        { ...arrived(1050, "2028-01-01"), happenedOn: "2027-12-31" },
      ]),
    ];

    expect(figure(moved, { provider: "xero" })).toEqual(counted(0, 1050));
    expect(figure(moved, { provider: "xero", lastDay: "2028-01-01" })).toEqual(
      counted(0, 0),
    );
  });
});

describe("the start of the figure", () => {
  const start = {
    day: "2027-11-30",
    atStripe: 200,
    onItsWay: 1050,
    inDisputes: 30,
  };

  it("adds each part, so that an old payout on its way ends at zero", () => {
    expect(figure([release([arrived(1050, "2027-12-02")])], { start })).toEqual(
      {
        outcome: "counted",
        atStripe: 200,
        onItsWay: 0,
        inDisputes: 30,
        total: 230,
        assumedNotOnStatement: [],
        beforeTheStart: [],
      },
    );
    expect(figure([], { start, lastDay: start.day })).toMatchObject({
      total: 1280,
    });
  });

  it("names the facts that it may hold already", () => {
    expect(
      figure(
        [release([left(1050, "2027-11-29"), arrived(1050, "2027-12-02")])],
        {
          start: { ...start, atStripe: 0, inDisputes: 0 },
        },
      ),
    ).toMatchObject({
      atStripe: -1050,
      onItsWay: 1050,
      beforeTheStart: ["po-1:payout_left"],
    });
    expect(
      figure(
        [
          { effects: [gift("on the day", "2027-11-30")] },
          { effects: [gift("after it", "2027-12-01")] },
        ],
        { start },
      ),
    ).toMatchObject({ beforeTheStart: ["on the day"] });
  });

  it("waits for a day before it", () => {
    expect(why([givenGift], { start, lastDay: "2027-11-29" })).toEqual([
      "before_the_start",
    ]);
  });
});

describe("what the figure refuses", () => {
  const [one] = givenGift.effects;

  if (one === undefined) {
    throw new Error("the fixture has no gift");
  }

  it("is what the entries refuse", () => {
    const cases: [ReleasedEffects["effects"], string][] = [
      [[{ ...one, currency: "cad" }], "foreign_currency"],
      [[{ ...one, amountScale: 3 }], "amount_scale_not_supported"],
      [
        [
          gift("a", "2027-12-05", GENERAL, 999_999_999_999_999),
          gift("b", "2027-12-05", GENERAL, 1),
        ],
        "amount_too_large",
      ],
      [[one, one], "effect_repeated"],
      [[one, gift("b", "2028-01-05", GENERAL)], "several_months"],
      [[one, arrived()], "several_kinds"],
      [[arrived(), cameBack(1050, "2028-01-04", "po-2")], "several_payouts"],
      [[{ ...arrived(), payoutAmount: 1 }], "payout_amount_differs"],
      [[arrived(), cameBack(400)], "payout_amount_differs"],
      [[arrived(), cameBack(1050, "2027-12-30")], "payout_days_out_of_order"],
      [[cameBack()], "payout_arrival_entry_missing"],
      [
        [
          effect("gift_posted", "b", "2027-12-05", [
            debit("processor_clearing", GENERAL, 50_000),
            credit("contribution_income", GENERAL, 100),
          ]),
        ],
        "effect_unbalanced",
      ],
    ];

    for (const [effects, reason] of cases) {
      for (const provider of BOTH) {
        expect(why([{ effects }], { provider })).toContain(reason);
      }

      expect(
        reasons(compileQuickBooksJournals(release(effects), quickBooks())),
      ).toContain(reason);
    }

    expect(why([givenGift, givenGift])).toEqual(["effect_repeated"]);
    expect(
      why([release([left(), neverArrived()], 12, { onBankStatement: "yes" })]),
    ).toEqual(["payout_arrival_missing"]);
  });

  it("compares the steps of a payout over its releases", () => {
    expect(
      why([
        release([left(), arrived()], 12),
        release([cameBack(400)], 13, {
          arrivalEntry: "sent_by_core",
          onBankStatement: "yes",
        }),
      ]),
    ).toEqual(["payout_amount_differs"]);
  });

  it("waits when a payout arrived at the bank and came back from inside, over its releases", () => {
    for (const provider of BOTH) {
      for (const releases of [
        [
          release([left(), neverArrived()], 12),
          release([arrived()], 13, { onBankStatement: "yes" }),
        ],
        [release([left(), arrived()], 12), release([neverArrived()], 13)],
        [
          release([left(), arrived()], 12),
          release([neverArrived()], 13, { onBankStatement: "no" }),
        ],
      ]) {
        expect(why([givenGift, ...releases], { provider })).toEqual([
          "payout_arrival_missing",
        ]);
      }
    }
  });

  it("compares a step inside Stripe with the payout's amount and direction", () => {
    const less = { ...left(400), payoutAmount: 1050 };
    const turned = { ...left(), lines: takenFromBank(left()).lines };
    const back = { ...neverArrived(400), payoutAmount: 1050 };

    for (const steps of [[less], [turned], [left(), back]]) {
      for (const provider of BOTH) {
        expect(why([release(steps)], { provider })).toEqual([
          "payout_amount_differs",
        ]);
      }

      expect(
        reasons(compileQuickBooksJournals(release(steps), quickBooks())),
      ).toEqual(["payout_amount_differs"]);
    }
  });

  it("is a day that is none", () => {
    for (const lastDay of ["2027-12", "", "31 December 2027", "2027-02-29"]) {
      expect(() => figure([givenGift], { lastDay })).toThrow(/date/iu);
    }
  });
});

describe("any history of payouts", () => {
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
      "back, no answer" as const,
      "back apart, yes" as const,
      "back apart, no" as const,
    ),
    returns: fc.integer({ min: 0, max: 40 }),
  });

  type Drawn = typeof drawnPayout extends fc.Arbitrary<infer One> ? One : never;

  const turned = (one: PayoutEffect, isTaken: boolean): PayoutEffect =>
    isTaken ? takenFromBank(one) : one;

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
      neverArrived(cents, dateAfter(arrivesOn), id),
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

      case "back, no answer": {
        return [release([start, middle, end], first)];
      }

      case "back, no":
      case "back, yes": {
        return [
          release([start, middle, end], first, {
            onBankStatement: drawn.fate === "back, no" ? "no" : "yes",
          }),
        ];
      }

      case "back apart, no":
      case "back apart, yes": {
        return [
          release([start, middle], first),
          release([end], first + 1, {
            arrivalEntry: "sent_by_core",
            onBankStatement: drawn.fate === "back apart, no" ? "no" : "yes",
          }),
        ];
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
        fc.record({
          atStripe: fc.integer({ min: -9999, max: 99_999 }),
          onItsWay: fc.integer({ min: -9999, max: 99_999 }),
          inDisputes: fc.nat({ max: 9999 }),
        }),
        (gifts, disputes, payouts, held) => {
          const start = { ...NOTHING_AT_START, ...held };
          const before = held.atStripe + held.onItsWay + held.inDisputes;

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

          const sentOrNothing = (outcome: JournalOutcome) => {
            if (outcome.outcome === "compiled") {
              return [outcome];
            }

            expect(reasons(outcome)[0]).toMatch(/_answer_missing$/u);

            return [];
          };

          const inQuickBooks = releases.flatMap((one) =>
            sentOrNothing(compileQuickBooksJournals(one, quickBooks())).flatMap(
              ({ journals }) => journals,
            ),
          );

          const inXero = releases.flatMap((one) =>
            sentOrNothing(compileXeroJournals(one, xero())),
          );

          const withdrawn = new Set(
            inXero.flatMap(({ withoutJournal }) =>
              withoutJournal.flatMap(({ because, factId }) =>
                because === "payout_came_back" ? [factId.split(":")[0]] : [],
              ),
            ),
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
            expect(
              figure(releases, { lastDay, provider: "quickbooks", start }),
            ).toMatchObject({
              outcome: "counted",
              total: before + heldOn(inQuickBooks, lastDay),
            });
            expect(
              figure(releases, { lastDay, provider: "xero", start }),
            ).toMatchObject({
              outcome: "counted",
              total:
                before +
                heldOn(
                  inXero.flatMap(({ journals }) => journals),
                  lastDay,
                ) -
                inXero
                  .flatMap(({ bankLines }) => bankLines)
                  .filter(
                    ({ countedOn, payoutId }) =>
                      countedOn <= lastDay && !withdrawn.has(payoutId),
                  )
                  .reduce((sum, { cents }) => sum + cents, 0),
            });
          }
        },
      ),
      { seed: 279, numRuns: 300 },
    );
  });
});
