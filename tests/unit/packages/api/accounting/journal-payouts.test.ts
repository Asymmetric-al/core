import { describe, expect, it } from "vitest";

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
  left,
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
  const both = (onBankStatement?: "no" | "yes") =>
    release([left(), arrived(), cameBack()], 12, { onBankStatement });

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
          { onBankStatement: "yes" },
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
          { onBankStatement: "yes" },
        ),
        quickBooks(),
      ),
    );

    expect(journals.map(({ sources }) => sources)).toEqual([["b"], ["a"]]);
  });

  it("does not send an arrival that never reached the bank", () => {
    for (const outcome of inBoth(
      release([arrived()], 12, { onBankStatement: "no" }),
    )) {
      expect(reasons(outcome)).toEqual(["payout_return_missing"]);
    }

    expect(
      only(
        compileQuickBooksJournals(
          release([cameBack()], 13, {
            arrivalEntry: "sent_by_core",
            onBankStatement: "no",
          }),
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
    const isReturn = effects[0]?.event === "payout_returned";

    for (const outcome of inBoth(
      release(
        effects,
        12,
        isReturn
          ? { arrivalEntry: "sent_by_core", onBankStatement: "yes" }
          : {},
      ),
    )) {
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
