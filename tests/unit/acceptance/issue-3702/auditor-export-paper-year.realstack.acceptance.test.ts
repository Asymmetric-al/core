import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  financialPosition,
  trialBalance,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import { readBack } from "../../packages/api/accounting/auditor-export-reader";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { booksSince, month } from "./accounting-periods-harness";
import {
  WITH,
  WITHOUT,
  chartFor,
  dollars,
  namedFund,
  openedEarlier,
} from "./accounting-reports-book";
import type { Chart } from "./accounting-reports-book";
import { fillBooks, reportOf } from "./accounting-reports-harness";
import type { BookEntry, BookLine } from "./accounting-reports-harness";
import {
  YEAR as SHORT_YEAR,
  made,
  namedAs,
  regionsOf,
} from "./auditor-export-harness";
import { day, desk, lastDay, moved } from "./bank-reconciliation-harness";
import { CONFIRMED, closedForGood, fillSlots } from "./hard-close-harness";
import { assigned } from "./missionary-gifts-harness";
import { OPENED_WITH, reconciledWith, yearEndsWith } from "./year-end-harness";

const OPENED = -13;

const YEAR = month(-12);

const MONTHS = Array.from({ length: 13 }, (_, index) => month(OPENED + index));

type Row = Record<string, string>;

const NOTHING = "0.00";

const TRIAL_BALANCE = [
  [
    "",
    "Results of earlier years",
    "gen",
    WITHOUT,
    "-1000.25",
    NOTHING,
    NOTHING,
    "-1000.25",
  ],
  [
    "1000",
    "Bank account",
    "withheld",
    "not_applicable",
    NOTHING,
    "3000.00",
    "1234.56",
    "1765.44",
  ],
  [
    "1000",
    "Bank account",
    "gen",
    "not_applicable",
    "11000.25",
    NOTHING,
    "525.40",
    "10474.85",
  ],
  [
    "1000",
    "Bank account",
    "rel",
    "not_applicable",
    "4000.00",
    "2500.10",
    "1000.10",
    "5500.00",
  ],
  [
    "3000",
    "Net assets without donor restrictions",
    "gen",
    WITHOUT,
    "-10000.00",
    NOTHING,
    NOTHING,
    "-10000.00",
  ],
  [
    "3100",
    "Net assets with donor restrictions",
    "rel",
    WITH,
    "-4000.00",
    NOTHING,
    NOTHING,
    "-4000.00",
  ],
  [
    "4000",
    "Contributions",
    "withheld",
    WITHOUT,
    NOTHING,
    NOTHING,
    "3000.00",
    "-3000.00",
  ],
  [
    "4000",
    "Contributions",
    "rel",
    WITH,
    NOTHING,
    NOTHING,
    "2500.10",
    "-2500.10",
  ],
  [
    "4900",
    "Net assets released from restrictions",
    "rel",
    WITH,
    NOTHING,
    "1000.10",
    NOTHING,
    "1000.10",
  ],
  [
    "4900",
    "Net assets released from restrictions",
    "rel",
    WITHOUT,
    NOTHING,
    NOTHING,
    "1000.10",
    "-1000.10",
  ],
  [
    "5000",
    "Expenses",
    "withheld",
    WITHOUT,
    NOTHING,
    "1234.56",
    NOTHING,
    "1234.56",
  ],
  ["5000", "Expenses", "gen", WITHOUT, NOTHING, "75.40", NOTHING, "75.40"],
  ["5000", "Expenses", "rel", WITHOUT, NOTHING, "1000.10", NOTHING, "1000.10"],
  ["5100", "Travel", "gen", WITHOUT, NOTHING, "450.00", NOTHING, "450.00"],
];

