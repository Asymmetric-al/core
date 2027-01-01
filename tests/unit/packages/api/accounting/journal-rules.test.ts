import { describe, expect, it } from "vitest";

import {
  QUICKBOOKS_LIMITS,
  XERO_LIMITS,
} from "../../../../../packages/api/src/admin/accounting/journal-limits";
import { referenceFits } from "../../../../../packages/api/src/admin/accounting/journal-reference";
import { compileQuickBooksJournals } from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  CHECKING,
  ENTITY,
  GENERAL,
  WATER,
  compiled,
  credit,
  debit,
  fees,
  gifts,
  instantPayout,
  monthOfReleases,
  refunds,
  effect,
  only,
  payout,
  quickBooks,
  reasons,
  release,
  xero,
} from "./journal-fixture";

import type {
  JournalEffect,
  JournalRole,
  ProviderAccount,
} from "../../../../../packages/api/src/admin/accounting/journal-input";

const gift = (factId: string, date: string, fundId = WATER, amount = 1050) =>
  effect("gift_posted", factId, date, [
    debit("processor_clearing", fundId, amount),
    credit("contribution_income", fundId, amount, "with_donor_restrictions"),
  ]);

const dayIn = (timeZone: string, instant: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));

const manyFunds = (count: number) => {
  const ids = Array.from(
    { length: count },
    (_, index) => `fund-${String(index).padStart(4, "0")}`,
  );

  return {
    effects: ids.map((id, index) =>
      gift(`gift-${id}`, "2027-12-05", id, 1001 + index),
    ),
    funds: ids.map((id) => ({
      fundId: id,
      label: id,
      dimensions: [
        { categoryId: "category", id: `option-${id}`, active: true },
      ],
    })),
  };
};

describe("months and dates", () => {
  const cases: [string, string, string, string[]][] = [
    [
      "America/New_York",
      "2027-12-01T04:59:59Z",
      "2027-12-01T05:00:00Z",
      ["2027-11-30", "2027-12-01"],
    ],
    [
      "America/New_York",
      "2028-01-01T04:59:59Z",
      "2028-01-01T05:00:00Z",
      ["2027-12-31", "2028-01-01"],
    ],
    [
      "Pacific/Auckland",
      "2027-11-30T10:59:59Z",
      "2027-11-30T11:00:00Z",
      ["2027-11-30", "2027-12-01"],
    ],
    [
      "Pacific/Auckland",
      "2027-12-31T10:59:59Z",
      "2027-12-31T11:00:00Z",
      ["2027-12-31", "2028-01-01"],
    ],
    [
      "America/New_York",
      "2028-03-01T04:59:59Z",
      "2028-03-01T05:00:00Z",
      ["2028-02-29", "2028-03-01"],
    ],
  ];

  it.each(cases)(
    "in %s keeps two gifts a second apart in two months (%s)",
    (timeZone, before, after, dates) => {
      const first = gift("first", dayIn(timeZone, before));
      const second = gift("second", dayIn(timeZone, after));

      for (const compile of [
        (effects: JournalEffect[]) =>
          compileQuickBooksJournals(release(effects), quickBooks()),
        (effects: JournalEffect[]) =>
          compileXeroJournals(release(effects), xero()),
      ]) {
        expect(
          [[first], [second]].map((effects) => {
            const { date, month } = only(compile(effects));

            return [date, month];
          }),
        ).toEqual(dates.map((date) => [date, date.slice(0, 7)]));
        expect(reasons(compile([first, second]))).toEqual(["several_months"]);
      }
    },
  );

  it("dates an entry on the last day it covers, not on the last day of the month", () => {
    const journal = only(
      compileQuickBooksJournals(
        release([
          gift("late", "2027-12-09"),
          gift("early", "2027-12-02"),
          gift("middle", "2027-12-05"),
        ]),
        quickBooks(),
      ),
    );

    expect(journal.date).toBe("2027-12-09");
  });

  it("dates every part on the last day of the whole entry", () => {
    const { effects, funds } = manyFunds(150);

    const { journals } = compiled(
      compileXeroJournals(
        release([...effects, gift("late", "2027-12-31", "fund-0149")]),
        xero({ funds }),
      ),
    );

    expect(journals.map(({ date }) => date)).toEqual([
      "2027-12-31",
      "2027-12-31",
    ]);
  });

  it("does not date an entry on a day when a dispute was only opened", () => {
    const [opened, refund] = refunds;

    if (opened === undefined || refund === undefined) {
      throw new Error("the fixture has no dispute or refund");
    }

    expect(
      only(
        compileQuickBooksJournals(
          release([{ ...opened, accountingDate: "2027-12-30" }, refund]),
          quickBooks(),
        ),
      ).date,
    ).toBe("2027-12-20");
  });
});

