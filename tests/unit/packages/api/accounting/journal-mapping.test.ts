import { describe, expect, it } from "vitest";

import { compareJournal } from "../../../../../packages/api/src/admin/accounting/journal-comparison";
import { compileQuickBooksJournals } from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import { fromXero, inXero as storedInXero, xeroLine } from "./journal-answers";
import {
  GENERAL,
  WATER,
  arrived,
  classOf,
  compiled,
  credit,
  debit,
  effect,
  fees,
  gift,
  gifts,
  only,
  optionOf,
  quickBooks,
  reasons,
  refunds,
  release,
  xero,
} from "./journal-fixture";

import type {
  JournalEffect,
  JournalMapping,
  ProviderAccount,
} from "../../../../../packages/api/src/admin/accounting/journal-input";

const one = [gift("gift-1", "2027-12-05")];

type Bindings = JournalMapping["accounts"];

const inQuickBooks = (
  effects: JournalEffect[],
  changes: Parameters<typeof quickBooks>[0] = {},
) => compileQuickBooksJournals(release(effects), quickBooks(changes));

const inXero = (
  effects: JournalEffect[],
  changes: Parameters<typeof xero>[0] = {},
) => compileXeroJournals(release(effects), xero(changes));

const waitsOf = (outcome: ReturnType<typeof inXero>) =>
  outcome.outcome === "waits"
    ? outcome.waits.map(({ reason, repair, subject }) => [
        reason,
        repair,
        subject,
      ])
    : [];

const withAccount = (
  accounts: Bindings,
  role: Bindings[number]["role"],
  change: Partial<ProviderAccount>,
): Bindings =>
  accounts.map((bound) =>
    bound.role === role
      ? { ...bound, account: { ...bound.account, ...change } }
      : bound,
  );

const accountOf = (accounts: Bindings, role: Bindings[number]["role"]) => {
  const found = accounts.find((bound) => bound.role === role);

  if (found === undefined) {
    throw new Error(`the fixture has no account for ${role}`);
  }

  return found;
};

describe("the account of Stripe balance", () => {
  it("is used for nothing else", () => {
    const qbo = quickBooks().accounts;
    const inX = xero().accounts;

    for (const role of ["contribution_income", "processor_fee"] as const) {
      expect(
        waitsOf(
          inQuickBooks(one, {
            accounts: withAccount(
              qbo,
              role,
              accountOf(qbo, "processor_clearing").account,
            ),
          }),
        ).map(([reason, repair]) => [reason, repair]),
      ).toEqual([["stripe_balance_shared", "mapping"]]);

      const { account } = accountOf(inX, "processor_clearing");

      expect(
        reasons(
          inXero(one, {
            accounts: withAccount(inX, role, {
              ...account,
              id: account.id.toUpperCase(),
            }),
          }),
        ),
      ).toEqual(["stripe_balance_shared"]);
    }

    expect(
      reasons(
        inQuickBooks([arrived()], {
          banks: quickBooks().banks.map((bank) => ({
            ...bank,
            account: { ...bank.account, id: "90" },
          })),
        }),
      ),
    ).toEqual(["stripe_balance_shared"]);
  });

  it("leaves other roles free to share one", () => {
    const qbo = quickBooks().accounts;

    expect(
      reasons(
        inQuickBooks(refunds, {
          accounts: withAccount(
            qbo,
            "refund",
            accountOf(qbo, "contribution_income").account,
          ),
        }),
      ),
    ).toEqual([]);
  });

  it.each(["Income", "Expense", "Equity", "Other Current Liability"])(
    "is no %s account in QuickBooks",
    (type) => {
      expect(
        waitsOf(
          inQuickBooks(one, {
            accounts: withAccount(quickBooks().accounts, "processor_clearing", {
              type,
            }),
          }),
        ),
      ).toEqual([
        [
          "stripe_balance_not_current_asset",
          "mapping",
          { role: "processor_clearing", accountId: "90" },
        ],
      ]);
    },
  );

  it.each(["REVENUE", "FIXED", "CURRLIAB"])(
    "is no %s account in Xero",
    (type) => {
      expect(
        reasons(
          inXero(one, {
            accounts: withAccount(xero().accounts, "processor_clearing", {
              type,
            }),
          }),
        ),
      ).toEqual(["stripe_balance_not_current_asset"]);
    },
  );

  it("is one account for all Funds", () => {
    const { accounts } = quickBooks();
    const balance = accountOf(accounts, "processor_clearing");
    const others = accounts.filter((bound) => bound !== balance);

    const forFund = (fundId: string | null, id: string) => ({
      ...balance,
      fundId,
      account: { ...balance.account, id },
    });

    for (const chosen of [
      [forFund(WATER, "90")],
      [forFund(WATER, "90"), forFund(GENERAL, "92")],
      [forFund(null, "90"), forFund(null, "92")],
    ]) {
      expect(
        waitsOf(inQuickBooks(gifts, { accounts: [...others, ...chosen] })),
      ).toEqual([
        ["stripe_balance_by_fund", "mapping", { role: "processor_clearing" }],
      ]);
    }

    expect(waitsOf(inQuickBooks(one, { accounts: others }))).toEqual([
      ["account_missing", "mapping", { role: "processor_clearing" }],
    ]);
  });
});