const JOURNAL = [
  ["1", month(-12), "1000", "rel", "", "", "2500.10", ""],
  ["1", month(-12), "4000", "rel", "", "", "", "2500.10"],
  ["2", day(-10, 3), "1000", "withheld", "", "", "3000.00", ""],
  ["2", day(-10, 3), "4000", "withheld", "", "", "", "3000.00"],
  ["3", day(-9, 4), "5000", "withheld", "program", "withheld", "1234.56", ""],
  ["3", day(-9, 4), "1000", "withheld", "", "", "", "1234.56"],
  ["4", day(-8, 4), "5100", "gen", "program", "europe", "450.00", ""],
  ["4", day(-8, 4), "1000", "gen", "", "", "", "450.00"],
  [
    "5",
    day(-7, 4),
    "5000",
    "rel",
    "program",
    "sub_saharan_africa",
    "1000.10",
    "",
  ],
  ["5", day(-7, 4), "1000", "rel", "", "", "", "1000.10"],
  ["6", day(-7, 4), "4900", "rel", "", "", "1000.10", ""],
  ["6", day(-7, 4), "4900", "rel", "", "", "", "1000.10"],
  ["7", lastDay(-1), "5000", "gen", "management", "united_states", "75.40", ""],
  ["7", lastDay(-1), "1000", "gen", "", "", "", "75.40"],
];

const cellsOf = (rows: readonly Row[] | undefined, ...columns: string[]) =>
  (rows ?? []).map((row) => columns.map((column) => row[column]));

const centsIn = (cell: string | undefined) => {
  const said = /^(?<sign>-?)(?<whole>\d+)\.(?<part>\d{2})$/u.exec(cell ?? "");

  if (!said?.groups) {
    throw new Error(`Expected an amount with two digits: ${cell}`);
  }

  const { sign, whole, part } = said.groups;

  return Number(`${sign}${whole}${part}`);
};