describe("the same input in another order", () => {
  it("gives the same bytes", () => {
    const mapping = quickBooks();
    const tracked = xero();

    for (const { effects } of monthOfReleases) {
      const turned = effects
        .toReversed()
        .map((one) => ({ ...one, lines: one.lines.toReversed() }));

      expect(
        JSON.stringify(
          compileQuickBooksJournals(release(turned), {
            ...mapping,
            accounts: mapping.accounts.toReversed(),
            funds: mapping.funds.toReversed(),
          }),
        ),
      ).toBe(
        JSON.stringify(compileQuickBooksJournals(release(effects), mapping)),
      );
      expect(
        JSON.stringify(
          compileXeroJournals(release(turned), {
            ...tracked,
            accounts: tracked.accounts.toReversed(),
            funds: tracked.funds.toReversed(),
          }),
        ),
      ).toBe(JSON.stringify(compileXeroJournals(release(effects), tracked)));
    }
  });
});

describe("two tracking categories", () => {
  it("go out in the same order however the mapping lists them", () => {
    const withTwo = (categories: string[]) =>
      only(
        compileXeroJournals(
          release([gift("gift-1", "2027-12-05")]),
          xero({
            funds: [
              {
                fundId: WATER,
                label: "Clean Water",
                dimensions: categories.map((categoryId) => ({
                  categoryId,
                  id: `option-of-${categoryId}`,
                  active: true,
                })),
              },
            ],
          }),
        ),
      ).body;

    expect(withTwo(["second", "first"])).toBe(withTwo(["first", "second"]));
  });
});

describe("more lines than one entry takes", () => {
  it("parts by whole Funds, and each part balances", () => {
    const { effects, funds } = manyFunds(250);

    for (const { journals, limit } of [
      {
        journals: compiled(
          compileQuickBooksJournals(
            release(effects),
            quickBooks({
              funds: funds.map(({ dimensions, ...fund }) => ({
                ...fund,
                dimensions: dimensions.map((one) => ({
                  ...one,
                  categoryId: null,
                })),
              })),
            }),
          ),
        ).journals,
        limit: QUICKBOOKS_LIMITS.lines.max,
      },
      {
        journals: compiled(
          compileXeroJournals(release(effects), xero({ funds })),
        ).journals,
        limit: XERO_LIMITS.lines.max,
      },
    ]) {
      expect(journals).toHaveLength(3);
      expect(journals.map(({ reference }) => reference)).toEqual([
        "QNV6-12-2712G1",
        "QNV6-12-2712G2",
        "QNV6-12-2712G3",
      ]);
      expect(journals.map(({ part, parts }) => [part, parts])).toEqual([
        [1, 3],
        [2, 3],
        [3, 3],
      ]);

      const places = new Map<string, Set<number>>();

      for (const { lines, part } of journals) {
        expect(lines.length).toBeLessThanOrEqual(limit);
        expect(
          lines.reduce(
            (sum, { side, cents }) => sum + (side === "debit" ? cents : -cents),
            0,
          ),
        ).toBe(0);

        for (const { fundId } of lines) {
          if (fundId !== null) {
            places.set(fundId, (places.get(fundId) ?? new Set()).add(part));
          }
        }
      }

      expect(places.size).toBe(250);
      expect([...places.values()].every(({ size }) => size === 1)).toBe(true);
      expect(journals[1]?.lookup).toContain("QNV6-12-2712G2");
    }
  });

  it("says in the text which part it is", () => {
    const { effects, funds } = manyFunds(250);

    const { journals } = compiled(
      compileXeroJournals(release(effects), xero({ funds })),
    );

    expect(journals[1]?.lookup).toBe(
      "QNV6-12-2712G2 Gifts, December 2027, part 2 of 3. Asym release 12",
    );
  });
});

