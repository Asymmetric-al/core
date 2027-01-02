import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { readRow } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { booksSince, month } from "./accounting-periods-harness";
import { fillBooks } from "./accounting-reports-harness";
import type { BookEntry, BookLine } from "./accounting-reports-harness";
import {
  accountFor,
  accountsOf,
  addFund,
  adding,
  change,
  designate,
  designating,
  retiring,
} from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";

export const OPENED = month(-20);

export const FIRST_YEAR_END = month(-9);

export const SECOND_YEAR = month(-8);

export const LAST_MONTH = month(-1);

export const dollars = (amount: number) => Math.round(amount * 100);

export const WITH = "with_donor_restrictions";

export const WITHOUT = "without_donor_restrictions";

const applied = (answer: unknown) => {
  if (readRow(answer).outcome !== "applied") {
    throw new Error(`Expected a change: ${JSON.stringify(answer)}`);
  }
};

export async function namedFund(db: Client, org: Org, name: string) {
  const fund = await addFund(db, org);
  await db.query("UPDATE public.funds SET name = $2 WHERE id = $1", [
    fund,
    name,
  ]);

  return fund;
}

async function numbered(db: Client, org: Org, number: string) {
  const one = (await accountsOf(db, org)).find(
    (account) => account.number === number,
  );

  if (!one) {
    throw new Error(`Expected account ${number}`);
  }

  return {
    id: String(one.account_id),
    revision: Number(one.revision),
    accountRole: String(one.account_role),
  };
}

export async function chartFor(db: Client, org: Org) {
  applied(await change(db, org, adding(org)));
  applied(
    await change(
      db,
      org,
      adding(org, {
        p_chart_role: "expense",
        p_number: "5100",
        p_name: "Travel",
      }),
    ),
  );

  return {
    bank: await numbered(db, org, "1000"),
    savings: await numbered(db, org, "1010"),
    clearing: await accountFor(db, org, "processor_clearing"),
    owed: await accountFor(db, org, "due_from_other_funds"),
    owes: await accountFor(db, org, "due_to_other_funds"),
    accrued: await accountFor(db, org, "accrued_expense"),
    opening: await accountFor(db, org, "net_assets_without_donor_restrictions"),
    openingWith: await accountFor(
      db,
      org,
      "net_assets_with_donor_restrictions",
    ),
    gifts: await accountFor(db, org, "contribution_income"),
    refunds: await accountFor(db, org, "refund"),
    releases: await accountFor(db, org, "release_from_restriction"),
    expense: await numbered(db, org, "5000"),
    travel: await numbered(db, org, "5100"),
    fees: await accountFor(db, org, "processor_fee"),
  };
}

export type Chart = Awaited<ReturnType<typeof chartFor>>;

export async function openedEarlier(db: Client, org: Org, opened: string) {
  await role(db, null);
  await db.query(
    "ALTER TABLE private.accounting_native_preparations DISABLE TRIGGER accounting_native_preparations_no_mutate",
  );
  await db.query(
    "UPDATE private.accounting_native_preparations SET opening_date = $2 WHERE tenant_id = $1",
    [org.tenant, opened],
  );
  await db.query(
    "ALTER TABLE private.accounting_native_preparations ENABLE ALWAYS TRIGGER accounting_native_preparations_no_mutate",
  );
}

export async function emptyBook(db: Client, opened = OPENED) {
  const org = await booksSince(db, 8);
  await openedEarlier(db, org, opened);
  const general = await namedFund(db, org, "General");
  const relief = await namedFund(db, org, "Relief");

  return { org, general, relief, chart: await chartFor(db, org) };
}

export type Book = Awaited<ReturnType<typeof emptyBook>>;