describe("an account without a code in Xero", () => {
  it("holds back only the release that uses it", () => {
    for (const code of [null, "  "]) {
      const accounts = withAccount(xero().accounts, "dispute_fee", { code });

      for (const effects of [gifts, [arrived()], refunds.slice(0, 1)]) {
        expect(reasons(inXero(effects, { accounts }))).toEqual([]);
      }

      expect(
        waitsOf(inXero(fees, { accounts })).map(([reason]) => reason),
      ).toEqual(["account_code_missing"]);
    }
  });
});

describe("tracking in Xero", () => {
  const fundWith = (...dimensions: ReturnType<typeof optionOf>[]) => ({
    funds: [{ fundId: WATER, label: "Clean Water", dimensions }],
  });

  const option = optionOf("501", "Clean Water");

  it("goes out by name only, and is known by ID", () => {
    const journal = only(
      inXero(one, fundWith({ ...option, name: 'A "named" option' })),
    );

    expect(journal.body).toContain(
      String.raw`"Tracking":[{"Name":"Fund","Option":"A \"named\" option"}]`,
    );
    expect(journal.body).not.toContain("TrackingOptionID");
    expect(journal.lines[0]?.dimensions).toEqual([
      `${option.categoryId}:${option.id}`,
    ]);
  });

  it.each([
    ["category", { categoryId: null }],
    ["name of the category", { categoryName: null }],
    ["name of the option", { name: " " }],
  ])("waits without the %s", (_, change) => {
    const outcome = compileXeroJournals(release(one), {
      ...xero(),
      funds: [
        {
          fundId: WATER,
          label: "Clean Water",
          dimensions: [{ ...option, ...change }],
        },
      ],
    });

    expect(waitsOf(outcome)).toEqual([
      ["dimension_missing", "mapping", { fundId: WATER }],
    ]);
  });

  it("takes one option of each category", () => {
    expect(
      reasons(
        inXero(one, fundWith(option, { ...option, id: "another", name: "B" })),
      ),
    ).toEqual(["dimension_ambiguous"]);
  });
});

describe("an organization in Australia", () => {
  it("waits in Xero until it was tried", () => {
    for (const country of ["AU", "au"]) {
      expect(
        waitsOf(inXero(one, { country })).map(([reason, repair]) => [
          reason,
          repair,
        ]),
      ).toEqual([["country_not_tried", "setup"]]);
    }

    for (const country of ["US", "NZ", "GB"]) {
      expect(reasons(inXero(one, { country }))).toEqual([]);
    }
  });
});

describe("a company whose country is not known", () => {
  it("waits in both systems, in the words of each", () => {
    for (const country of [null, "", " ", "Australia", "USA", "AUS", "U1"]) {
      expect(inXero(one, { country })).toMatchObject({
        outcome: "waits",
        waits: [
          {
            reason: "country_unknown",
            repair: "setup",
            words: "Xero did not say which country this organization is in.",
          },
        ],
      });
      expect(inQuickBooks(one, { country })).toMatchObject({
        outcome: "waits",
        waits: [
          {
            reason: "country_unknown",
            repair: "setup",
            words: "QuickBooks did not say which country this company is in.",
          },
        ],
      });
    }
  });
});

describe("account IDs in capitals", () => {
  const inCapitals = xero();

  const mapping = xero({
    accounts: inCapitals.accounts.map((bound) => ({
      ...bound,
      account: { ...bound.account, id: bound.account.id.toUpperCase() },
    })),
    trackingTransfersAccountId:
      inCapitals.trackingTransfersAccountId?.toUpperCase() ?? null,
  });

  it("are the same accounts when an entry is read back", () => {
    const sent = only(compileXeroJournals(release(gifts), mapping));

    expect(compareJournal(sent, fromXero())).toEqual([]);
    expect(
      compareJournal(
        sent,
        fromXero({
          JournalLines: [
            ...storedInXero.JournalLines,
            xeroLine(177.5, "999", "502"),
            xeroLine(-177.5, "999", "501"),
          ],
        }),
      ),
    ).toMatchObject([
      { what: "line_added", by: "provider" },
      { what: "line_added", by: "provider" },
    ]);
  });
});