describe("references", () => {
  const references = (sequence: number, legalEntityId?: string) =>
    [gifts, refunds, fees, instantPayout].flatMap((effects) =>
      compiled(
        compileQuickBooksJournals(
          {
            ...release(effects, sequence),
            ...(legalEntityId !== undefined && { legalEntityId }),
          },
          quickBooks(),
        ),
      ).journals.map(({ reference }) => reference),
    );

  it("stay within 21 characters at the largest release", () => {
    const { effects, funds } = manyFunds(1000);

    const all = compiled(
      compileQuickBooksJournals(
        release(effects, 9_999_999),
        quickBooks({ funds }),
      ),
    ).journals.map(({ reference }) => reference);

    expect(new Set(all).size).toBe(11);
    expect(all.at(-1)).toBe("QNV6-9999999-2712G11");
    expect(referenceFits(ENTITY, 9_999_999)).toBe(true);
    expect(referenceFits(ENTITY, 10_000_000)).toBe(false);
  });

  it("never repeat between releases, kinds and legal entities", () => {
    const all = [
      ...references(1),
      ...references(12),
      ...references(112),
      ...references(1, "22222222-2222-4222-8222-222222222222"),
    ];

    expect(all).toHaveLength(16);
    expect(new Set(all).size).toBe(16);
  });

  it("refuses a release number that no longer fits", () => {
    expect(
      reasons(
        compileQuickBooksJournals(release(gifts, 10_000_000), quickBooks()),
      ),
    ).toEqual(["release_number_too_long"]);
  });

  it("gives Xero a text that a search can hold in quotes", () => {
    for (const effects of [gifts, refunds, fees]) {
      const { lookup, reference } = only(
        compileXeroJournals(release(effects, 9_999_999), xero()),
      );

      expect(lookup).toMatch(/^[A-Za-z0-9 ,.-]+$/u);
      expect(lookup.startsWith(`${reference} `)).toBe(true);
      expect(lookup.length).toBeLessThanOrEqual(XERO_LIMITS.narration.max);
    }
  });
});

describe("one release", () => {
  const inBoth = (effects: JournalEffect[]) => [
    reasons(compileQuickBooksJournals(release(effects), quickBooks())),
    reasons(compileXeroJournals(release(effects), xero())),
  ];

  it.each([
    ["gifts and fees", [...gifts, ...fees]],
    ["gifts and refunds", [...gifts, ...refunds]],
    ["fees and a payout", [...fees, ...instantPayout]],
  ])("is refused with %s together", (_, effects) => {
    expect(inBoth(effects)).toEqual([["several_kinds"], ["several_kinds"]]);
  });

  it("is refused with two payouts, even of one day", () => {
    expect(
      inBoth(
        ["po-a", "po-b"].map((id, index) =>
          payout("payout_arrived", id, "2027-12-05", 1050 + index, [
            debit("bank", GENERAL, 1050 + index),
            credit("payout_in_transit", GENERAL, 1050 + index),
          ]),
        ),
      ),
    ).toEqual([["several_payouts"], ["several_payouts"]]);
  });
});

