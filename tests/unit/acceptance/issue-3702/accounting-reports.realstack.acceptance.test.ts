import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  record,
} from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  activities,
  activitiesByFund,
  financialPosition,
  trialBalance,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import type {
  AccountRow,
  Columns,
  Figure,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import type { AccountingReport } from "../../../../packages/api/src/admin/accounting/reports-answer";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { giftIn, keptBooks } from "../issue-1041/accounting-release-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import { REFUNDS_MIGRATION } from "../issue-1091/refunds-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  inTx,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  entryOf,
  line,
  neighbourBooks,
  posted,
} from "./accounting-entries-harness";
import { filesFrom, undoing } from "./books-files";
import {
  hardClose,
  insertChange,
  month,
  softClose,
} from "./accounting-periods-harness";
import {
  FIRST_YEAR_END,
  LAST_MONTH,
  OPENED,
  SECOND_YEAR,
  WITH,
  WITHOUT,
  dollars,
  emptyBook,
  sampleBook,
} from "./accounting-reports-book";
import type { Book, Chart } from "./accounting-reports-book";
import {
  REPORT_CALLS,
  askLines,
  callReports,
  figuresOf,
  fillBooks,
  linesOf,
  reportOf,
  reportsServiceFor,
} from "./accounting-reports-harness";
import type { BookEntry, BookLine } from "./accounting-reports-harness";
import type { Org } from "./chart-of-accounts-harness";
import { NO_WORDS, decide, termsKit, termsOf } from "./donor-terms-harness";
import {
  addDonor,
  confirmNativePolicy,
  postGift,
} from "./native-books-harness";
import { released } from "./posted-gifts-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const usd = (figure: Figure) => figure.cents / 100;

const rows = (list: readonly AccountRow[]) =>
  list.map(({ account, figure }) => [account.number, usd(figure)]);

const across = ({ without, with: held, total }: Columns) => [
  usd(without),
  usd(held),
  usd(total),
];

const columnRows = (
  list: readonly { account: { number: string }; columns: Columns }[],
) => list.map(({ account, columns }) => [account.number, ...across(columns)]);

