import type { Json } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readBack } from "../../packages/api/accounting/auditor-export-reader";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { giftIn } from "../issue-1041/accounting-release-harness";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { posted } from "./accounting-entries-harness";
import {
  CLOSES,
  booksSince,
  month,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import {
  WITH,
  WITHOUT,
  namedFund,
  openedEarlier,
} from "./accounting-reports-book";
import { fillBooks } from "./accounting-reports-harness";
import type { BookEntry } from "./accounting-reports-harness";
import {
  YEAR as SHORT_YEAR,
  callExport,
  closedYear,
  made,
  regionsOf,
  namedAs,
} from "./auditor-export-harness";
import {
  bankId,
  begun,
  day,
  desk,
  deskOn,
  imported,
  lastDay,
  match,
  moved,
  moving,
  send as sendToBank,
  settle,
  settling,
  together,
  workOf,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { accountFor, adding, change } from "./chart-of-accounts-harness";
import { closed, closedForGood, fillSlots } from "./hard-close-harness";
import {
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  missionBooks,
} from "./missionary-gifts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { rowsIn } from "./openings-harness";
import { released } from "./posted-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";
import { restrictionBooks, spent } from "./restrictions-harness";
import type { Restricted } from "./restrictions-harness";
import {
  OPENED_WITH,
  finish,
  finishedMonth,
  yearEndsWith,
} from "./year-end-harness";

const OPENED = -13;

const YEAR = month(-12);

const startOf = new Map([
  [month(OPENED), month(-24)],
  [month(-1), YEAR],
]);

const POLICIES = "private.accounting_policy_versions";

type Row = Record<string, string>;

const cellsOf = (rows: readonly Row[] | undefined, ...columns: string[]) =>
  (rows ?? []).map((row) => columns.map((column) => row[column]));

const months = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => month(first + index));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what the close of a year keeps for the auditor",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function booksOfTwoYears() {
      const org = await booksSince(db, 8);
      await yearEndsWith(db, org, month(OPENED));
      await openedEarlier(db, org, month(OPENED));
      const general = await namedFund(db, org, "General");
      const relief = await namedFund(db, org, "Relief");

      return await deskOn(db, org, general, relief);
    }

    const emptyStatement = async (books: Desk, offset: number) =>
      await begun(db, books.org, books.bank, {
        end_date: lastDay(offset),
        closing_balance: 0,
        opening_balance: null,
      });

    describe("about a fund that stands for one worker", () => {
      const madeFor = async (
        { relief }: Restricted,
        kind: "missionary" | "organization",
      ) =>
        await behindTheGuards(
          db,
          ["public.funds"],
          `UPDATE public.funds SET fund_kind = $2,
                  missionary_id = CASE $2 WHEN 'missionary' THEN gen_random_uuid() END
            WHERE id = $1`,
          [relief, kind],
        );

      const oneWorker = {
        "a mapping gives it one missionary": async (books: Restricted) => {
          const ada = await addMissionary(db, books.org, "Ada Field");
          await assigned(db, books.org, { [ada]: books.relief });
        },
        "it became a missionary's own fund": async (books: Restricted) =>
          await madeFor(books, "missionary"),
      };

      async function yearOfRelief(
        happened: (books: Restricted) => Promise<void>,
      ) {
        const books = await restrictionBooks(db, {}, 3, { perpetual: true });
        await yearEndsWith(db, books.org, month(-3));
        await spent(db, books, books.relief, 5000, day(-3, 5));
        await happened(books);
        await closedForGood(db, books.org, month(-3));
        const { files } = readBack((await made(db, books.org, SHORT_YEAR)).zip);

        const ofRelief = (name: string) =>
          files[name]?.filter(({ fund_id: id }) => id === books.relief);

        return {
          regions: cellsOf(ofRelief("lines.csv"), "function", "region"),
          total: cellsOf(
            await regionsOf(db, books.org, SHORT_YEAR),
            "region",
            "debits",
          ),
          held: cellsOf(
            ofRelief("restrictions.csv"),
            "purpose",
            "opened_with_books",
            "added",
            "end",
          ),
          opened: cellsOf(ofRelief("opening.csv"), "purpose", "balance"),
        };
      }

      it("holds the region and the words of a fund that two workers share", () =>
        inTx(db, async () => {
          await expect(
            yearOfRelief(async (books) => {
              const ada = await addMissionary(db, books.org, "Ada Field");
              const ben = await addMissionary(db, books.org, "Ben Field");
              await assigned(db, books.org, {
                [ada]: books.relief,
                [ben]: books.relief,
              });
            }),
          ).resolves.toStrictEqual({
            regions: [
              ["", ""],
              ["", ""],
              ["program", "united_states"],
              ["", ""],
            ],
            total: [["united_states", "50.00"]],
            held: [["Emergency food", "600.50", "0.00", "600.50"]],
            opened: [
              ["", "600.50"],
              ["Emergency food", "-600.50"],
            ],
          });
        }));

      it.each(Object.entries(oneWorker))(
        "withholds both when %s, and holds every amount",
        (_, happened) =>
          inTx(db, async () => {
            await expect(yearOfRelief(happened)).resolves.toStrictEqual({
              regions: [
                ["", ""],
                ["", ""],
                ["program", "withheld"],
                ["", ""],
              ],
              total: [["united_states", "50.00"]],
              held: [["withheld", "600.50", "0.00", "600.50"]],
              opened: [
                ["", "600.50"],
                ["withheld", "-600.50"],
              ],
            });
          }),
      );

      it.each([
        ["became", "organization", "missionary"],
        ["stopped being", "missionary", "organization"],
      ] as const)(
        "holds neither name nor region when it %s that fund during the year",
        (_, first, second) =>
          inTx(db, async () => {
            const books = await restrictionBooks(db, {}, 3, {
              perpetual: true,
            });

            await yearEndsWith(db, books.org, month(-2));
            await spent(db, books, books.relief, 5000, day(-3, 5));
            await role(db, null);
            await db.query(
              "UPDATE public.funds SET name = 'Worker of the north', fund_code = 'northern' WHERE id = $1",
              [books.relief],
            );
            await madeFor(books, first);
            await closedForGood(db, books.org, month(-3));
            await madeFor(books, second);
            await closedForGood(db, books.org, month(-2));

            const { files } = readBack(
              (await made(db, books.org, month(-13))).zip,
            );

            expect(
              cellsOf(files["lines.csv"], "function", "region").filter(
                ([said]) => said !== "",
              ),
            ).toStrictEqual([["program", "withheld"]]);
            expect(
              cellsOf(files["funds.csv"], "fund_id", "stands_for_one_worker"),
            ).toContainEqual([books.relief, "yes"]);
            expect(
              cellsOf(
                files["fund-changes.csv"],
                "month",
                "fund_id",
                "what",
                "before",
                "after",
              ),
            ).toStrictEqual([
              [month(-2).slice(0, 7), books.relief, "kind", first, second],
              [
                month(-2).slice(0, 7),
                books.relief,
                "one_worker",
                first === "missionary" ? "yes" : "no",
                second === "missionary" ? "yes" : "no",
              ],
            ]);
            expect(JSON.stringify(files)).not.toMatch(/north/iu);
            await role(db, null);

            const { rows } = await db.query(
              `SELECT content::jsonb -> 'funds' AS funds FROM ${CLOSES}
                WHERE tenant_id = $1 AND period_start = $2`,
              [books.org.tenant, month(first === "missionary" ? -3 : -2)],
            );

            expect(rows).toHaveLength(1);
            expect(JSON.stringify(rows)).not.toMatch(/north/iu);
          }),
      );
    });

    it("goes on after the entry or the line it is given", () =>
      inTx(db, async () => {
        const { org } = await closedYear(db);

        const ask = async (part: string, id: Json, ordinal: Json = null) =>
          await callExport(db, org.finance, "read_accounting_year_export", {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_year_start: SHORT_YEAR,
            p_close_sequence: null,
            p_part: part,
            p_after_id: id,
            p_after_ordinal: ordinal,
          });

        const pageOf = async (...asked: Parameters<typeof ask>) => {
          const { data } = await ask(...asked);
          const { more, rows } = readRow(readRow(data).found);
          expect(more).toBe(false);

          return rowsIn(rows);
        };

        const entries = await pageOf("entries", null);
        const lines = await pageOf("lines", null);
        const [first = "", last = ""] = entries.map(({ id }) => readText(id));
        expect(entries).toHaveLength(2);
        expect(lines).toHaveLength(6);
        await expect(pageOf("entries", first)).resolves.toStrictEqual([
          entries[1],
        ]);
        await expect(pageOf("entries", last)).resolves.toStrictEqual([]);

        for (const [index, { entry_id: id, ordinal }] of lines.entries()) {
          await expect(
            pageOf("lines", readText(id), readInteger(ordinal)),
          ).resolves.toStrictEqual(lines.slice(index + 1));
        }
      }));

    describe("about a year between two others", () => {
      it("is only in the close of the last month of a year", () =>
        inTx(db, async () => {
          const { org } = await booksOfTwoYears();
          await closedForGood(db, org, ...months(OPENED, -1));
          await role(db, null);

          const { rows } = await db.query(
            `SELECT period_start::text AS month, content::jsonb #>> '{year,starts_on}' AS year
               FROM ${CLOSES} WHERE tenant_id = $1 ORDER BY sequence`,
            [org.tenant],
          );

          expect(
            readRows(rows).map(({ month: one, year }) => [one, year]),
          ).toStrictEqual(
            months(OPENED, -1).map((one) => [one, startOf.get(one) ?? null]),
          );
        }));

      it("names the finished bank statements and the files of that year alone", () =>
        inTx(db, async () => {
          const books = await booksOfTwoYears();
          const { org } = books;

          for (const offset of [OPENED, -12, 0]) {
            await imported(db, books, [
              bankRow(day(offset, 2), 40, `In ${offset}`),
              bankRow(day(offset, 3), -40, `Out ${offset}`),
            ]);
          }

          for (const offset of [OPENED, -12]) {
            const id = await emptyStatement(books, offset);

            await match(db, org, id, [
              together(
                [
                  await bankId(db, org, id, `In ${offset}`),
                  await bankId(db, org, id, `Out ${offset}`),
                ],
                [],
              ),
            ]);
            await finish(db, org, id);
          }

          const again = await emptyStatement(books, -2);
          await finish(db, org, again);
          await settle(db, org, again, "reopen");
          await closedForGood(db, org, ...months(OPENED, -1));
          const { files } = readBack((await made(db, org, YEAR)).zip);

          expect(
            cellsOf(
              files["bank-statements.csv"],
              "statement_number",
              "starts_on",
              "ends_on",
            ),
          ).toStrictEqual([["2", month(-12), lastDay(-12)]]);
          expect(
            cellsOf(
              files["evidence-files.csv"],
              "used_for",
              "first_date",
              "last_date",
            ),
          ).toStrictEqual([["bank_statement", day(-12, 2), day(-12, 3)]]);
        }));

      it("holds what the books started with only in the year they started", () =>
        inTx(db, async () => {
          const { org } = await desk(db);
          await yearEndsWith(db, org, month(OPENED));
          await openedEarlier(db, org, month(OPENED));
          await closedForGood(db, org, ...months(OPENED, -1));

          const openings: ReturnType<typeof cellsOf>[] = [];

          for (const year of startOf.values()) {
            const { files } = readBack((await made(db, org, year)).zip);

            openings.push(
              cellsOf(files["opening.csv"], "account_number", "balance"),
            );
          }

          expect(openings).toStrictEqual([
            [
              ["1000", "7000.00"],
              ["3000", "-7000.00"],
              ["1000", "3000.00"],
              ["3000", "-3000.00"],
            ],
            [],
          ]);
        }));

      it("holds what was still open at the end of each bank statement", () =>
        inTx(db, async () => {
          const books = await desk(db);
          await yearEndsWith(db, books.org, month(-2));

          const check = await moved(
            db,
            books,
            books.relief,
            day(-3, 20),
            -4000,
          );

          const first = await finishedMonth(db, books, -3, OPENED_WITH);
          await settle(db, books.org, first.id, "reopen");

          const late = await moved(db, books, books.relief, day(-3, 21), -1500);

          await finish(db, books.org, first.id);
          await finishedMonth(db, books, -2, first.after);
          await closedForGood(db, books.org, month(-3), month(-2));

          const { files } = readBack(
            (await made(db, books.org, month(-13))).zip,
          );

          expect(
            cellsOf(
              files["bank-statements.csv"],
              "statement_number",
              "open_book_money_out",
            ),
          ).toStrictEqual([
            ["1", "-55.00"],
            ["2", "-55.00"],
          ]);
          expect(
            cellsOf(
              files["bank-open-items.csv"],
              "statement_number",
              "entry_id",
              "amount",
            ),
          ).toStrictEqual([
            ["1", check, "-40.00"],
            ["1", late, "-15.00"],
            ["2", check, "-40.00"],
            ["2", late, "-15.00"],
          ]);
        }));

      it("answers the figures of a bank statement without its lists", () =>
        inTx(db, async () => {
          const { org } = await closedYear(db);

          const { data } = await callExport(
            db,
            org.finance,
            "read_accounting_year_export",
            {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
              p_year_start: SHORT_YEAR,
              p_close_sequence: null,
              p_part: "statements",
              p_after_id: null,
              p_after_ordinal: null,
            },
          );

          const [statement] = rowsIn(readRow(readRow(data).found).rows);

          expect(JSON.stringify(readRow(statement?.figures))).not.toContain(
            "[",
          );
        }));

      it("says which funds were new or different from one closed month to the next", () =>
        inTx(db, async () => {
          const { org, general } = await desk(db);
          await yearEndsWith(db, org, month(-2));
          await role(db, null);
          await db.query(
            "UPDATE public.funds SET name = 'General', fund_code = 'gen' WHERE id = $1",
            [general],
          );
          await closedForGood(db, org, month(-3));
          const wells = await namedFund(db, org, "Wells");
          await db.query(
            "UPDATE public.funds SET fund_code = CASE id WHEN $1 THEN 'main' ELSE 'wells' END, is_active = (id <> $1) WHERE id IN ($1, $2)",
            [general, wells],
          );
          await closedForGood(db, org, month(-2));
          const { files } = readBack((await made(db, org, month(-13))).zip);

          expect(
            cellsOf(
              files["fund-changes.csv"],
              "month",
              "fund_id",
              "what",
              "before",
              "after",
            ),
          ).toStrictEqual(
            [
              [general, "code", "gen", "main"],
              [general, "is_active", "yes", "no"],
              [wells, "new_fund", "", ""],
            ].map((row) => [month(-2).slice(0, 7), ...row]),
          );
        }));

      it("leaves out a statement of the next year that was finished before the close", () =>
        inTx(db, async () => {
          const books = await desk(db);
          await yearEndsWith(db, books.org, month(-3));
          const first = await finishedMonth(db, books, -3, OPENED_WITH);
          await finishedMonth(db, books, -2, first.after);
          await closedForGood(db, books.org, month(-3));

          const { files } = readBack(
            (await made(db, books.org, SHORT_YEAR)).zip,
          );

          expect(
            cellsOf(
              files["bank-statements.csv"],
              "statement_number",
              "ends_on",
            ),
          ).toStrictEqual([["1", lastDay(-3)]]);
          expect(
            cellsOf(files["evidence-files.csv"], "first_date"),
          ).toStrictEqual([[day(-3, 11)]]);
        }));

      it("names everybody who acted in it, each by their own act, and nobody it has no name of", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org, general } = books;

          const [
            clerk,
            treasurer,
            planner,
            checker,
            closer,
            starter,
            attester,
          ] = [
            await tenantAdmin(db, org),
            await tenantAdmin(db, org),
            await tenantAdmin(db, org),
            await tenantAdmin(db, org),
            await tenantAdmin(db, org),
            await tenantAdmin(db, org),
            await tenantAdmin(db, org),
          ];

          await yearEndsWith(db, org, month(-2));

          const gift = await posted(
            db,
            org,
            moving(books, general, day(-3, 10), 6592),
            clerk,
          );

          await change(
            db,
            org,
            adding(org, {
              p_chart_role: "expense",
              p_number: "5100",
              p_name: "Travel",
            }),
            planner,
          );
          await imported(db, books, [bankRow(day(-3, 11), 6592, "One gift")]);

          const statement = await begun(db, org, books.bank, {
            end_date: lastDay(-3),
            closing_balance: OPENED_WITH + 6592,
            opening_balance: OPENED_WITH,
          });

          await match(db, org, statement, [
            together(
              [await bankId(db, org, statement, "One gift")],
              [{ entry: gift }],
            ),
          ]);
          await sendToBank(
            db,
            org,
            "settle_bank_reconciliation",
            settling(org, await workOf(db, org, statement), "finish"),
            checker,
          );
          await behindTheGuards(
            db,
            [POLICIES],
            `UPDATE ${POLICIES} SET confirmed_by = $2 WHERE tenant_id = $1`,
            [org.tenant, treasurer.user],
          );
          await behindTheGuards(
            db,
            ["private.accounting_native_decisions"],
            "UPDATE private.accounting_native_decisions SET decided_by = $2 WHERE tenant_id = $1",
            [org.tenant, starter.user],
          );
          await behindTheGuards(
            db,
            ["private.accounting_native_preparations"],
            "UPDATE private.accounting_native_preparations SET attested_by = $2 WHERE tenant_id = $1",
            [org.tenant, attester.user],
          );

          for (const [who, name] of [
            [org.finance, "Ruth Bell"],
            [clerk, "Clerk"],
            [treasurer, "Treasurer"],
            [planner, "Planner"],
            [checker, null],
            [closer, "Closer"],
            [starter, "Starter"],
            [attester, "Attester"],
          ] as const) {
            await namedAs(db, who, name);
          }

          await closedForGood(db, org, month(-3));
          await softClose(db, org, month(-2));
          await closed(db, org, month(-2), closer);

          const { files, manifest } = readBack(
            (await made(db, org, month(-13))).zip,
          );

          expect(
            cellsOf(files["entries.csv"], "posted_by_name", "approved_by_name"),
          ).toStrictEqual([
            ["Ruth Bell", "Starter"],
            ["Clerk", ""],
          ]);
          expect(
            cellsOf(files["account-changes.csv"], "applied_by_name").at(-1),
          ).toStrictEqual(["Planner"]);
          expect(
            cellsOf(
              files["bank-statements.csv"],
              "finished_by_id",
              "finished_by_name",
            ),
          ).toStrictEqual([[checker.user, ""]]);
          expect([
            ...new Set(
              files["policy.csv"]?.map((row) => row.confirmed_by_name),
            ),
          ]).toStrictEqual(["Treasurer"]);
          expect(
            cellsOf(files["periods.csv"], "changed_by_name").flat(),
          ).toStrictEqual(["Ruth Bell", "Ruth Bell", "Ruth Bell", "Closer"]);
          expect(manifest).toMatchObject({
            books: {
              opening: {
                attested_by: { id: attester.user, name: "Attester" },
                approved_by: { id: starter.user, name: "Starter" },
              },
            },
            stands_on: { closed_by: { id: closer.user, name: "Closer" } },
          });
        }));

      it("names who released a gift", () =>
        inTx(db, async () => {
          const { org, program, ada } = await missionBooks(db);
          await yearEndsWith(db, org, month(-1));

          await giftIn(db, org, -1, [{ amount: 7500, missionary: ada }]);
          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
          await released(db, org);
          const releaser = await tenantAdmin(db, org);
          await namedAs(db, releaser, "Releaser");
          await behindTheGuards(
            db,
            ["private.accounting_releases"],
            "UPDATE private.accounting_releases SET released_by = $2 WHERE tenant_id = $1",
            [org.tenant, releaser.user],
          );
          await closedForGood(db, org, ...months(-3, -1));
          const { files } = readBack((await made(db, org, YEAR)).zip);

          expect(
            cellsOf(
              files["entries.csv"],
              "source_family",
              "source_kind",
              "approved_by_name",
            ),
          ).toStrictEqual([
            ["posted_contributions", "contribution", "Releaser"],
          ]);
          expect(files["entries.csv"]?.[0]?.source_id).toMatch(
            /^[\da-f-]{36}$/u,
          );
        }));

      it("starts at midnight in the time zone of its tax reports", () =>
        inTx(db, async () => {
          const { org } = await desk(db);
          await yearEndsWith(db, org, month(-3));
          await behindTheGuards(
            db,
            ["private.accounting_native_decisions"],
            "UPDATE private.accounting_native_decisions SET tax_time_zone = 'Pacific/Auckland' WHERE tenant_id = $1 AND outcome = 'approved'",
            [org.tenant],
          );

          for (const [number, time] of [
            ["5100", "10:00"],
            ["5200", "13:00"],
          ]) {
            await change(
              db,
              org,
              adding(org, {
                p_chart_role: "expense",
                p_number: number,
                p_name: `Added at ${time}`,
              }),
            );
            await behindTheGuards(
              db,
              ["private.accounting_account_commands"],
              `UPDATE private.accounting_account_commands SET applied_at = $3::timestamptz
                WHERE tenant_id = $1 AND number = $2`,
              [org.tenant, number, `${lastDay(-15)}T${time}:00Z`],
            );
          }

          await closedForGood(db, org, month(-3));
          const { files } = readBack((await made(db, org, SHORT_YEAR)).zip);

          expect(
            cellsOf(
              files["account-changes.csv"],
              "account_number",
              "account_name",
            ).filter(([, name]) => name?.startsWith("Added")),
          ).toStrictEqual([["5200", "Added at 13:00"]]);
        }));

      it("says how each restricted amount came and went", () =>
        inTx(db, async () => {
          const { org, general, relief } = await booksOfTwoYears();

          const [bank, opening, income, inKind, refund, dispute, transfer] = [
            await accountFor(db, org, "bank"),
            await accountFor(db, org, "net_assets_with_donor_restrictions"),
            await accountFor(db, org, "other_income"),
            await accountFor(db, org, "gift_in_kind_income"),
            await accountFor(db, org, "refund"),
            await accountFor(db, org, "dispute"),
            await accountFor(db, org, "fund_transfer"),
          ];

          const took = (
            offset: number,
            account: typeof bank,
            cents: number,
            origin?: "opening",
          ): BookEntry => ({
            date: month(offset),
            origin,
            lines: [
              { account: bank, fund: relief, cents },
              { account, fund: relief, cents: -cents, restriction: WITH },
            ],
          });

          await fillBooks(db, org, [
            took(OPENED, opening, 400_000, "opening"),
            took(OPENED, income, 700),
            took(-12, income, 10_000),
            took(-11, inKind, 20_000),
            took(-10, refund, -5000),
            took(-9, dispute, -2500),
            {
              date: month(-8),
              lines: [
                {
                  account: transfer,
                  fund: relief,
                  cents: 3000,
                  restriction: WITH,
                },
                { account: bank, fund: relief, cents: -3000 },
                { account: bank, fund: general, cents: 3000 },
                {
                  account: transfer,
                  fund: general,
                  cents: -3000,
                  restriction: WITHOUT,
                },
              ],
            },
          ]);
          await closedForGood(db, org, ...months(OPENED, -1));
          const { files } = readBack((await made(db, org, YEAR)).zip);

          expect(
            cellsOf(
              files["restrictions.csv"],
              "fund_id",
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
              relief,
              "4007.00",
              "0.00",
              "300.00",
              "0.00",
              "-75.00",
              "-30.00",
              "0.00",
              "4202.00",
            ],
          ]);
        }));

      it("names each policy that was in force on a day of that year", () =>
        inTx(db, async () => {
          const { org } = await booksOfTwoYears();
          await confirmNativePolicy(db, org);
          await confirmNativePolicy(db, org);
          await behindTheGuards(
            db,
            [POLICIES],
            `UPDATE ${POLICIES} SET effective_from = CASE version
                WHEN 1 THEN $2::date WHEN 2 THEN $3::date ELSE $4::date END
              WHERE tenant_id = $1`,
            [org.tenant, month(-30), month(-20), month(-6)],
          );
          await closedForGood(db, org, ...months(OPENED, -1));
          const { files } = readBack((await made(db, org, YEAR)).zip);

          expect([
            ...new Set(files["policy.csv"]?.map(({ version }) => version)),
          ]).toStrictEqual(["2", "3"]);
        }));
    });
  },
);