describe("disputes", () => {
  const dispute = (
    event: "dispute_opened" | "dispute_won",
    fundId: string | null,
  ) =>
    effect(event, event, "2027-12-05", [
      debit("processor_dispute_receivable", WATER, 1050),
      credit("processor_clearing", fundId, 1050),
    ]);

  it("need no entry and no mapping while nothing is lost", () => {
    for (const fundId of [WATER, null]) {
      const outcome = compiled(
        compileXeroJournals(
          release([dispute("dispute_opened", fundId)]),
          xero({ accounts: [], funds: [] }),
        ),
      );

      expect(outcome.journals).toEqual([]);
      expect(outcome.withoutJournal).toEqual([
        { factId: "dispute_opened", because: "only_inside_stripe_balance" },
      ]);
    }
  });

  it("write only what was lost when part of the money came back", () => {
    const journal = only(
      compileXeroJournals(
        release([
          effect("dispute_won", "won", "2027-12-05", [
            debit("processor_clearing", WATER, 900),
            debit("dispute", WATER, 150),
            credit("processor_dispute_receivable", WATER, 1050),
          ]),
        ]),
        xero(),
      ),
    );

    expect(
      journal.lines.map(({ side, role, cents }) => [side, role, cents]),
    ).toEqual([
      ["debit", "dispute", 150],
      ["credit", "processor_clearing", 150],
    ]);
  });
});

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

  it("writes nothing when the payout came back before its entry was sent", () => {
    const both = release([
      payout("payout_arrived", "po-1", "2027-12-31", 1050, [
        debit("bank", GENERAL, 1050),
        credit("payout_in_transit", GENERAL, 1050),
      ]),
      payout("payout_returned", "po-1", "2028-01-04", 1050, [
        debit("processor_clearing", GENERAL, 1050),
        credit("bank", GENERAL, 1050),
      ]),
    ]);

    for (const outcome of [
      compiled(compileQuickBooksJournals(both, quickBooks())),
      compiled(compileXeroJournals(both, xero())),
    ]) {
      expect(outcome.journals).toEqual([]);
      expect(outcome.bankLines).toEqual([]);
      expect(outcome.withoutJournal).toEqual([
        { factId: "po-1:payout_arrived", because: "payout_came_back" },
        { factId: "po-1:payout_returned", because: "payout_came_back" },
      ]);
    }
  });
});