const THIS_YEAR = { lastMonth: LAST_MONTH } as const;

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the first three reports of the books kept in Asym",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
      } finally {
        await db.end();
      }
    });

    const inSample = async (run: (book: Book) => Promise<void>) => {
      await inTx(db, async () => {
        await run(await sampleBook(db));
      });
    };

    it("rolls back to nothing and forward again", async () => {
      const read = (name: string) =>
        readFileSync(
          path.resolve(
            import.meta.dirname,
            "../../../../supabase/migrations",
            name,
          ),
          "utf-8",
        )
          .replace(/^BEGIN;$/mu, "")
          .replace(/^COMMIT;$/mu, "");

      const FILE = "20270357360000_al3702_reports.sql";
      const SPLIT = "20270357366410_al2898_report_split.sql";

      await inTx(db, async () => {
        const functions = async () =>
          (
            await db.query<{ name: string; body: string; grants: string }>(
              "SELECT oid::regprocedure::text AS name, pg_get_functiondef(oid) AS body, proacl::text AS grants FROM pg_proc WHERE proname ~ '^(read_accounting_report|accounting_gifts_not_released|accounting_posted_gifts_changed|accounting_report_figure|accounting_terms_not_decided)' ORDER BY 1",
            )
          ).rows;

        const latest = await functions();
        const later = filesFrom(REFUNDS_MIGRATION);
        await db.query(undoing(later).map(read).join("\n"));
        const before = await functions();
        expect(before).toHaveLength(11);
        await db.query(read(`rollback_${SPLIT}`));
        await db.query(read(`rollback_${FILE}`));
        await expect(functions()).resolves.toEqual([]);
        await db.query(read(FILE));
        await db.query(read(SPLIT));
        await expect(functions()).resolves.toEqual(before);
        await db.query(later.map(read).join("\n"));
        await expect(functions()).resolves.toEqual(latest);
      });
    });

    describe("a sample book worked out by hand", () => {
      it("balances the accounts, with earlier years on lines of their own", async () => {
        await inSample(async ({ org }) => {
          const trial = trialBalance(await reportOf(db, org, THIS_YEAR));

          expect(
            trial.accounts.map(({ account, side, cents }) => [
              account.number,
              side,
              cents / 100,
              account.retired,
            ]),
          ).toEqual([
            ["1000", "debit", 15_450, false],
            ["1010", "debit", 1000, true],
            ["1100", "debit", 2160, false],
            ["1300", "debit", 600, false],
            ["2100", "credit", 250, false],
            ["2500", "credit", 600, false],
            ["3000", "credit", 10_000, false],
            ["3100", "credit", 4000, false],
            ["4000", "credit", 2300, false],
            ["4050", "debit", 100, false],
            ["4900", "credit", 0, false],
            ["5000", "debit", 2350, false],
            ["6000", "debit", 40, false],
          ]);
          expect(
            trial.earlier.map(({ donorRestriction, side, cents }) => [
              donorRestriction,
              side,
              cents / 100,
            ]),
          ).toEqual([
            [WITHOUT, "credit", 2550],
            [WITH, "credit", 2000],
          ]);
          expect(trial).toMatchObject({
            debitCents: dollars(21_700),
            creditCents: dollars(21_700),
            leftOut: 18,
          });
        });
      });

      it("shows the financial position of the entity, with loans and designations", async () => {
        await inSample(async ({ org }) => {
          const report = await reportOf(db, org, THIS_YEAR);
          const position = financialPosition(report);

          expect(rows(position.cash)).toEqual([
            ["1000", 15_450],
            ["1010", 1000],
            ["1100", 2160],
          ]);
          expect(usd(position.cashTotal)).toBe(18_610);
          expect(position.otherAssets).toEqual([]);
          expect(usd(position.assets)).toBe(18_610);
          expect(rows(position.liabilities)).toEqual([["2100", 250]]);
          expect(usd(position.liabilitiesTotal)).toBe(250);
          expect(usd(position.without)).toBe(12_760);
          expect(usd(position.withRestrictions)).toBe(5600);
          expect(usd(position.netAssets)).toBe(18_360);
          expect(usd(position.liabilitiesAndNetAssets)).toBe(18_610);
          expect(position.unmatchedLoans).toBeNull();
          expect(
            position.loans.map(({ fund, owed, owes }) => [
              fund.name,
              usd(owed),
              usd(owes),
            ]),
          ).toEqual([
            ["General", 600, 0],
            ["Relief", 0, 600],
          ]);
          expect(
            position.designations.map(({ name, amountCents }) => [
              name,
              amountCents / 100,
            ]),
          ).toEqual([
            ["Building repairs", 15_000],
            ["Rainy days", 1000],
          ]);
          expect(position.notDesignatedCents).toBe(dollars(-3240));
          expect(position.shortfallCents).toBe(dollars(3240));
          expect(position.leftOut).toBe(12);
          expect(report.cashDefinition).toBe("accepted");
        });
      });

      it("shows the financial position of each fund, with its loan", async () => {
        await inSample(async ({ org, general, relief }) => {
          const report = await reportOf(db, org, THIS_YEAR);
          const one = financialPosition(report, general);
          expect(rows(one.otherAssets)).toEqual([["1300", 600]]);
          expect(
            [
              one.assets,
              one.liabilitiesTotal,
              one.without,
              one.withRestrictions,
            ].map(usd),
          ).toEqual([13_010, 250, 12_760, 0]);
          const other = financialPosition(report, relief);
          expect(rows(other.liabilities)).toEqual([["2500", 600]]);
          expect(
            [
              other.assets,
              other.liabilitiesTotal,
              other.without,
              other.withRestrictions,
            ].map(usd),
          ).toEqual([6200, 600, 0, 5600]);
          expect(other.designations).toEqual([]);
        });
      });

      it("shows the activities of the second fiscal year, by fund", async () => {
        await inSample(async ({ org }) => {
          const report = await reportOf(db, org, THIS_YEAR);
          expect(report).toMatchObject({
            firstMonth: SECOND_YEAR,
            lastMonth: LAST_MONTH,
            openingDate: OPENED,
          });
          const year = activities(report);
          expect(columnRows(year.income)).toEqual([["4000", 1500, 800, 2300]]);
          expect(columnRows(year.reductions)).toEqual([
            ["4050", -100, 0, -100],
          ]);
          expect(across(year.incomeTotal)).toEqual([1400, 800, 2200]);
          expect(columnRows(year.releases)).toEqual([["4900", 1200, -1200, 0]]);
          expect(
            year.expenses.map(({ expenseFunction, accounts, columns }) => [
              expenseFunction,
              usd(columns.total),
              columnRows(accounts),
            ]),
          ).toEqual([
            ["program", 1200, [["5000", 1200, 0, 1200]]],
            [
              "management",
              590,
              [
                ["5000", 550, 0, 550],
                ["6000", 40, 0, 40],
              ],
            ],
            ["fundraising", 100, [["5000", 100, 0, 100]]],
            ["shared_cost_pool", 500, [["5000", 500, 0, 500]]],
          ]);
          expect(across(year.expensesTotal)).toEqual([2390, 0, 2390]);
          expect(across(year.change)).toEqual([210, -400, -190]);
          expect(across(year.start)).toEqual([12_550, 6000, 18_550]);
          expect(across(year.end)).toEqual([12_760, 5600, 18_360]);
          expect(year.leftOut).toBe(6);
          expect(
            activitiesByFund(report).map(
              ({ fund, income, releases, expenses, change, end }) => [
                fund.name,
                ...[income, releases, expenses, change, end].map(usd),
              ],
            ),
          ).toEqual([
            ["General", 1400, 0, 1190, 210, 12_760],
            ["Relief", 800, 0, 1200, -400, 5600],
          ]);
        });
      });

      it("shows the first year with its retired account and its opening balances", async () => {
        await inSample(async ({ org }) => {
          const report = await reportOf(db, org, {
            firstMonth: OPENED,
            lastMonth: FIRST_YEAR_END,
          });

          const year = activities(report);
          expect(across(year.incomeTotal)).toEqual([3000, 2000, 5000]);
          expect(
            year.expenses.map(({ accounts }) =>
              accounts.map(({ account, columns }) => [
                account.number,
                account.retired,
                usd(columns.total),
              ]),
            ),
          ).toEqual([[["5100", true, 450]]]);
          expect(across(year.start)).toEqual([10_000, 4000, 14_000]);
          expect(across(year.change)).toEqual([2550, 2000, 4550]);
          expect(across(year.end)).toEqual([12_550, 6000, 18_550]);
          expect(report.designations).toEqual([]);
          const trial = trialBalance(report);
          expect(trial.earlier).toEqual([]);
          expect(trial.debitCents).toBe(trial.creditCents);
          expect(trial.debitCents).toBe(dollars(19_000));
        });
      });

      it("opens every figure into lines that add up to it", async () => {
        await inSample(async ({ org }) => {
          const report = await reportOf(db, org, THIS_YEAR);
          const figures = figuresOf(report);
          expect(figures.length).toBeGreaterThan(100);

          const different = new Map(
            figures.map(({ cents, behind }) => [
              JSON.stringify([Math.abs(cents), behind]),
              { cents, behind },
            ]),
          );

          for (const [key, { cents, behind }] of different) {
            const page = await linesOf(db, org, report, behind);
            const net = page.debitCents - page.creditCents;
            expect(Math.abs(net), key).toBe(Math.abs(cents));
            expect(page.more).toBe(false);
            expect(page.lines).toHaveLength(page.count);
            expect(
              page.lines.reduce(
                (sum, one) =>
                  sum + (one.debitCents ?? 0) - (one.creditCents ?? 0),
                0,
              ),
              key,
            ).toBe(net);
          }
        });
      });

      it("shows a renumbered and renamed account where its role belongs", async () => {
        await inSample(async ({ org, chart }) => {
          await role(db, null);
          await db.query(
            "UPDATE private.accounting_accounts SET number = '9999', name = 'Due to nobody', revision = revision + 1, changed_at = clock_timestamp() WHERE account_id = $1",
            [chart.clearing.id],
          );
          const position = financialPosition(await reportOf(db, org));
          expect(rows(position.cash)).toContainEqual(["9999", 2160]);
          expect(usd(position.cashTotal)).toBe(18_610);
        });
      });
    });

    describe("the months of a report", () => {
      it("chooses the last month that is over, from the start of its fiscal year", async () => {
        await inSample(async ({ org }) => {
          const report = await reportOf(db, org);
          expect(report).toMatchObject({
            firstMonth: SECOND_YEAR,
            lastMonth: LAST_MONTH,
          });
          expect(report.months[0]?.periodStart).toBe(OPENED);
          expect(report.months.at(-1)?.periodStart).toBe(month(0));
        });
      });

      it("shows an account whose debits and credits cancel each other out", async () => {
        await inTx(db, async () => {
          const { org, chart, general } = await emptyBook(db);
          const spent = { account: chart.travel, purpose: "program" };
          const paid = { account: chart.bank };

          for (const cents of [700, -700]) {
            await fillBooks(db, org, [
              {
                date: LAST_MONTH,
                lines: [
                  { ...spent, restriction: WITHOUT, fund: general, cents },
                  { ...paid, fund: general, cents: -cents },
                ],
              },
            ]);
          }

          const report = await reportOf(db, org);
          expect(rows(trialBalance(report).accounts)).toEqual([
            ["1000", 0],
            ["5100", 0],
          ]);
          expect(
            columnRows(activities(report).expenses[0]?.accounts ?? []),
          ).toEqual([["5100", 0, 0, 0]]);
        });
      });

      it("gives no figure before the books, and refuses months it can't report on", async () => {
        await inSample(async ({ org }) => {
          const service = reportsServiceFor(db, org.finance);

          for (const months of [
            { lastMonth: month(-21) },
            { firstMonth: month(-21), lastMonth: month(-20) },
          ]) {
            await expect(service.getReport(months)).resolves.toMatchObject({
              outcome: "before_opening",
              books: { openingDate: OPENED },
            });
          }

          for (const [months, reason] of [
            [{ lastMonth: month(1) }, "month_unknown"],
            [{ lastMonth: `${LAST_MONTH.slice(0, 8)}02` }, "month_unknown"],
            [
              {
                firstMonth: `${LAST_MONTH.slice(0, 8)}02`,
                lastMonth: month(0),
              },
              "month_unknown",
            ],
            [
              { firstMonth: FIRST_YEAR_END, lastMonth: SECOND_YEAR },
              "months_not_in_one_year",
            ],
            [
              { firstMonth: LAST_MONTH, lastMonth: month(-2) },
              "months_not_in_one_year",
            ],
          ] as const) {
            await expect(service.getReport(months)).resolves.toEqual({
              outcome: "refused",
              reason,
            });
          }
        });
      });

      it("says how each month stands", async () => {
        await inSample(async ({ org }) => {
          await softClose(db, org, OPENED, month(-19));
          await hardClose(db, org, OPENED);
          const { months } = await reportOf(db, org);
          expect(
            months
              .slice(0, 3)
              .map(({ state, outOfDate }) => [state, outOfDate]),
          ).toEqual([
            ["hard_closed", false],
            ["soft_closed", false],
            ["open", false],
          ]);
          await insertChange(db, org, {
            sequence: 4,
            start: OPENED,
            from: "hard_closed",
            to: "open",
          });
          const later = await reportOf(db, org);
          expect(later.months.slice(0, 2)).toMatchObject([
            { state: "open" },
            { state: "soft_closed", outOfDate: true },
          ]);
        });
      });

      it("says when the organization does not accept what counts as cash", async () => {
        await inSample(async ({ org }) => {
          await confirmNativePolicy(db, org, {
            cash_definition: "not_accepted",
          });
          await expect(reportOf(db, org)).resolves.toMatchObject({
            cashDefinition: "not_accepted",
          });
        });
      });
    });

    describe("any book", () => {
      const cents = integer({ min: 1, max: 500_000 });

      const event = record({
        kind: constantFrom(
          "gift",
          "payout",
          "refund",
          "spend",
          "bill",
          "release",
          "loan",
          "move",
        ),
        amount: cents,
        monthsAgo: integer({ min: 0, max: 19 }),
        inRelief: boolean(),
        bound: boolean(),
        purpose: constantFrom(
          "program",
          "management",
          "fundraising",
          "shared_cost_pool",
        ),
        travel: boolean(),
        reversed: boolean(),
      });

      type Event = {
        kind: string;
        amount: number;
        monthsAgo: number;
        inRelief: boolean;
        bound: boolean;
        purpose: string;
        travel: boolean;
        reversed: boolean;
      };

      const linesFor = (
        { chart, general, relief }: Book,
        one: Event,
      ): BookLine[] => {
        const fund = one.inRelief ? relief : general;
        const other = one.inRelief ? general : relief;
        const restriction = one.bound ? WITH : WITHOUT;

        const at = (
          account: keyof Chart,
          amount: number,
          extra: Partial<BookLine> = {},
        ): BookLine => ({
          account: chart[account],
          fund,
          cents: amount,
          ...extra,
        });

        const { amount } = one;

        const spent = at(one.travel ? "travel" : "expense", amount, {
          restriction: WITHOUT,
          purpose: one.purpose,
        });

        switch (one.kind) {
          case "gift": {
            return [
              at("clearing", amount),
              at("gifts", -amount, { restriction }),
            ];
          }

          case "payout": {
            return [at("bank", amount), at("clearing", -amount)];
          }

          case "refund": {
            return [
              at("refunds", amount, { restriction }),
              at("clearing", -amount),
            ];
          }

          case "spend": {
            return [spent, at("bank", -amount)];
          }

          case "bill": {
            return [spent, at("accrued", -amount)];
          }

          case "release": {
            return [
              at("releases", amount, { restriction: WITH }),
              at("releases", -amount, { restriction: WITHOUT }),
            ];
          }

          case "loan": {
            return [
              at("owed", amount),
              at("bank", -amount),
              at("bank", amount, { fund: other }),
              at("owes", -amount, { fund: other }),
            ];
          }

          default: {
            return [at("savings", amount), at("bank", -amount)];
          }
        }
      };

      const entriesOf = (book: Book, events: readonly Event[]): BookEntry[] =>
        events.flatMap((one) => {
          const id = randomUUID();
          const lines = linesFor(book, one);
          const date = month(-one.monthsAgo);
          const entry = { id, date, lines };

          return one.reversed
            ? [
                entry,
                {
                  date,
                  reverses: id,
                  lines: lines.map((each) => ({ ...each, cents: -each.cents })),
                },
              ]
            : [entry];
        });

      it("ties the three reports to each other and to their lines", async () => {
        await inTx(db, async () => {
          const book = await emptyBook(db);
          const { org } = book;

          const openingCents = { without: 70_001, with: 0, total: 70_001 };

          const opening: BookEntry = {
            date: OPENED,
            origin: "opening",
            lines: [
              { account: book.chart.bank, fund: book.general, cents: 70_001 },
              {
                account: book.chart.opening,
                fund: book.general,
                cents: -70_001,
                restriction: WITHOUT,
              },
            ],
          };

          await assertProperty(
            asyncProperty(
              array(event, { minLength: 1, maxLength: 25 }),
              integer({ min: 0, max: 19 }),
              integer({ min: 0, max: 11 }),
              integer({ min: 0, max: 1_000_000 }),
              async (events, lastAgo, length, pick) => {
                await db.query("SAVEPOINT one_book");
                await fillBooks(db, org, [opening, ...entriesOf(book, events)]);
                const lastMonth = month(-lastAgo);
                const whole = await reportOf(db, org, { lastMonth });

                const start = Math.max(
                  -lastAgo - length,
                  lastAgo > 8 ? -20 : -8,
                );

                const part = await reportOf(db, org, {
                  firstMonth: month(start),
                  lastMonth,
                });

                const trial = trialBalance(whole);
                expect(trial.debitCents).toBe(trial.creditCents);
                const position = financialPosition(whole);
                const net = position.netAssets.cents;
                expect(position.assets.cents).toBe(
                  position.liabilitiesTotal.cents + net,
                );
                expect(position.liabilitiesAndNetAssets.cents).toBe(
                  position.assets.cents,
                );
                expect(
                  position.without.cents + position.withRestrictions.cents,
                ).toBe(net);

                const funds = whole.funds.map(({ fundId }) =>
                  financialPosition(whole, fundId),
                );

                for (const fund of funds) {
                  expect(fund.assets.cents).toBe(
                    fund.liabilitiesTotal.cents + fund.netAssets.cents,
                  );
                }

                expect(
                  funds.reduce((sum, one) => sum + one.netAssets.cents, 0),
                ).toBe(net);

                const change = activities(part);

                const before =
                  start > -20
                    ? financialPosition(
                        await reportOf(db, org, {
                          lastMonth: month(start - 1),
                        }),
                      )
                    : null;

                for (const [column, held] of [
                  ["without", "without"],
                  ["with", "withRestrictions"],
                  ["total", "netAssets"],
                ] as const) {
                  expect(change.end[column].cents).toBe(position[held].cents);
                  expect(change.start[column].cents).toBe(
                    before ? before[held].cents : openingCents[column],
                  );
                  expect(change.change[column].cents).toBe(
                    change.end[column].cents - change.start[column].cents,
                  );
                  expect(
                    change.incomeTotal[column].cents +
                      change.releasesTotal[column].cents -
                      change.expensesTotal[column].cents,
                  ).toBe(change.change[column].cents);

                  const byFund = part.funds.map(({ fundId }) =>
                    activities(part, fundId),
                  );

                  expect(
                    byFund.reduce(
                      (sum, one) => sum + one.change[column].cents,
                      0,
                    ),
                  ).toBe(change.change[column].cents);
                }

                expect(change.releasesTotal.total.cents).toBe(0);
                expect(
                  activitiesByFund(part).reduce(
                    (sum, one) => sum + one.change.cents,
                    0,
                  ),
                ).toBe(change.change.total.cents);

                for (const report of [whole, part]) {
                  const figures = figuresOf(report);

                  for (const offset of [0, 7, 31]) {
                    const figure = figures[(pick + offset) % figures.length];
                    assert.ok(figure);
                    const page = await linesOf(db, org, report, figure.behind);
                    expect(Math.abs(page.debitCents - page.creditCents)).toBe(
                      Math.abs(figure.cents),
                    );
                  }
                }

                await role(db, null);
                await db.query("ROLLBACK TO SAVEPOINT one_book");
              },
            ),
            { numRuns: 40 },
          );
        });
      });
    });

    describe("the mark of a report", () => {
      const pageThrough = async (book: Book, report: AccountingReport) => {
        const behind = { accountId: book.chart.bank.id };
        const first = await linesOf(db, book.org, report, behind);
        const seen = [...first.lines];
        let { more } = first;

        while (more) {
          const page = await linesOf(db, book.org, report, behind, seen.at(-1));
          expect(page).toMatchObject({
            count: first.count,
            debitCents: first.debitCents,
            creditCents: first.creditCents,
          });
          seen.push(...page.lines);
          ({ more } = page);
        }

        return { first, seen };
      };

      it("gives the lines in pages, each once, with the total of them all", async () => {
        await inTx(db, async () => {
          const book = await emptyBook(db);
          const { chart, general, relief } = book;
          await fillBooks(
            db,
            book.org,
            Array.from({ length: 40 }, (_, index) => ({
              date: month(-(index % 3) - 1),
              lines: [general, relief].flatMap((fund) => [
                { account: chart.savings, fund, cents: 100 + index },
                { account: chart.bank, fund, cents: -100 - index },
              ]),
            })),
          );

          const { first, seen } = await pageThrough(
            book,
            await reportOf(db, book.org),
          );

          expect(first).toMatchObject({ count: 80, more: true });
          expect(first.lines).toHaveLength(50);
          expect(seen).toHaveLength(80);
          expect(
            new Set(seen.map(({ entryId, ordinal }) => `${entryId} ${ordinal}`))
              .size,
          ).toBe(80);
          expect(
            seen.reduce((sum, { creditCents }) => sum + (creditCents ?? 0), 0),
          ).toBe(first.creditCents);
          const dates = seen.map(({ entryDate }) => entryDate);
          expect(dates).toEqual(dates.toSorted().toReversed());
        });
      });

      it("keeps the lines of a report when a colleague posts after it was read", async () => {
        await db.query("BEGIN");
        const book = await sampleBook(db);
        await role(db, null);
        await db.query("COMMIT");
        const { org, chart, general } = book;
        committed.tenants.push(org.tenant);
        committed.users.push(org.finance.user);
        const colleague = new Client({ connectionString: ADMIN_URL });
        await colleague.connect();

        const postOne = async (reference: string) => {
          await colleague.query("BEGIN");
          await posted(
            colleague,
            org,
            entryOf(
              {
                general,
                bank: { ...chart.bank, number: "1000", name: "Bank" },
                expense: { ...chart.expense, number: "5000", name: "Expenses" },
              },
              {
                reference,
                lines: [
                  line(chart.expense, general, "debit", 700),
                  line(chart.bank, general, "credit", 700),
                ],
              },
            ),
          );
          await role(colleague, null);
          await colleague.query("COMMIT");
        };

        const inOne = async <Answer>(run: () => Promise<Answer>) => {
          await db.query("BEGIN");

          try {
            return await run();
          } finally {
            await db.query("ROLLBACK");
          }
        };

        try {
          const report = await inOne(async () => await reportOf(db, org));
          const behind = { accountId: chart.bank.id };
          await postOne("INV-205");

          const page = await inOne(
            async () => await linesOf(db, org, report, behind),
          );

          expect(page.debitCents - page.creditCents).toBe(dollars(15_450));
          expect(page.newer).toBe(1);
          const again = await inOne(async () => await reportOf(db, org));
          expect(again.mark.entries).toBe(report.mark.entries + 1);
          expect(usd(financialPosition(again).cashTotal)).toBe(18_603);

          const fresh = await inOne(
            async () => await linesOf(db, org, again, behind),
          );

          expect(fresh.newer).toBe(0);
          expect(fresh.debitCents - fresh.creditCents).toBe(dollars(15_443));

          await db.query("BEGIN");
          const within = await reportOf(db, org);
          await postOne("INV-206");
          const trial = trialBalance(within);
          expect(trial.debitCents).toBe(trial.creditCents);
          const later = trialBalance(await reportOf(db, org));
          expect(later.debitCents).toBe(later.creditCents);
          await db.query("ROLLBACK");
        } finally {
          await colleague.end();
        }
      });

      it("calls no month closed that was reopened while the report was being read", async () => {
        await db.query("BEGIN");
        const { org } = await sampleBook(db);
        await softClose(db, org, OPENED);
        await hardClose(db, org, OPENED);
        await role(db, null);
        await db.query("COMMIT");
        committed.tenants.push(org.tenant);
        committed.users.push(org.finance.user);
        const colleague = new Client({ connectionString: ADMIN_URL });
        const watcher = new Client({ connectionString: ADMIN_URL });
        await Promise.all([colleague.connect(), watcher.connect()]);
        const pause = randomInt(2 ** 31);

        try {
          await colleague.query("BEGIN");
          await colleague.query("SELECT pg_advisory_xact_lock($1)", [pause]);
          await db.query("BEGIN");
          await db.query(
            "ALTER FUNCTION private.native_periods(UUID, UUID, BIGINT, DATE) RENAME TO native_periods_read",
          );
          await db.query(
            `CREATE FUNCTION private.native_periods(a UUID, b UUID, c BIGINT, d DATE)
             RETURNS TABLE (period_start DATE, period_end DATE, fiscal_year_start DATE,
               number_in_year INTEGER, state TEXT, out_of_date BOOLEAN, soft_close_refusal TEXT)
             LANGUAGE plpgsql SET search_path = '' AS $$
             BEGIN
               RETURN QUERY SELECT * FROM private.native_periods_read(a, b, c, d);
               PERFORM pg_catalog.pg_advisory_xact_lock(${pause});
             END $$`,
          );
          await db.query(
            "GRANT EXECUTE ON FUNCTION private.native_periods(UUID, UUID, BIGINT, DATE) TO tenant_guard",
          );
          const reading = reportOf(db, org);

          await expect
            .poll(
              async () =>
                (
                  await watcher.query(
                    "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = $1",
                    [pause],
                  )
                ).rowCount,
              { timeout: 20_000 },
            )
            .toBe(1);
          await expect(
            insertChange(colleague, org, {
              sequence: 3,
              start: OPENED,
              from: "hard_closed",
              to: "open",
            }),
          ).resolves.toMatchObject({ ok: true });
          await colleague.query("COMMIT");
          expect((await reading).months[0]).toMatchObject({
            periodStart: OPENED,
            state: "open",
          });
          await db.query("ROLLBACK");
        } finally {
          await Promise.all([colleague.end(), watcher.end()]);
        }
      });

      it("gives no lines when the clock was set back and the mark no longer holds", async () => {
        await inSample(async ({ org, chart, general }) => {
          const report = await reportOf(db, org);
          await role(db, null);

          const [id] = await fillBooks(db, org, [
            {
              date: LAST_MONTH,
              lines: [
                { account: chart.savings, fund: general, cents: 100 },
                { account: chart.bank, fund: general, cents: -100 },
              ],
            },
          ]);

          await db.query(
            "ALTER TABLE private.accounting_entries DISABLE TRIGGER accounting_entries_no_mutate",
          );
          await db.query(
            "UPDATE private.accounting_entries SET posted_at = transaction_timestamp() - INTERVAL '1 hour' WHERE id = $1",
            [id],
          );
          await db.query(
            "ALTER TABLE private.accounting_entries ENABLE ALWAYS TRIGGER accounting_entries_no_mutate",
          );
          await expect(
            askLines(db, org, report, { accountId: chart.bank.id }),
          ).resolves.toEqual({ outcome: "refused", reason: "report_changed" });
          const again = await reportOf(db, org);

          const page = await linesOf(db, org, again, {
            accountId: chart.bank.id,
          });

          expect(page.debitCents - page.creditCents).toBe(dollars(15_449));
        });
      });

      it("reports books without an entry, and gives their figures no lines", async () => {
        await inTx(db, async () => {
          const { org } = await emptyBook(db);
          const report = await reportOf(db, org);
          expect(report).toMatchObject({
            mark: { entryId: null, entries: 0 },
            figures: [],
            funds: [],
          });
          expect(trialBalance(report)).toMatchObject({
            debitCents: 0,
            creditCents: 0,
            leftOut: 31,
          });
          await expect(linesOf(db, org, report, {})).resolves.toMatchObject({
            count: 0,
            lines: [],
            more: false,
          });
        });
      });
    });

    describe("what is missing", () => {
      const currencyOf = async ({ entity }: Org) =>
        (
          await db.query<{ currency: string }>(
            "SELECT currency FROM public.legal_entities WHERE id = $1",
            [entity],
          )
        ).rows[0]?.currency;

      const gapsOf = async (
        { org }: { org: { finance: Staff } },
        lastMonth: string,
      ) =>
        await reportsServiceFor(db, org.finance).getReportGaps({ lastMonth });

      it("counts what Asym knows to be unfinished up to the month", async () => {
        await inSample(async (book) => {
          const { org } = book;
          const donor = await addDonor(db, org.tenant);
          await postGift(db, org, donor, month(-3));
          await postGift(db, org, donor, month(-1));
          await postGift(db, org, donor, month(-21));
          await expect(gapsOf(book, month(-2))).resolves.toMatchObject({
            outcome: "found",
            gaps: {
              openingRecorded: true,
              giftsNotReleased: 1,
              giftsChanged: 0,
              termsNotDecided: 0,
              placedGiftsNotDecided: 0,
              giftsWithoutTerms: 0,
              sharedCostMonths: 1,
              sharedCostMonthStarts: [month(-5)],
              moreSharedCostMonths: false,
              currency: await currencyOf(org),
              activityLocation: "not_decided",
            },
          });
          await expect(gapsOf(book, LAST_MONTH)).resolves.toMatchObject({
            gaps: { giftsNotReleased: 2 },
          });
          await expect(gapsOf(book, month(-6))).resolves.toMatchObject({
            gaps: {
              giftsNotReleased: 0,
              sharedCostMonths: 0,
              sharedCostMonthStarts: [],
              moreSharedCostMonths: false,
            },
          });
          const report = await reportOf(db, org);
          expect(report.currency).toBe(await currencyOf(org));
          await expect(gapsOf(book, LAST_MONTH)).resolves.toMatchObject({
            gaps: { entries: report.mark.entries },
          });

          for (const lastMonth of [month(-21), month(-40)]) {
            await expect(gapsOf(book, lastMonth)).resolves.toEqual({
              outcome: "refused",
              reason: "before_opening",
              openingDate: OPENED,
            });
          }

          await expect(gapsOf(book, month(24))).resolves.toEqual({
            outcome: "refused",
            reason: "month_unknown",
          });
        });
      });

      it("names the newest 24 months of undivided shared costs, and says when there are more", async () => {
        await inTx(db, async () => {
          const book = await emptyBook(db, month(-32));
          const { chart, general, org } = book;

          const pooled = (date: string, cents: number): BookEntry => ({
            date,
            origin: "by_hand",
            lines: [
              {
                account: chart.expense,
                fund: general,
                cents,
                restriction: WITHOUT,
                purpose: "shared_cost_pool",
              },
              { account: chart.bank, fund: general, cents: -cents },
            ],
          });

          const months = Array.from({ length: 25 }, (_, back) =>
            month(-1 - back),
          );

          await fillBooks(db, org, [
            ...months.map((date) => pooled(date, 900)),
            pooled(month(-27), 900),
            pooled(month(-27), -900),
          ]);

          await expect(gapsOf(book, LAST_MONTH)).resolves.toMatchObject({
            gaps: {
              sharedCostMonths: 25,
              sharedCostMonthStarts: months.slice(0, 24),
              moreSharedCostMonths: true,
            },
          });
          await expect(gapsOf(book, month(-2))).resolves.toMatchObject({
            gaps: {
              sharedCostMonths: 24,
              sharedCostMonthStarts: months.slice(1),
              moreSharedCostMonths: false,
            },
          });
        });
      });

      it.each([
        ["the shared costs left", "native_shared_cost_left($1, $2, 1, $3)"],
        ["the figures", "accounting_report_figures($1, $2, 1, $3, $3)"],
        [
          "the lines behind a figure",
          "accounting_report_figure_lines($1, $2, 1, $3, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)",
        ],
      ])(
        "ends at a date, the only limit that row security lets an index use: %s",
        async (_read, call) => {
          const plans: string[] = [];

          const keep = ({ message = "" }: { message?: string }) => {
            plans.push(message);
          };

          db.on("notice", keep);

          try {
            await inTx(db, async () => {
              const { org } = await sampleBook(db);
              await role(db, null);
              await db.query(
                "SELECT set_config('app.current_tenant_id', $1, true)",
                [org.tenant],
              );
              await db.query(`LOAD 'auto_explain';
                SET LOCAL auto_explain.log_nested_statements = on;
                SET LOCAL auto_explain.log_min_duration = 0;
                SET LOCAL client_min_messages = 'log';
                SET LOCAL ROLE tenant_guard`);
              await db.query(`SELECT private.${call}`, [
                org.tenant,
                org.entity,
                OPENED,
              ]);
            });
          } finally {
            db.off("notice", keep);
          }

          const ends = plans
            .join("\n")
            .match(
              /entry_date < (?:\(\(?\$\d[^)]*\)+(?:::\w+)?|'[^']+'::\w+)/g,
            );

          expect(ends?.length).toBeGreaterThan(0);
          expect(ends?.filter((end) => !end.endsWith("::date"))).toEqual([]);
        },
      );

      it("counts no gift that was voided or written off", async () => {
        await inTx(db, async () => {
          const book = await emptyBook(db);
          const donor = await addDonor(db, book.org.tenant);
          await postGift(db, book.org, donor, LAST_MONTH);

          for (const kind of ["void", "write_off"]) {
            await postGift(db, book.org, donor, LAST_MONTH);
            await db.query(
              `WITH line AS (
                 INSERT INTO public.posted_gift_lines
                   (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
                 SELECT g.tenant_id, g.id, g.legal_entity_id, g.currency, 1, $2, g.amount
                   FROM public.posted_gifts AS g
                  WHERE g.tenant_id = $1
                    AND NOT EXISTS (SELECT 1 FROM public.posted_gift_entries AS e WHERE e.posted_gift_id = g.id)
                  ORDER BY g.id
                  LIMIT 1
                 RETURNING id, tenant_id, posted_gift_id, legal_entity_id, currency
               )
               INSERT INTO public.posted_gift_entries
                 (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
                  entry_kind, amount_delta_cents, source_key)
               SELECT l.tenant_id, l.posted_gift_id, l.id, l.legal_entity_id, l.currency, $3, -100, l.id::text
                 FROM line AS l`,
              [book.org.tenant, book.general, kind],
            );
          }

          await expect(gapsOf(book, LAST_MONTH)).resolves.toMatchObject({
            gaps: { giftsNotReleased: 1 },
          });
        });
      });

      it("counts the gifts of the months that no release holds yet", async () => {
        await inTx(db, async () => {
          const org = await keptBooks(db);
          await giftIn(db, org, -2, undefined, 4);
          await giftIn(db, org, -1);
          await decide(db, org, { fund: org.fund, key: NO_WORDS });
          await released(db, org, {}, month(-2));
          await giftIn(db, org, -2, undefined, 20);

          for (const [lastMonth, giftsNotReleased] of [
            [month(-3), 0],
            [month(-2), 1],
            [LAST_MONTH, 2],
          ] as const) {
            await expect(gapsOf({ org }, lastMonth)).resolves.toMatchObject({
              gaps: { giftsNotReleased, giftsChanged: 0 },
            });
          }
        });
      });

      it("counts each set of donor terms nobody decided, and by themselves the gifts that wait for an answer of their own", async () => {
        await inTx(db, async () => {
          const org = await keptBooks(db);
          const kit = termsKit(db);
          const decided = await kit.fund(org, { name: "Decided" });
          const early = await kit.fund(org, { name: "Early" });
          const both = await kit.fund(org, { name: "Both" });
          const late = await kit.fund(org, { name: "Late" });

          const give = async (offset: number, fund: string) =>
            await giftIn(db, org, offset, [{ amount: 5000, fund }]);

          await give(-2, decided);
          await decide(db, org, { fund: decided, key: NO_WORDS });
          await give(-2, early);
          await give(-2, both);
          await give(-1, both);
          await give(-1, late);

          for (const offset of [-2, -2, -1]) {
            await kit.changeLines(await give(offset, early), "null");
          }

          for (const [lastMonth, gaps] of [
            [
              month(-3),
              {
                giftsNotReleased: 0,
                termsNotDecided: 0,
                placedGiftsNotDecided: 0,
                giftsWithoutTerms: 0,
              },
            ],
            [
              month(-2),
              {
                giftsNotReleased: 5,
                termsNotDecided: 2,
                placedGiftsNotDecided: 2,
                giftsWithoutTerms: 0,
              },
            ],
            [
              LAST_MONTH,
              {
                giftsNotReleased: 8,
                termsNotDecided: 3,
                placedGiftsNotDecided: 3,
                giftsWithoutTerms: 0,
              },
            ],
          ] as const) {
            await expect(gapsOf({ org }, lastMonth)).resolves.toMatchObject({
              gaps,
            });
          }

          await expect(termsOf(db, org)).resolves.toMatchObject({
            other_waiting: [],
          });
        });
      });

      it("says when no opening balance is in the books", async () => {
        await inTx(db, async () => {
          const book = await emptyBook(db);
          await expect(gapsOf(book, LAST_MONTH)).resolves.toMatchObject({
            gaps: { openingRecorded: false, entries: 0 },
          });
          await fillBooks(db, book.org, [
            {
              date: LAST_MONTH,
              lines: [
                { account: book.chart.savings, fund: book.general, cents: 5 },
                { account: book.chart.bank, fund: book.general, cents: -5 },
              ],
            },
          ]);
          await expect(gapsOf(book, LAST_MONTH)).resolves.toMatchObject({
            gaps: { openingRecorded: false, entries: 1 },
          });
        });
      });
    });

    describe("who may read, and what is left out", () => {
      it("leaves the name of a worker's fund out of the report and its lines", async () => {
        await inSample(async ({ org, chart, relief }) => {
          const missionary = await worker(db, org, "restricted");
          await role(db, null);
          await db.query(
            "UPDATE public.funds SET name = 'Support of Sam Ortiz', fund_kind = 'missionary', missionary_id = $2, is_active = false WHERE id = $1",
            [relief, missionary],
          );

          const args = {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
          };

          const report = await callReports(
            db,
            org.finance,
            "read_accounting_report",
            { ...args, p_first_month: null, p_last_month: null },
          );

          expect(JSON.stringify(report.data)).not.toContain("Ortiz");
          const read = await reportOf(db, org);
          expect(read.funds).toContainEqual({
            fundId: relief,
            name: null,
            closed: true,
          });

          const page = await linesOf(db, org, read, {
            accountId: chart.bank.id,
            fundId: relief,
          });

          expect(page.lines.length).toBeGreaterThan(0);
          expect(page.lines.every(({ fundName }) => fundName === null)).toBe(
            true,
          );
          expect(JSON.stringify(page)).not.toMatch(/Ortiz|Planted/u);
        });
      });

      it("takes no account, fund, entry or mark of other books", async () => {
        await inSample(async (book) => {
          const { org, chart, general, relief } = book;
          const report = await reportOf(db, org);

          const theirs = await neighbourBooks(db, {
            org,
            general,
            relief,
            bank: { ...chart.bank, number: "1000", name: "Bank" },
            expense: { ...chart.expense, number: "5000", name: "Expenses" },
          });

          const entry = await posted(db, theirs.org, entryOf(theirs));

          for (const behind of [
            { accountId: theirs.bank.id },
            { fundId: theirs.general },
            { accountId: randomUUID() },
          ]) {
            await expect(askLines(db, org, report, behind)).resolves.toEqual({
              outcome: "refused",
              reason: "figure_unknown",
            });
          }

          await expect(
            askLines(db, org, report, {}, { entryId: entry, ordinal: 1 }),
          ).resolves.toEqual({ outcome: "refused", reason: "entry_unknown" });
          await expect(
            askLines(
              db,
              org,
              {
                lastMonth: report.lastMonth,
                mark: { entryId: entry, entries: report.mark.entries },
              },
              {},
            ),
          ).resolves.toEqual({ outcome: "refused", reason: "report_changed" });
          await expect(reportOf(db, org)).resolves.toMatchObject({
            mark: report.mark,
          });
        });
      });

      it("asks for accounting.view, and for no other right", async () => {
        const { rows: asked } = await db.query(
          `SELECT p.proname AS name,
                  ARRAY(SELECT m[1] FROM regexp_matches(p.prosrc, '(accounting[.][a-z_]+)', 'g') AS m) AS rights
             FROM pg_proc AS p
            WHERE p.pronamespace = 'tenant_guard'::regnamespace AND p.proname = ANY($1)`,
          [REPORT_CALLS],
        );

        expect(
          new Map(asked.map(({ name, rights }) => [name, rights])),
        ).toEqual(
          new Map(REPORT_CALLS.map((name) => [name, ["accounting.view"]])),
        );
      });

      it("answers only who may see accounting, in books that Asym keeps", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          const service = reportsServiceFor(db, org.finance);
          await expect(service.getReport({})).resolves.toEqual({
            outcome: "books_not_started",
          });
          const { A, B } = await seedTwoTenants(db);
          const stranger = await staff(db, B, "finance");
          await expect(
            reportsServiceFor(db, stranger).getReport({
              legalEntityId: A.entity,
            }),
          ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });
        });
        await inSample(async ({ org }) => {
          const development = await staff(db, org, "development");
          const service = reportsServiceFor(db, development);
          const refused = { outcome: "not_permitted_or_not_found" };
          await expect(service.getReport({})).resolves.toEqual(refused);
          await expect(
            service.getReportGaps({ lastMonth: LAST_MONTH }),
          ).resolves.toEqual(refused);
          await expect(
            service.getReportLines({ lastMonth: LAST_MONTH, markEntries: "0" }),
          ).resolves.toEqual(refused);
        });
      });
    });
  },
);