const sumOf = (rows: readonly Row[], column: string) =>
  rows.reduce((sum, row) => sum + centsIn(row[column]), 0);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the auditor's export of a year worked by hand",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const entriesOf = (
      chart: Chart,
      funds: { general: string; relief: string; worker: string },
    ): BookEntry[] => {
      const at =
        (fund: string) =>
        (
          account: keyof Chart,
          amount: number,
          extra: Partial<BookLine> = {},
        ): BookLine => ({
          account: chart[account],
          fund,
          cents: dollars(amount),
          ...extra,
        });

      const g = at(funds.general);
      const r = at(funds.relief);
      const w = at(funds.worker);
      const free = { restriction: WITHOUT };
      const bound = { restriction: WITH };

      const spent = (purpose: string, region: string) => ({
        ...free,
        purpose,
        region,
      });

      return [
        {
          date: month(-13),
          origin: "opening",
          lines: [
            g("bank", 10_000),
            g("opening", -10_000, free),
            r("bank", 4000),
            r("openingWith", -4000, bound),
          ],
        },
        {
          date: day(-13, 5),
          lines: [g("bank", 1200.5), g("gifts", -1200.5, free)],
        },
        {
          date: day(-13, 9),
          origin: "by_hand",
          lines: [
            g("travel", 200.25, spent("program", "united_states")),
            g("bank", -200.25),
          ],
        },
        {
          date: month(-12),
          lines: [r("bank", 2500.1), r("gifts", -2500.1, bound)],
        },
        {
          date: day(-10, 3),
          lines: [w("bank", 3000), w("gifts", -3000, free)],
        },
        {
          date: day(-9, 4),
          origin: "by_hand",
          reason: "=HYPERLINK(A1)",
          reference: "@SUM(A1)",
          lines: [
            w("expense", 1234.56, spent("program", "sub_saharan_africa")),
            w("bank", -1234.56),
          ],
        },
        {
          date: day(-8, 4),
          origin: "by_hand",
          reason: 'He said "yes", then left',
          reference: "-12",
          lines: [
            g("travel", 450, spent("program", "europe")),
            g("bank", -450),
          ],
        },
        {
          date: day(-7, 4),
          origin: "by_hand",
          reason: "\u200Fשולם במזומן",
          reference: "+49 30 1234",
          lines: [
            r("expense", 1000.1, spent("program", "sub_saharan_africa")),
            r("bank", -1000.1),
          ],
        },
        {
          date: day(-7, 4),
          lines: [r("releases", 1000.1, bound), r("releases", -1000.1, free)],
        },
        {
          date: lastDay(-1),
          origin: "by_hand",
          lines: [
            g("expense", 75.4, spent("management", "united_states")),
            g("bank", -75.4),
          ],
        },
        {
          date: month(0),
          origin: "by_hand",
          lines: [
            g("expense", 999.99, spent("management", "united_states")),
            g("bank", -999.99),
          ],
        },
      ];
    };

    async function paperYear() {
      const org = await booksSince(db, 8);
      await yearEndsWith(db, org, month(OPENED));
      await openedEarlier(db, org, month(OPENED));
      await fillSlots(db);
      const general = await namedFund(db, org, "General");
      const relief = await namedFund(db, org, "Relief, food");
      const worker = await namedFund(db, org, "Worker of the north");
      const ada = await addMissionary(db, org, "Ada Field");
      await assigned(db, org, { [ada]: worker });
      await role(db, null);
      await db.query(
        "UPDATE public.funds SET fund_code = CASE id WHEN $1 THEN 'gen' WHEN $2 THEN 'rel' ELSE 'workers-own' END WHERE id IN ($1, $2, $3)",
        [general, relief, worker],
      );
      await namedAs(db, org.finance, "Ruth Bell");
      const chart = await chartFor(db, org);

      const ids = await fillBooks(
        db,
        org,
        entriesOf(chart, { general, relief, worker }),
      );

      await closedForGood(db, org, ...MONTHS);

      return { org, general, relief, worker, chart, ids };
    }

    describe("when every month is hard closed", () => {
      let books: Awaited<ReturnType<typeof paperYear>>;
      let back: ReturnType<typeof readBack>;

      beforeAll(async () => {
        await db.query("BEGIN");
        books = await paperYear();
        back = readBack((await made(db, books.org, YEAR)).zip);
      }, 300_000);

      afterAll(async () => {
        await db.query("ROLLBACK");
      });

      it("holds the trial balance of the paper", () => {
        expect(
          cellsOf(
            back.files["trial-balance.csv"],
            "account_number",
            "account_name",
            "fund_code",
            "donor_restriction",
            "opening",
            "debits",
            "credits",
            "end",
          ),
        ).toStrictEqual(TRIAL_BALANCE);
      });

      it("holds every line of the year and none of another", () => {
        expect(
          cellsOf(
            back.files["lines.csv"],
            "entry_number",
            "entry_date",
            "account_number",
            "fund_code",
            "function",
            "region",
            "debit",
            "credit",
          ),
        ).toStrictEqual(JOURNAL);
      });

      it("adds up from the lines to the trial balance, and to nothing at both ends", () => {
        const { "lines.csv": lines = [], "trial-balance.csv": trial = [] } =
          back.files;

        const PLACE = ["account_id", "fund_id", "donor_restriction"];
        const placeOf = (row: Row) => cellsOf([row], ...PLACE).join(" ");
        const inLines = new Map<string, number>();

        for (const line of lines) {
          const place = placeOf(line);

          const cents =
            centsIn(line.debit || NOTHING) - centsIn(line.credit || NOTHING);

          inLines.set(place, (inLines.get(place) ?? 0) + cents);
        }

        const inTrial = new Map(
          trial.flatMap((row) => {
            const cents = centsIn(row.debits) - centsIn(row.credits);

            return cents === 0 ? [] : [[placeOf(row), cents]];
          }),
        );

        expect(Object.fromEntries(inLines)).toStrictEqual(
          Object.fromEntries(inTrial),
        );
        expect({
          opening: sumOf(trial, "opening"),
          debits: sumOf(trial, "debits"),
          credits: sumOf(trial, "credits"),
          end: sumOf(trial, "end"),
        }).toStrictEqual({
          opening: 0,
          debits: 926_026,
          credits: 926_026,
          end: 0,
        });
      });

      it("says the same as the reports of these books", async () => {
        const report = await reportOf(db, books.org, {
          firstMonth: YEAR,
          lastMonth: month(-1),
        });

        const position = financialPosition(report);

        expect({
          assets: position.assets.cents,
          without: position.without.cents,
          withRestrictions: position.withRestrictions.cents,
        }).toStrictEqual({
          assets: 1_774_029,
          without: 1_224_029,
          withRestrictions: 550_000,
        });

        const trial = back.files["trial-balance.csv"] ?? [];

        const endsWhere = (column: string, ...said: string[]) =>
          sumOf(
            trial.filter((row) => said.includes(row[column] ?? "")),
            "end",
          );

        expect(endsWhere("account_class", "asset")).toBe(1_774_029);
        expect(endsWhere("donor_restriction", WITHOUT)).toBe(-1_224_029);
        expect(endsWhere("donor_restriction", WITH)).toBe(-550_000);
        expect(
          trialBalance(report).accounts.map(({ account, figure }) => [
            account.number,
            Math.abs(figure.cents),
          ]),
        ).toStrictEqual(
          [...new Set(trial.flatMap((row) => row.account_number || []))].map(
            (number) => [number, Math.abs(endsWhere("account_number", number))],
          ),
        );
      });

      it("tells no region of a fund that stands for one worker, and holds every amount by region without a fund", async () => {
        expect(back.files["regions.csv"]).toBeUndefined();
        expect(
          cellsOf(
            await regionsOf(db, books.org, YEAR),
            "region",
            "debits",
            "credits",
          ),
        ).toStrictEqual([
          ["europe", "450.00", NOTHING],
          ["sub_saharan_africa", "2234.66", NOTHING],
          ["united_states", "75.40", NOTHING],
        ]);

        const ofTheWorker = Object.values(back.files)
          .flat()
          .filter((row) => row.fund_id === books.worker);

        expect(ofTheWorker.length).toBeGreaterThan(5);
        expect(JSON.stringify(ofTheWorker)).not.toMatch(
          /africa|Worker of the north|workers-own/u,
        );
        expect(
          cellsOf(
            back.files["funds.csv"],
            "fund_code",
            "fund_name",
            "stands_for_one_worker",
          ),
        ).toStrictEqual(
          expect.arrayContaining([
            ["withheld", "withheld", "yes"],
            ["gen", "General", "no"],
            ["rel", "Relief, food", "no"],
          ]),
        );
        expect(JSON.stringify(back)).not.toMatch(
          /Worker of the north|workers-own|Ada Field/u,
        );
      });

      it("holds what people typed as text that no spreadsheet runs", () => {
        expect(
          cellsOf(
            back.files["entries.csv"],
            "entry_number",
            "amount",
            "reason",
            "reference",
          ),
        ).toStrictEqual([
          ["1", "2500.10", "Planted.", ""],
          ["2", "3000.00", "Planted.", ""],
          ["3", "1234.56", "'=HYPERLINK(A1)", "'@SUM(A1)"],
          ["4", "450.00", 'He said "yes", then left', "'-12"],
          ["5", "1000.10", "\u200Fשולם במזומן", "'+49 30 1234"],
          ["6", "1000.10", "Planted.", ""],
          ["7", "75.40", "Planted.", ""],
        ]);
      });

      it("holds what donors restricted, from its start to its end", () => {
        expect(
          cellsOf(
            back.files["restrictions.csv"],
            "fund_code",
            "restriction_id",
            "opening",
            "opened_with_books",
            "added",
            "released",
            "refunded",
            "moved",
            "other",
            "end",
          ),
        ).toStrictEqual([
          [
            "rel",
            "no_words_saved",
            "4000.00",
            NOTHING,
            "2500.10",
            "-1000.10",
            NOTHING,
            NOTHING,
            NOTHING,
            "5500.00",
          ],
        ]);
      });

      it("says in its manifest what it is, what it stands on and what each file adds up to", () => {
        const totals = Object.fromEntries(
          back.manifest.files.map(({ name, control_totals: said }) => [
            name,
            said,
          ]),
        );

        expect(back.manifest).toMatchObject({
          format: "asym.auditor-export.v2",
          assurance:
            "Asym has no service auditor’s report (SOC 1). This file is here to be tested: nothing in it asks you to rely on Asym.",
          legal_entity: { id: books.org.entity },
          fiscal_year: { starts_on: YEAR, ends_on: lastDay(-1) },
          books: { number: 1, opened_on: month(OPENED), currency: "USD" },
          stands_on: {
            number: 26,
            month: month(-1).slice(0, 7),
            closed_by: { id: books.org.finance.user, name: "Ruth Bell" },
          },
        });
        expect(totals["trial-balance.csv"]).toStrictEqual({
          opening: NOTHING,
          debits: "9260.26",
          credits: "9260.26",
          end: NOTHING,
        });
        expect(totals["lines.csv"]).toStrictEqual({
          debit: "9260.26",
          credit: "9260.26",
        });
        expect(totals["entries.csv"]).toStrictEqual({ amount: "9260.26" });
        expect(totals["regions.csv"]).toBeUndefined();
      });
    });

    it("holds the bank, the opening and the months of a year that has only one", async () => {
      await db.query("BEGIN");
      const books = await desk(db);
      const { org, general, relief } = books;
      await fillSlots(db, ["close_bank_accounts"]);
      await namedAs(db, org.finance, "Ruth Bell");
      await yearEndsWith(db, org, month(-3));
      const gift = await moved(db, books, general, day(-3, 10), 6592);
      const check = await moved(db, books, relief, day(-3, 20), -4000);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query("SET CONSTRAINTS ALL DEFERRED");
      await reconciledWith(db, books, -3, OPENED_WITH, {
        entry: gift,
        cents: 6592,
      });
      await closedForGood(db, org, month(-3));
      const { files } = readBack((await made(db, org, SHORT_YEAR)).zip);
      await db.query("ROLLBACK");

      expect(
        cellsOf(
          files["bank-statements.csv"],
          "statement_number",
          "account_number",
          "starts_on",
          "ends_on",
          "start_balance",
          "end_balance",
          "books_balance",
          "open_book_items",
          "open_book_money_in",
          "open_book_money_out",
          "open_bank_rows",
          "finished_by_name",
        ),
      ).toStrictEqual([
        [
          "1",
          "1000",
          month(-3),
          lastDay(-3),
          "10000.00",
          "10065.92",
          "10025.92",
          "1",
          NOTHING,
          "-40.00",
          "0",
          "Ruth Bell",
        ],
      ]);
      expect(
        cellsOf(
          files["bank-open-items.csv"],
          "statement_number",
          "item_date",
          "entry_id",
          "amount",
        ),
      ).toStrictEqual([["1", day(-3, 20), check, "-40.00"]]);
      expect(
        cellsOf(
          files["opening.csv"],
          "line",
          "account_number",
          "fund_id",
          "closing_balance",
          "balance",
        ),
      ).toStrictEqual([
        ["1", "1000", general, "7000.00", "7000.00"],
        ["2", "3000", general, "-7000.00", "-7000.00"],
        ["3", "1000", relief, "3000.00", "3000.00"],
        ["4", "3000", relief, "-3000.00", "-3000.00"],
      ]);
      expect(
        cellsOf(
          files["periods.csv"],
          "number",
          "month",
          "from_state",
          "to_state",
          "changed_by_name",
          "entries",
        ),
      ).toStrictEqual([
        ["1", month(-3).slice(0, 7), "open", "soft_closed", "Ruth Bell", ""],
        [
          "2",
          month(-3).slice(0, 7),
          "soft_closed",
          "hard_closed",
          "Ruth Bell",
          "3",
        ],
      ]);
      expect(
        cellsOf(files["period-statements.csv"], "number", "about").flat(),
      ).toStrictEqual(CONFIRMED.flatMap((about) => ["2", about]));
    });
  },
);