describe("what waits, and what to repair", () => {
  const waits = (
    effects: JournalEffect[],
    changes: Parameters<typeof quickBooks>[0] = {},
  ) => {
    const outcome = compileQuickBooksJournals(
      release(effects),
      quickBooks(changes),
    );

    return outcome.outcome === "waits" ? outcome.waits : [];
  };

  const replaced = (
    mapping: ReturnType<typeof xero> | ReturnType<typeof quickBooks>,
    role: JournalRole,
    change: Partial<ProviderAccount>,
  ) =>
    mapping.accounts.map((binding) =>
      binding.role === role
        ? { ...binding, account: { ...binding.account, ...change } }
        : binding,
    );

  const one = [gift("gift-1", "2027-12-05")];

  it("names the missing account, and every other problem with it", () => {
    expect(
      waits(one, {
        accounts: quickBooks().accounts.filter(
          ({ role }) => role !== "contribution_income",
        ),
        funds: [],
      }),
    ).toEqual([
      {
        reason: "account_missing",
        repair: "mapping",
        words: "Choose the account for this.",
        subject: { role: "contribution_income", fundId: WATER },
      },
      {
        reason: "fund_missing",
        repair: "mapping",
        words: "Say how this Fund appears in the accounting system.",
        subject: { fundId: WATER },
      },
    ]);
  });

  it("takes one account for each Fund, and refuses two answers for one", () => {
    const income = quickBooks().accounts.find(
      ({ role }) => role === "contribution_income",
    );

    if (income === undefined) {
      throw new Error("the fixture has no income account");
    }

    const water = {
      ...income,
      fundId: WATER,
      account: { ...income.account, id: "4001" },
    };

    const others = quickBooks().accounts.filter((bound) => bound !== income);
    const without = others.filter(({ role }) => role !== "contribution_income");

    expect(
      only(
        compileQuickBooksJournals(
          release(one),
          quickBooks({ accounts: [...without, water] }),
        ),
      ).lines.map(({ accountId }) => accountId),
    ).toEqual(["90", "4001"]);
    expect(
      waits(one, { accounts: [...quickBooks().accounts, water] }).map(
        ({ reason }) => reason,
      ),
    ).toEqual(["account_ambiguous"]);
  });

  it.each([
    ["a bank account", { type: "BANK" }],
    ["accounts receivable", { systemAccount: "DEBTORS" }],
    ["accounts payable", { systemAccount: "CREDITORS" }],
    ["retained earnings", { systemAccount: "RETAINEDEARNINGS" }],
    ["tracking transfers", { systemAccount: "TRACKINGTRANSFERS" }],
  ])("refuses %s in Xero", (_, change) => {
    expect(
      reasons(
        compileXeroJournals(
          release(one),
          xero({ accounts: replaced(xero(), "processor_clearing", change) }),
        ),
      ),
    ).toEqual(["account_not_allowed"]);
  });

  it.each(["Accounts Receivable", "Accounts Payable", "Bank"])(
    "refuses %s as Stripe balance in QuickBooks",
    (type) => {
      expect(
        waits(one, {
          accounts: replaced(quickBooks(), "processor_clearing", { type }),
        }).map(({ reason }) => reason),
      ).toEqual(["account_not_allowed"]);
    },
  );

  it("refuses an account, a class or an option that was archived", () => {
    expect(
      waits(one, {
        accounts: replaced(quickBooks(), "contribution_income", {
          active: false,
        }),
        funds: quickBooks().funds.map((fund) => ({
          ...fund,
          dimensions: fund.dimensions.map((used) => ({
            ...used,
            active: false,
          })),
        })),
      }).map(({ reason, repair }) => [reason, repair]),
    ).toEqual([
      ["account_not_active", "provider"],
      ["dimension_not_active", "provider"],
    ]);
  });

  it("refuses an account without a code in Xero", () => {
    expect(
      reasons(
        compileXeroJournals(
          release(one),
          xero({
            accounts: replaced(xero(), "contribution_income", { code: null }),
          }),
        ),
      ),
    ).toEqual(["account_code_missing"]);
  });

  it("refuses a Fund without a class, or with more than the system takes", () => {
    const withDimensions = (count: number) => ({
      funds: [
        {
          fundId: WATER,
          label: "Clean Water",
          dimensions: Array.from({ length: count }, (_, index) => ({
            categoryId: `category-${index}`,
            id: `option-${index}`,
            active: true,
          })),
        },
      ],
    });

    expect(waits(one, withDimensions(0)).map(({ reason }) => reason)).toEqual([
      "dimension_missing",
    ]);
    expect(waits(one, withDimensions(2)).map(({ reason }) => reason)).toEqual([
      "dimension_ambiguous",
    ]);
    expect(
      reasons(compileXeroJournals(release(one), xero(withDimensions(2)))),
    ).toEqual([]);
    expect(
      reasons(compileXeroJournals(release(one), xero(withDimensions(3)))),
    ).toEqual(["dimension_ambiguous"]);
  });

  it("refuses money in another currency or scale", () => {
    const [first] = one;

    if (first === undefined) {
      throw new Error("the fixture has no gift");
    }

    expect(
      waits([{ ...first, currency: "cad" }]).map(({ reason }) => reason),
    ).toEqual(["foreign_currency"]);
    expect(
      waits([{ ...first, amountScale: 0 }]).map(({ reason }) => reason),
    ).toEqual(["amount_scale_not_supported"]);
    expect(
      waits(one, {
        accounts: replaced(quickBooks(), "contribution_income", {
          currency: "CAD",
        }),
      }).map(({ reason, subject }) => [reason, subject.accountId]),
    ).toEqual([["foreign_currency", "40"]]);
  });

  it("refuses a record that does not balance by a cent", () => {
    expect(
      waits([
        effect("gift_posted", "gift-1", "2027-12-05", [
          debit("processor_clearing", WATER, 1050),
          credit("contribution_income", WATER, 1049),
        ]),
      ]),
    ).toMatchObject([
      { reason: "effect_unbalanced", subject: { factId: "gift-1" } },
    ]);
  });

  it("refuses a record that balances only across Funds", () => {
    const crossed = [
      effect("gift_posted", "gift-1", "2027-12-05", [
        debit("processor_clearing", WATER, 1050),
        credit("contribution_income", GENERAL, 1050),
      ]),
    ];

    expect(waits(crossed)).toMatchObject([
      { reason: "tracking_on_one_side", subject: { fundId: WATER } },
      { reason: "tracking_on_one_side", subject: { fundId: GENERAL } },
    ]);
    expect(reasons(compileXeroJournals(release(crossed), xero()))).toEqual([
      "tracking_on_one_side",
      "tracking_on_one_side",
    ]);
  });

  it("refuses a line without a Fund unless it is the Stripe balance", () => {
    expect(
      waits([
        effect("gift_posted", "gift-1", "2027-12-05", [
          debit("processor_clearing", WATER, 1050),
          credit("contribution_income", null, 1050),
        ]),
      ]).map(({ reason }) => reason),
    ).toEqual(["effect_without_fund"]);
  });

  it("refuses the same record twice", () => {
    expect(waits([...one, ...one]).map(({ reason }) => reason)).toEqual([
      "effect_repeated",
    ]);
  });

  it("refuses a payout without its bank account, or of another amount", () => {
    const arrived = payout("payout_arrived", "po-1", "2027-12-05", 1050, [
      debit("bank", GENERAL, 1050),
      credit("payout_in_transit", GENERAL, 1050),
    ]);

    expect(waits([arrived], { banks: [] })).toMatchObject([
      {
        reason: "bank_account_missing",
        subject: { destinationId: CHECKING },
      },
    ]);
    expect(
      waits([arrived], {
        banks: quickBooks().banks.map((bank) => ({
          ...bank,
          account: { ...bank.account, type: "Other Current Asset" },
        })),
      }).map(({ reason }) => reason),
    ).toEqual(["bank_account_expected"]);
    expect(
      waits([{ ...arrived, payoutAmount: 1051 }]).map(({ reason }) => reason),
    ).toEqual(["payout_amount_differs"]);
    expect(
      reasons(
        compileXeroJournals(
          release([{ ...arrived, payoutAmount: 1051 }]),
          xero(),
        ),
      ),
    ).toEqual(["payout_amount_differs"]);
  });

  it("refuses a QuickBooks company outside the United States", () => {
    expect(
      waits(one, { country: "CA" }).map(({ reason, repair }) => [
        reason,
        repair,
      ]),
    ).toEqual([["country_not_supported", "setup"]]);
    expect(waits(one, { country: "USA" })).toEqual([]);
  });

  it("refuses totals that a number can no longer hold exactly", () => {
    expect(
      waits([
        gift("gift-1", "2027-12-05", WATER, 999_999_999_999_999),
        gift("gift-2", "2027-12-05", WATER, 1),
      ]).map(({ reason }) => reason),
    ).toEqual(["amount_too_large"]);
  });

  it("throws on cents that are not whole", () => {
    expect(() =>
      compileQuickBooksJournals(
        release([gift("gift-1", "2027-12-05", WATER, 10.5)]),
        quickBooks(),
      ),
    ).toThrow(/int/u);
  });
});

