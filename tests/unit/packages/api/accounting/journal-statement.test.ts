import { describe, expect, it } from "vitest";

import { compileQuickBooksJournals } from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  arrived,
  cameBack,
  compiled,
  left,
  neverArrived,
  only,
  quickBooks,
  reasons,
  release,
  takenFromBank,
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

const wordsIn = (outcome: JournalOutcome) =>
  outcome.outcome === "waits"
    ? outcome.waits.map(({ reason, repair, words }) => [reason, repair, words])
    : [];

const taken = (...steps: PayoutEffect[]) =>
  steps.map((step) => takenFromBank(step));

const ARRIVAL_MISSING = [
  "payout_arrival_missing",
  "source",
  "If the bank had this money, its arrival must be in this release, and a return must come out of the bank.",
];

describe("an answer that the records contradict", () => {
  it("waits when the bank had the money and no step touches the bank", () => {
    for (const steps of [[left(), neverArrived()], [left()]]) {
      for (const outcome of inBoth(
        release(steps, 12, { onBankStatement: "yes" }),
      )) {
        expect(wordsIn(outcome)).toEqual([ARRIVAL_MISSING]);
      }
    }
  });

  it("waits when it arrived and did not come back out of the bank", () => {
    for (const onBankStatement of ["yes", "no", undefined] as const) {
      for (const outcome of inBoth(
        release([left(), arrived(), neverArrived()], 12, { onBankStatement }),
      )) {
        expect(wordsIn(outcome)).toEqual([ARRIVAL_MISSING]);
      }
    }
  });

  it("waits when the arrival has its entry and no step touches the bank", () => {
    for (const outcome of inBoth(
      release([neverArrived()], 12, { arrivalEntry: "sent_by_core" }),
    )) {
      expect(reasons(outcome)).toEqual(["payout_arrival_missing"]);
    }
  });
});

describe("money that Stripe takes from the bank", () => {
  const steps = taken(left(), arrived(), cameBack());

  const shown = (outcome: JournalOutcome) =>
    compiled(outcome).journals.map(({ body, lines }) => [
      /"PrivateNote":"(?<title>[^.]+)\./u.exec(body)?.groups?.title,
      ...lines.map(({ description, role, side }) => [side, role, description]),
    ]);

  it("asks whether it ever left the bank account", () => {
    for (const outcome of inBoth(release(steps))) {
      expect(wordsIn(outcome)).toEqual([
        [
          "withdrawal_answer_missing",
          "source",
          "Stripe couldn’t take this money. Say whether it ever left the bank account.",
        ],
      ]);
    }

    for (const outcome of inBoth(release([left(), arrived(), cameBack()]))) {
      expect(wordsIn(outcome)).toEqual([
        [
          "payout_answer_missing",
          "source",
          "This payout came back. Say whether its money was ever in the bank account.",
        ],
      ]);
    }
  });

  it("has a title and a bank line of its own, and so has its failure", () => {
    expect(
      shown(
        compileQuickBooksJournals(
          release(steps, 12, { onBankStatement: "yes" }),
          quickBooks(),
        ),
      ),
    ).toEqual([
      [
        "Stripe withdrawal, December 2027",
        ["debit", "processor_clearing", "Stripe balance"],
        ["credit", "bank", "Stripe withdrawal from the bank"],
      ],
      [
        "Stripe withdrawal that failed, January 2028",
        ["debit", "bank", "Stripe withdrawal that failed"],
        ["credit", "processor_clearing", "Stripe balance"],
      ],
    ]);
    expect(
      shown(
        compileQuickBooksJournals(
          release([left(), arrived(), cameBack()], 12, {
            onBankStatement: "yes",
          }),
          quickBooks(),
        ),
      ),
    ).toEqual([
      [
        "Payout, December 2027",
        ["debit", "bank", "Payout to the bank"],
        ["credit", "processor_clearing", "Stripe balance"],
      ],
      [
        "Payout that came back, January 2028",
        ["debit", "processor_clearing", "Stripe balance"],
        ["credit", "bank", "Payout that came back"],
      ],
    ]);
  });

  it("needs no entry when the bank refused it", () => {
    for (const outcome of inBoth(
      release(steps, 12, { onBankStatement: "no" }),
    )) {
      const { bankLines, journals } = compiled(outcome);

      expect([journals, bankLines]).toEqual([[], []]);
    }
  });

  it("has words of its own for every record that is missing", () => {
    const wordsOf = (
      effects: PayoutEffect[],
      stated: Parameters<typeof release>[2],
    ) => inBoth(release(effects, 12, stated)).map((one) => wordsIn(one));

    const twice = (reason: string, words: string) => [
      [[reason, "source", words]],
      [[reason, "source", words]],
    ];

    expect(wordsOf(taken(arrived()), { onBankStatement: "no" })).toEqual(
      twice(
        "withdrawal_return_missing",
        "This money never left the bank account, but the record that Stripe couldn’t take it is missing.",
      ),
    );
    expect(wordsOf([arrived()], { onBankStatement: "no" })).toEqual(
      twice(
        "payout_return_missing",
        "This payout never reached the bank, but the record of its return is missing.",
      ),
    );
    expect(
      wordsOf(taken(left(), neverArrived()), { onBankStatement: "yes" }),
    ).toEqual(
      twice(
        "withdrawal_arrival_missing",
        "If this money left the bank account, that must be in this release, and a return must go back into the bank.",
      ),
    );
    expect(wordsOf(taken(cameBack()), { onBankStatement: "yes" })).toEqual(
      twice(
        "withdrawal_arrival_entry_missing",
        "This money went back to the bank. Say who made the entry for the day it left.",
      ),
    );
    expect(wordsOf([cameBack()], { onBankStatement: "yes" })).toEqual(
      twice(
        "payout_arrival_entry_missing",
        "This payout came back from the bank. Say who made the entry of its arrival.",
      ),
    );
  });
});