describe("the Funds of the mapping", () => {
  const [water] = quickBooks().funds;

  if (water === undefined) {
    throw new Error("the fixture has no Fund");
  }

  it("name each Fund once", () => {
    for (const changes of [
      { funds: [water, water] },
      {
        fundsAre: "descriptions" as const,
        funds: [
          { ...water, dimensions: [] },
          { ...water, dimensions: [] },
        ],
      },
    ]) {
      expect(waitsOf(inQuickBooks(one, changes))).toEqual([
        ["fund_repeated", "mapping", { fundId: WATER }],
      ]);
    }
  });

  it("have names of their own where the name is all there is", () => {
    const funds = [WATER, GENERAL].map((fundId, index) => ({
      fundId,
      label: "Missions",
      dimensions: [classOf(String(501 + index))],
    }));

    expect(
      waitsOf(inQuickBooks(gifts, { fundsAre: "descriptions", funds })),
    ).toEqual([
      ["fund_names_equal", "mapping", { fundId: WATER }],
      ["fund_names_equal", "mapping", { fundId: GENERAL }],
    ]);
    expect(
      reasons(inQuickBooks(one, { fundsAre: "descriptions", funds })),
    ).toEqual([]);
    expect(JSON.stringify(inQuickBooks(gifts, { funds }))).toBe(
      JSON.stringify(
        inQuickBooks(gifts.toReversed(), { funds: funds.toReversed() }),
      ),
    );
    expect(reasons(inQuickBooks(gifts, { funds }))).toEqual([]);
  });
});

describe("what the words send a person to", () => {
  it("is the mapping for an account in another currency", () => {
    expect(
      waitsOf(
        inQuickBooks(one, {
          accounts: withAccount(quickBooks().accounts, "contribution_income", {
            currency: "CAD",
          }),
        }),
      ),
    ).toEqual([["account_in_other_currency", "mapping", { accountId: "40" }]]);
  });

  it("names the Tracking Transfers account too", () => {
    const outcome = inXero(one, {
      accounts: withAccount(xero().accounts, "processor_clearing", {
        systemAccount: "TRACKINGTRANSFERS",
      }),
    });

    expect(
      outcome.outcome === "waits"
        ? outcome.waits.map(({ words }) => words)
        : [],
    ).toEqual([expect.stringContaining("tracking transfers")]);
  });
});

describe("records that are refused", () => {
  const [known] = one;

  if (known === undefined) {
    throw new Error("the fixture has no gift");
  }

  it("for a scale of three decimals", () => {
    expect(reasons(inQuickBooks([{ ...known, amountScale: 3 }]))).toEqual([
      "amount_scale_not_supported",
    ]);
  });

  it("for Stripe balance that is only partly given by Fund", () => {
    expect(
      reasons(
        inQuickBooks([
          effect("gift_posted", "gift-1", "2027-12-05", [
            debit("processor_clearing", WATER, 500),
            debit("processor_clearing", null, 550),
            credit("contribution_income", WATER, 1050),
          ]),
        ]),
      ),
    ).toEqual(["effect_without_fund"]);
  });

  it("for a bank line in a gift", () => {
    expect(
      reasons(
        inQuickBooks([
          effect("gift_posted", "gift-1", "2027-12-05", [
            debit("bank", WATER, 1050),
            credit("contribution_income", WATER, 1050),
          ]),
        ]),
      ),
    ).toEqual(["effect_without_fund"]);
  });

  it("each with a wait of its own", () => {
    const uneven = (factId: string) =>
      effect("gift_posted", factId, "2027-12-05", [
        debit("processor_clearing", WATER, 1050),
        credit("contribution_income", WATER, 1049),
      ]);

    expect(waitsOf(inQuickBooks([uneven("gift-1"), uneven("gift-2")]))).toEqual(
      [
        ["effect_unbalanced", "source", { factId: "gift-1" }],
        ["effect_unbalanced", "source", { factId: "gift-2" }],
      ],
    );

    const withoutIncome = withAccount(
      quickBooks().accounts,
      "contribution_income",
      { active: false },
    );

    expect(
      waitsOf(
        inQuickBooks(one, {
          accounts: withAccount(withoutIncome, "processor_clearing", {
            active: false,
          }),
        }),
      ),
    ).toEqual([
      ["account_not_active", "provider", { accountId: "40" }],
      ["account_not_active", "provider", { accountId: "90" }],
    ]);
  });
});

describe("input that breaks the contract", () => {
  const [known] = one;

  if (known === undefined) {
    throw new Error("the fixture has no gift");
  }

  const given = release(one);

  it.each([
    [
      "a day that is none",
      { effects: [{ ...known, accountingDate: "2027-02-29" }] },
    ],
    [
      "a true day that is none",
      { effects: [{ ...known, happenedOn: "2027-13-01" }] },
    ],
    ["zero cents", { effects: [gift("gift-1", "2027-12-05", WATER, 0)] }],
    ["negative cents", { effects: [gift("gift-1", "2027-12-05", WATER, -1)] }],
    ["release zero", { sequence: 0 }],
    ["a link without https", { link: "http://admin.example.test/12" }],
  ])("throws for %s", (_, change) => {
    expect(() =>
      compileQuickBooksJournals({ ...given, ...change }, quickBooks()),
    ).toThrow(/Invalid|Too small|>/u);
  });

  it("throws for a Fund without a name", () => {
    expect(() =>
      compileQuickBooksJournals(given, {
        ...quickBooks(),
        funds: [{ fundId: WATER, label: "  ", dimensions: [] }],
      }),
    ).toThrow(/label/u);
  });

  it("writes the currency in capitals", () => {
    const { journals } = compiled(
      inQuickBooks(one, { currency: "usd", multicurrency: true }),
    );

    expect(journals[0]?.body).toContain('"CurrencyRef":{"value":"USD"}');
  });
});