export function sampleEntries({ chart, general, relief }: Book): BookEntry[] {
  const at =
    (fund: string) =>
    (
      account: keyof Chart,
      amount: number,
      extra: Pick<BookLine, "restriction" | "purpose"> = {},
    ): BookLine => ({
      account: chart[account],
      fund,
      cents: dollars(amount),
      ...extra,
    });

  const g = at(general);
  const r = at(relief);
  const free = { restriction: WITHOUT };
  const bound = { restriction: WITH };
  const spent = (purpose: string) => ({ ...free, purpose });
  const wrongTrip = randomUUID();
  const wrongBill = randomUUID();

  return [
    {
      date: OPENED,
      origin: "opening",
      lines: [
        g("bank", 10_000),
        g("opening", -10_000, free),
        r("bank", 4000),
        r("openingWith", -4000, bound),
      ],
    },
    {
      date: month(-15),
      lines: [
        g("clearing", 3000),
        g("gifts", -3000, free),
        r("clearing", 2000),
        r("gifts", -2000, bound),
      ],
    },
    {
      date: month(-15),
      lines: [
        g("bank", 3000),
        g("clearing", -3000),
        r("bank", 2000),
        r("clearing", -2000),
      ],
    },
    {
      id: wrongTrip,
      date: month(-14),
      origin: "by_hand",
      lines: [g("travel", 500, spent("program")), g("bank", -500)],
    },
    {
      date: month(-13),
      origin: "by_hand",
      reverses: wrongTrip,
      lines: [g("travel", -500, spent("program")), g("bank", 500)],
    },
    {
      date: month(-13),
      origin: "by_hand",
      lines: [g("travel", 450, spent("program")), g("bank", -450)],
    },
    {
      date: month(-12),
      origin: "by_hand",
      lines: [g("savings", 1000), g("bank", -1000)],
    },
    {
      date: month(-7),
      lines: [g("owed", 600), g("bank", -600), r("bank", 600), r("owes", -600)],
    },
    {
      date: month(-6),
      lines: [
        g("clearing", 1500),
        g("gifts", -1500, free),
        r("clearing", 800),
        r("gifts", -800, bound),
      ],
    },
    {
      date: month(-5),
      lines: [g("refunds", 100, free), g("clearing", -100)],
    },
    {
      date: month(-5),
      origin: "by_hand",
      lines: [g("expense", 900, spent("shared_cost_pool")), g("bank", -900)],
    },
    {
      date: month(-5),
      origin: "by_hand",
      lines: [
        g("expense", 300, spent("management")),
        g("expense", 100, spent("fundraising")),
        g("expense", -400, spent("shared_cost_pool")),
      ],
    },
    {
      date: month(-4),
      origin: "by_hand",
      lines: [r("expense", 1200, spent("program")), r("bank", -1200)],
    },
    {
      date: month(-4),
      lines: [r("releases", 1200, bound), r("releases", -1200, free)],
    },
    {
      date: month(-4),
      lines: [g("fees", 40, spent("management")), g("clearing", -40)],
    },
    {
      id: wrongBill,
      date: month(-3),
      origin: "by_hand",
      lines: [g("expense", 200, spent("management")), g("accrued", -200)],
    },
    {
      date: month(-2),
      origin: "by_hand",
      reverses: wrongBill,
      lines: [g("expense", -200, spent("management")), g("accrued", 200)],
    },
    {
      date: month(-2),
      origin: "by_hand",
      lines: [g("expense", 250, spent("management")), g("accrued", -250)],
    },
  ];
}

export async function sampleBook(db: Client) {
  const book = await emptyBook(db);
  applied(await change(db, book.org, retiring(book.org, book.chart.savings)));
  await fillBooks(db, book.org, sampleEntries(book));
  applied(await change(db, book.org, retiring(book.org, book.chart.travel)));

  for (const [p_name, amount] of [
    ["Building repairs", 15_000],
    ["Rainy days", 1000],
  ] as const) {
    applied(
      await designate(
        db,
        book.org,
        designating(book.org, {
          p_name,
          p_amount_cents: dollars(amount),
          p_decided_on: month(-6),
        }),
      ),
    );
  }

  await role(db, null);

  return book;
}