describe("a return in a later release", () => {
  const back = (
    onBankStatement?: "no" | "yes",
    arrivalEntry?: JournalRelease["arrivalEntry"],
  ) => release([cameBack()], 13, { arrivalEntry, onBankStatement });

  it("waits until the release says who made the entry of the arrival", () => {
    for (const given of [
      back("yes"),
      back("no"),
      release([left(), cameBack()], 13, { onBankStatement: "yes" }),
    ]) {
      for (const outcome of inBoth(given)) {
        expect(reasons(outcome)).toEqual(["payout_arrival_entry_missing"]);
      }
    }
  });

  it("is one entry in QuickBooks, whoever made the first and whatever the bank shows", () => {
    for (const given of [
      back("yes", "sent_by_core"),
      back("no", "sent_by_core"),
      back(undefined, "sent_by_core"),
      back("yes", "booked_by_other_owner"),
    ]) {
      expect(only(compileQuickBooksJournals(given, quickBooks())).date).toBe(
        "2028-01-04",
      );
    }
  });

  it("gives Xero a bank line only when the statement has one", () => {
    const inXero = (answer?: "no" | "yes") =>
      compileXeroJournals(back(answer, "sent_by_core"), xero());

    expect(compiled(inXero("yes")).bankLines).toMatchObject([
      { date: "2028-01-04", cents: -1050 },
    ]);
    expect(compiled(inXero("no"))).toMatchObject({
      journals: [],
      bankLines: [],
      withoutJournal: [
        { factId: "po-1:payout_returned", because: "payout_came_back" },
      ],
    });
    expect(reasons(inXero())).toEqual(["payout_answer_missing"]);
  });

  it("waits when the arrival has its entry already and is here again", () => {
    for (const outcome of inBoth(
      release([arrived(), cameBack()], 13, {
        arrivalEntry: "sent_by_core",
        onBankStatement: "yes",
      }),
    )) {
      expect(reasons(outcome)).toEqual(["payout_arrival_entry_repeated"]);
    }

    for (const outcome of inBoth(
      release(taken(arrived()), 13, { arrivalEntry: "sent_by_core" }),
    )) {
      expect(reasons(outcome)).toEqual(["withdrawal_arrival_entry_repeated"]);
    }

    for (const outcome of inBoth(
      release([left(), arrived()], 13, {
        arrivalEntry: "booked_by_other_owner",
      }),
    )) {
      expect(reasons(outcome)).toEqual(["payout_arrival_entry_repeated"]);
    }
  });
});

describe("the steps of one payout", () => {
  it("have one amount", () => {
    for (const steps of [
      [arrived(1050), cameBack(400)],
      [left(1050), arrived(900), cameBack(900)],
    ]) {
      for (const onBankStatement of ["no", "yes"] as const) {
        for (const outcome of inBoth(release(steps, 12, { onBankStatement }))) {
          expect(reasons(outcome)).toEqual(["payout_amount_differs"]);
        }
      }
    }
  });

  it("come in order, and may share a day", () => {
    const cases: [PayoutEffect[], string[]][] = [
      [
        [left(1050, "2028-01-01"), arrived(), cameBack()],
        ["payout_days_out_of_order"],
      ],
      [[arrived(), cameBack(1050, "2027-12-30")], ["payout_days_out_of_order"]],
      [[left(), arrived(1050, "2027-12-29")], ["payout_days_out_of_order"]],
      [
        [
          left(1050, "2027-10-29"),
          arrived(1050, "2027-11-06"),
          cameBack(1050, "2027-10-31"),
        ],
        ["payout_days_out_of_order"],
      ],
      [
        [
          cameBack(1050, "2027-12-31"),
          arrived(1050, "2027-12-31"),
          left(1050, "2027-12-31"),
        ],
        [],
      ],
    ];

    for (const [steps, expected] of cases) {
      const hasReturn = steps.some(({ event }) => event === "payout_returned");

      for (const outcome of inBoth(
        release(steps, 12, hasReturn ? { onBankStatement: "yes" } : {}),
      )) {
        expect(reasons(outcome)).toEqual(expected);
      }
    }
  });
});

describe("an expected bank line of a payout that was moved", () => {
  it("stands on the day of the statement, with the accounting day beside it", () => {
    const moved = {
      ...arrived(1050, "2028-01-01"),
      happenedOn: "2027-12-31",
    };

    expect(
      compiled(compileXeroJournals(release([moved]), xero())).bankLines,
    ).toMatchObject([
      { date: "2027-12-31", countedOn: "2028-01-01", cents: 1050 },
    ]);

    const movedBack = {
      ...cameBack(1050, "2028-02-01"),
      happenedOn: "2028-01-31",
    };

    expect(
      compiled(
        compileXeroJournals(
          release([movedBack], 13, {
            arrivalEntry: "sent_by_core",
            onBankStatement: "yes",
          }),
          xero(),
        ),
      ).bankLines,
    ).toMatchObject([
      { date: "2028-01-31", countedOn: "2028-02-01", cents: -1050 },
    ]);
  });
});

describe("a release without records", () => {
  it("is refused, so that it can't look finished", () => {
    expect(() => inBoth(release([]))).toThrow(/effects/u);
  });
});