describe("companies without classes", () => {
  it("names the Fund in the text and sends no class", () => {
    const journal = only(
      compileQuickBooksJournals(
        release([gift("gift-1", "2027-12-05")]),
        quickBooks({ fundsAre: "descriptions" }),
      ),
    );

    expect(journal.body).not.toContain("ClassRef");
    expect(journal.body).toContain("Gifts: Clean Water");
  });

  it("cuts a very long name without breaking a character", () => {
    const journal = only(
      compileQuickBooksJournals(
        release([gift("gift-1", "2027-12-05")]),
        quickBooks({
          funds: [
            {
              fundId: WATER,
              label: `${"x".repeat(992)}\u{1F30D} and more`,
              dimensions: [{ categoryId: null, id: "501", active: true }],
            },
          ],
        }),
      ),
    );

    expect(journal.lines[1]?.description).toBe(`Gifts: ${"x".repeat(992)}`);
    expect(QUICKBOOKS_LIMITS.description.max).toBe(1000);
  });

  it("names the currency when the company keeps several", () => {
    expect(
      only(
        compileQuickBooksJournals(
          release([gift("gift-1", "2027-12-05")]),
          quickBooks({ multicurrency: true }),
        ),
      ).body,
    ).toContain('"CurrencyRef":{"value":"USD"}');
  });
});
