import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readBack } from "../../packages/api/accounting/auditor-export-reader";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  admitted,
  bankRow,
  send,
  withdrawing,
} from "../issue-1086/bank-evidence-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  act,
  booksSince,
  month,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import { namedFund, openedEarlier } from "./accounting-reports-book";
import { YEAR, made, namedAs } from "./auditor-export-harness";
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
  settle,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import {
  closed,
  closedForGood,
  fillSlots,
  settleClose,
  tryToClose,
} from "./hard-close-harness";
import {
  OPENED_WITH,
  accept,
  allowAtYearEnd,
  because,
  begunMonth,
  finish,
  finishedMonth,
  withExceptions,
  yearEndsWith,
} from "./year-end-harness";

const APPLIED = { outcome: "applied" };

type Row = Record<string, string>;

const cellsOf = (rows: readonly Row[] | undefined, ...columns: string[]) =>
  (rows ?? []).map((row) => columns.map((column) => row[column]));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the bank evidence in the auditor's export",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db, ["close_bank_accounts"]);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const filesOf = async ({ org }: Desk, start = YEAR) =>
      readBack((await made(db, org, start)).zip).files;

    const changedLate = async (books: Desk, text: string) =>
      await imported(db, books, [
        bankRow(day(-3, 27), -40, `${text}, a fee`),
        bankRow(day(-3, 28), 40, `${text}, given back`),
      ]);

    async function finishedMonthWith(books: Desk, texts: readonly string[]) {
      const { org, general } = books;
      const entry = await moved(db, books, general, day(-3, 10), 6592);

      const id = await begunMonth(db, books, -3, OPENED_WITH + 6592, [
        bankRow(day(-3, 11), 6592, "One gift"),
      ]);

      const known: string[] = [];

      for (const text of ["One gift", ...texts]) {
        known.push(await bankId(db, org, id, text));
      }

      await match(db, org, id, [
        together(known.slice(0, 1), [{ entry }]),
        together(known.slice(1), []),
      ]);
      await finish(db, org, id);
    }

    describe("holds the bank files that count when the year is closed", () => {
      const filesListed = async (books: Desk) =>
        cellsOf(
          (await filesOf(books))["evidence-files.csv"],
          "used_for",
          "bank_statement_id",
          "first_date",
        );

      it("and not one that was withdrawn before", () =>
        inTx(db, async () => {
          const books = await desk(db);
          await yearEndsWith(db, books.org, month(-3));

          const wrong = await imported(db, books, [
            bankRow(day(-3, 9), 1234, "The wrong account"),
          ]);

          await expect(
            send(
              db,
              books.org,
              "withdraw_bank_statement",
              withdrawing(books.org, wrong),
            ),
          ).resolves.toMatchObject(APPLIED);
          await finishedMonth(db, books, -3, OPENED_WITH);
          await closedForGood(db, books.org, month(-3));

          await expect(filesListed(books)).resolves.toStrictEqual([
            ["bank_statement", expect.any(String), day(-3, 11)],
          ]);
        }));

      it("and not one that another file replaced", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org, bank } = books;
          await yearEndsWith(db, org, month(-3));

          const wrong = await imported(db, books, [
            bankRow(day(-3, 9), 40, "Half a file"),
          ]);

          const right = await admitted(db, org, {
            account: bank,
            rows: [
              bankRow(day(-3, 9), 40, "Half a file"),
              bankRow(day(-3, 10), -40, "The other half"),
            ],
            replaces: wrong,
          });

          await finishedMonthWith(books, ["Half a file", "The other half"]);
          await closedForGood(db, org, month(-3));

          const listed = await filesListed(books);

          expect(listed).toHaveLength(2);
          expect(listed).toContainEqual(["bank_statement", right, day(-3, 9)]);
          expect(JSON.stringify(listed)).not.toContain(wrong);
        }));

      const later = {
        withdrawn: async ({ org }: Desk, file: string) => {
          await expect(
            send(db, org, "withdraw_bank_statement", withdrawing(org, file)),
          ).resolves.toMatchObject(APPLIED);
        },
        replaced: async ({ org, bank }: Desk, file: string) => {
          await admitted(
            db,
            org,
            {
              account: bank,
              rows: [bankRow(day(-3, 9), 41, "Other money")],
              replaces: file,
            },
            { p_accepts_changes: true },
          );
        },
      };

      it.each(Object.entries(later))(
        "and still the one that was %s after the close",
        (_, happened) =>
          inTx(db, async () => {
            const books = await desk(db);
            const { org } = books;
            await yearEndsWith(db, org, month(-3));

            const file = await imported(db, books, [
              bankRow(day(-3, 9), 40, "In"),
              bankRow(day(-3, 10), -40, "Out"),
            ]);

            await finishedMonthWith(books, ["In", "Out"]);
            await closedForGood(db, org, month(-3));
            const first = await made(db, org, YEAR);
            await happened(books, file);
            const second = await made(db, org, YEAR);
            expect(second.sha256).toBe(first.sha256);
            await expect(filesListed(books)).resolves.toContainEqual([
              "bank_statement",
              file,
              day(-3, 9),
            ]);
          }),
      );
    });

    describe("holds what a person accepted after a statement was finished", () => {
      const COLUMNS = [
        "statement_number",
        "decision_number",
        "change",
        "bank_row_date",
        "bank_row_amount",
        "reason",
        "accepted_by_name",
      ];

      const REASON = "The paper statement shows the fee and its refund.";

      const accepted = (
        number: number,
        reason: string,
        change: "added" | "gone" = "added",
        by = "Ruth Bell",
      ) => [
        ["1", String(number), change, day(-3, 27), "-0.40", reason, by],
        ["1", String(number), change, day(-3, 28), "0.40", reason, by],
      ];

      const decisionsOf = async (books: Desk, start = month(-13)) =>
        cellsOf(
          (await filesOf(books, start))["bank-decisions.csv"],
          ...COLUMNS,
        );

      async function closedFirstMonth() {
        const books = await desk(db);
        await namedAs(db, books.org.finance, "Ruth Bell");
        await yearEndsWith(db, books.org, month(-2));
        const first = await finishedMonth(db, books, -3, OPENED_WITH);
        await closedForGood(db, books.org, month(-3));

        return { books, org: books.org, first };
      }

      async function closedYearWith(books: Desk) {
        await softClose(db, books.org, month(-2));
        await allowAtYearEnd(db, books.org, 80);
        await expect(
          tryToClose(
            db,
            books.org,
            month(-2),
            withExceptions(because(books, "Explained at the year end.")),
          ),
        ).resolves.toMatchObject(APPLIED);
        await settleClose(db);
      }

      async function closedForGoodWithReason(books: Desk) {
        await softClose(db, books.org, month(-1));
        await expect(
          tryToClose(
            db,
            books.org,
            month(-1),
            withExceptions(because(books, "Next year.")),
          ),
        ).resolves.toMatchObject(APPLIED);
        await settleClose(db);
      }

      it("between two closes, with its time and the account", () =>
        inTx(db, async () => {
          const { books, org, first } = await closedFirstMonth();
          const checker = await tenantAdmin(db, org);
          await namedAs(db, checker, "Nora Dale");
          await changedLate(books, "Late");
          await expect(
            accept(db, org, first.id, { p_reason: REASON }, checker),
          ).resolves.toMatchObject(APPLIED);
          await finishedMonth(db, books, -2, first.after);
          await closedYearWith(books);
          const files = await filesOf(books, month(-13));
          const rows = files["bank-decisions.csv"] ?? [];

          expect(cellsOf(rows, ...COLUMNS)).toStrictEqual([
            ...accepted(1, REASON, "added", "Nora Dale"),
            ...accepted(2, "Explained at the year end."),
          ]);
          expect(
            rows.every(
              (row) =>
                row.reconciliation_id === first.id &&
                row.bank_account_id === books.bank &&
                row.bank_account?.startsWith("Checking ") === true &&
                row.accepted_by_id ===
                  (row.decision_number === "1" ? checker : org.finance).user &&
                /^\d{4}-\d{2}-\d{2}T.*Z$/u.test(row.accepted_at ?? ""),
            ),
          ).toBe(true);
          expect(JSON.stringify(files)).not.toContain("Late, a fee");
        }));

      it("in the close of a month itself, and what was gone", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org } = books;
          await namedAs(db, org.finance, "Ruth Bell");
          await yearEndsWith(db, org, month(-3));

          const file = await changedLate(books, "Early");

          await finishedMonthWith(books, ["Early, a fee", "Early, given back"]);
          await send(
            db,
            org,
            "withdraw_bank_statement",
            withdrawing(org, file),
          );
          await softClose(db, org, month(-3));
          await allowAtYearEnd(db, org, 100);
          await expect(
            tryToClose(
              db,
              org,
              month(-3),
              withExceptions(because(books, REASON)),
            ),
          ).resolves.toMatchObject(APPLIED);
          await settleClose(db);

          await expect(decisionsOf(books, YEAR)).resolves.toStrictEqual(
            accepted(1, REASON, "gone"),
          );

          const files = await filesOf(books);

          expect(
            cellsOf(files["bank-decisions.csv"], "statement_id", "row_number"),
          ).toStrictEqual([
            [file, "2"],
            [file, "3"],
          ]);
          expect(
            (files["evidence-files.csv"] ?? []).filter(
              ({ bank_statement_id: id }) => id === file,
            ),
          ).toHaveLength(1);
        }));

      it("and nothing about a statement that was finished again since", () =>
        inTx(db, async () => {
          const { books, org, first } = await closedFirstMonth();
          await changedLate(books, "Late");
          await accept(db, org, first.id, { p_reason: REASON });
          const who = await tenantAdmin(db, org);
          await act(db, org, "reopen_to_soft_closed", month(-3), who);
          await settle(db, org, first.id, "reopen");
          await match(db, org, first.id, [
            together(
              [
                await bankId(db, org, first.id, "Late, a fee"),
                await bankId(db, org, first.id, "Late, given back"),
              ],
              [],
            ),
          ]);
          await finish(db, org, first.id);
          await closed(db, org, month(-3));
          await finishedMonth(db, books, -2, first.after);
          await closedForGood(db, org, month(-2));

          await expect(decisionsOf(books)).resolves.toStrictEqual([]);
        }));

      it("about a statement of an earlier year in the year it was made in alone", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org } = books;
          await yearEndsWith(db, org, month(-3));
          const { id } = await finishedMonth(db, books, -3, OPENED_WITH);
          await closedForGood(db, org, month(-3));
          await changedLate(books, "Late");
          await expect(
            accept(db, org, id, { p_reason: REASON }),
          ).resolves.toMatchObject(APPLIED);
          await role(db, null);

          const { rows } = await db.query(
            `SELECT private.accounting_year_record(p.tenant_id, p.legal_entity_id, p.preparation,
                      jsonb_build_object('month', y.last_month, 'closes_year', TRUE,
                                         'revision', 9, 'accounts', '[]'::jsonb))
                    #> '{year,bank_decisions}' AS kept
               FROM private.accounting_native_decisions AS p
              CROSS JOIN pg_catalog.unnest($2::date[]) WITH ORDINALITY AS y(last_month, place)
              WHERE p.tenant_id = $1 AND p.outcome = 'approved'
              ORDER BY y.place`,
            [org.tenant, [month(9), month(21)]],
          );

          expect(readRows(rows)).toStrictEqual([
            { kept: [{ reconciliation_id: id, sequence: 1 }] },
            { kept: [] },
          ]);
          await expect(decisionsOf(books, YEAR)).resolves.toStrictEqual([]);
        }));

      it("and nothing that was accepted later with the command of the close itself", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org } = books;
          await yearEndsWith(db, org, month(-3));
          const { id } = await finishedMonth(db, books, -3, OPENED_WITH);
          const command = { p_command_id: randomUUID() };
          await softClose(db, org, month(-3));
          await expect(
            tryToClose(db, org, month(-3), command),
          ).resolves.toMatchObject(APPLIED);
          await settleClose(db);
          const before = await made(db, org, YEAR);
          await changedLate(books, "Late");
          await expect(
            accept(db, org, id, { ...command, p_reason: REASON }),
          ).resolves.toMatchObject(APPLIED);
          const after = await made(db, org, YEAR);

          expect(after.sha256).toBe(before.sha256);
          await expect(decisionsOf(books, YEAR)).resolves.toStrictEqual([]);
        }));

      it("and which row of which bank file each decision is about, in the year of the decision", () =>
        inTx(db, async () => {
          const org = await booksSince(db, 8);
          await yearEndsWith(db, org, month(-13));
          await openedEarlier(db, org, month(-13));

          const books = await deskOn(
            db,
            org,
            await namedFund(db, org, "General"),
            await namedFund(db, org, "Relief"),
          );

          const wrong = await imported(db, books, [
            bankRow(day(-13, 9), 1234, "The wrong account"),
          ]);

          await expect(
            send(db, org, "withdraw_bank_statement", withdrawing(org, wrong)),
          ).resolves.toMatchObject(APPLIED);

          const first = await begun(db, org, books.bank, {
            end_date: lastDay(-13),
            closing_balance: 0,
            opening_balance: null,
          });

          await finish(db, org, first);
          await closedForGood(db, org, month(-13));
          const before = await made(db, org, month(-24));

          const file = await imported(db, books, [
            bankRow(day(-13, 19), -150, "One fee"),
            bankRow(day(-13, 19), -150, "The same fee again"),
            bankRow(day(-13, 20), 300, "Both given back"),
          ]);

          await expect(accept(db, org, first)).resolves.toMatchObject(APPLIED);

          const next = await begun(db, org, books.bank, {
            end_date: lastDay(-1),
            closing_balance: 0,
            opening_balance: null,
          });

          await finish(db, org, next);
          await closedForGood(
            db,
            org,
            ...Array.from({ length: 12 }, (_, index) => month(index - 12)),
          );

          const files = await filesOf(books, month(-12));

          expect(
            cellsOf(
              files["bank-decisions.csv"],
              "statement_id",
              "row_number",
              "bank_row_date",
              "bank_row_amount",
            ),
          ).toStrictEqual([
            [file, "2", day(-13, 19), "-1.50"],
            [file, "3", day(-13, 19), "-1.50"],
            [file, "4", day(-13, 20), "3.00"],
          ]);
          expect(
            cellsOf(files["evidence-files.csv"], "bank_statement_id"),
          ).toStrictEqual([[file]]);
          expect((await made(db, org, month(-24))).sha256).toBe(before.sha256);
        }));

      it("and nothing that was accepted after the year was closed", () =>
        inTx(db, async () => {
          const { books, org, first } = await closedFirstMonth();
          await changedLate(books, "Late");
          await accept(db, org, first.id, { p_reason: REASON });
          const second = await finishedMonth(db, books, -2, first.after);
          await closedYearWith(books);
          const before = await made(db, org, month(-13));
          await changedLate(books, "Much later");
          await expect(accept(db, org, first.id)).resolves.toMatchObject(
            APPLIED,
          );
          await finishedMonth(db, books, -1, second.after);
          await changedLate(books, "Again");
          await closedForGoodWithReason(books);
          const after = await made(db, org, month(-13));

          expect(after.sha256).toBe(before.sha256);
          await expect(decisionsOf(books)).resolves.toHaveLength(4);
        }));
    });
  },
);
