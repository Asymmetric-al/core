import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  addAccount,
  bankRow,
  neighbourOf,
} from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { line, posted } from "./accounting-entries-harness";
import {
  act,
  month,
  periodAt,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import {
  applied,
  bankId,
  day,
  desk,
  imported,
  lastDay,
  linking,
  match,
  moved,
  overview,
  plainDesk,
  saving,
  send,
  settle,
  shown,
  together,
  workOf,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { adding, auditsOf, change } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import {
  closed,
  closing,
  fillSlots,
  readClose,
  recordsOf,
  sendClose,
  settleClose,
  tryToClose,
  unfinished,
  unprovenIn,
} from "./hard-close-harness";
import { rowsIn } from "./openings-harness";
import { withoutFinanceAuthority } from "./restrictions-harness";
import {
  BANK_CODE,
  EXCEPTIONS,
  OPENED_WITH,
  YEAR_CODE,
  accept,
  acceptedRows,
  accepting,
  allowAtYearEnd,
  bankFinding,
  banksIn,
  because,
  begunMonth,
  changesOf,
  finish,
  finishedMonth,
  sendAcceptance,
  withExceptions,
  yearEndsWith,
} from "./year-end-harness";

const THIRD = month(-3);

const SECOND = month(-2);

const LAST = month(-1);

const APPLIED = { outcome: "applied" };

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const refusedBy = (reason: string) => ({ outcome: "refused", reason });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: bank accounts and the end of a year in the close",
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

    const atDesk = (run: (books: Desk) => Promise<void>) =>
      inTx(db, async () => {
        await run(await desk(db));
      });

    const closeWith = async (
      { org }: Desk,
      start: string,
      ...exceptions: { account_id: string; reason: string }[]
    ) => {
      await softClose(db, org, start);

      const answer = await tryToClose(
        db,
        org,
        start,
        withExceptions(...exceptions),
      );

      await settleClose(db);

      return answer;
    };

    const closedMonth = async (books: Desk, start: string) => {
      await softClose(db, books.org, start);
      await closed(db, books.org, start);
    };

    const reworded = async (books: Desk, offset: number, text: string) => {
      await imported(db, books, [
        bankRow(day(offset, 27), -40, `${text}, a fee`),
        bankRow(day(offset, 28), 40, `${text}, given back`),
      ]);
    };

    const waits = (
      { ledger }: Desk,
      why: string,
      through: string | null,
      difference: number | null,
    ) => ({
      state: "open",
      found: 1,
      amount: difference,
      items: [{ id: ledger.id, why, reconciled_through: through, difference }],
    });

    const statementsOf = async (org: Org) =>
      rowsIn(
        rowsIn((await overview(db, org)).bank_accounts)[0]?.reconciliations,
      )
        .toReversed()
        .map(
          ({
            state,
            evidence_changed,
            evidence_accepted,
            earlier_changed_to,
          }) =>
            [
              state,
              evidence_changed === true && "changed",
              evidence_accepted === true && "accepted",
              earlier_changed_to !== null && "waits",
            ]
              .filter(Boolean)
              .join(" "),
        );

    describe("a month", () => {
      it("waits until every bank account is reconciled to its last day, and keeps how it stood", () =>
        atDesk(async (books) => {
          const { org, ledger, general } = books;
          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual(
            waits(books, "not_reconciled", null, null),
          );
          await expect(closeWith(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await act(db, org, "reopen_to_open", THIRD);

          const entry = await moved(db, books, general, day(-3, 10), 6592);

          const id = await begunMonth(db, books, -3, OPENED_WITH + 6592, [
            bankRow(day(-3, 11), 6592, "Gift"),
          ]);

          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual(
            waits(books, "not_reconciled", null, 6592),
          );
          await match(db, org, id, [
            together([await bankId(db, org, id, "Gift")], [{ entry }]),
          ]);
          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual(
            waits(books, "not_reconciled", null, 0),
          );
          await finish(db, org, id);
          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual(
            CLEAR,
          );
          await closedMonth(books, THIRD);
          const [record] = await recordsOf(db, org);
          expect(record?.content).toMatchObject({
            exceptions: [],
            year_end_exception: null,
            bank_accounts: [
              {
                account_id: ledger.id,
                status: "reconciled",
                reconciled_through: lastDay(-3),
                difference: 0,
                may_accept: false,
              },
            ],
          });
          await expect(bankFinding(db, org, SECOND)).resolves.toStrictEqual(
            waits(books, "not_reconciled", lastDay(-3), null),
          );
        }));

      it("stays open when the bank received 65.93 and the books hold 65.92", () =>
        atDesk(async (books) => {
          const { org, general } = books;
          await moved(db, books, general, day(-3, 10), 6592);

          const id = await begunMonth(db, books, -3, OPENED_WITH + 6593, [
            bankRow(day(-3, 11), 6593, "Payout"),
          ]);

          await expect(settle(db, org, id, "finish")).resolves.toMatchObject({
            outcome: "refused",
          });
          await expect(bankFinding(db, org, THIRD)).resolves.toMatchObject({
            state: "open",
            items: [{ why: "not_reconciled" }],
          });
          await expect(closeWith(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
        }));

      it("asks for every account that holds money or belongs to a bank account, and for no other", () =>
        atDesk(async (books) => {
          const { org, general, other } = books;
          await finishedMonth(db, books, -3, OPENED_WITH);

          const added = [];

          for (const number of ["1010", "1020", "1030"]) {
            const made = readRow(
              await change(
                db,
                org,
                adding(org, { p_number: number, p_name: `Bank ${number}` }),
              ),
            );

            expect(made).toMatchObject(APPLIED);
            added.push(readText(made.account_id));
          }

          const [withLine = "", withBank = "", later = ""] = added;
          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual(
            CLEAR,
          );

          const into = async (id: string, date: string) =>
            await posted(db, org, {
              entry_date: date,
              entry_kind: "ordinary",
              reason: "Cash of the summer camp.",
              reference: null,
              correction: null,
              corrects_entry_id: null,
              lines: [
                line({ id, accountRole: "bank" }, general, "debit", 500),
                line(other, general, "credit", 500),
              ],
            });

          await into(later, day(-2, 1));
          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual(
            CLEAR,
          );
          await into(withLine, lastDay(-3));

          const bank = await addAccount(db, org, { p_label: "Savings" });
          await applied(
            db,
            org,
            "link_bank_ledger",
            linking(org, bank, withBank),
          );

          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual({
            state: "open",
            found: 2,
            amount: null,
            items: [
              {
                id: withLine,
                why: "account_not_linked",
                reconciled_through: null,
                difference: 500,
              },
              {
                id: withBank,
                why: "not_reconciled",
                reconciled_through: null,
                difference: null,
              },
            ],
          });

          const counted = { account_id: withLine, reason: "Petty cash." };
          await expect(closeWith(books, THIRD, counted)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await act(db, org, "reopen_to_open", THIRD);
          await expect(
            closeWith(books, THIRD, counted, {
              account_id: withBank,
              reason: "A new account.",
            }),
          ).resolves.toMatchObject(APPLIED);
        }));
    });

    describe("an exception that a person accepts", () => {
      it("closes the month with a reason for each account, and keeps what was known", () =>
        atDesk(async (books) => {
          const { org, ledger } = books;

          const answer = await closeWith(
            books,
            THIRD,
            because(books, "  The bank sent no statement yet.  "),
          );

          expect(answer).toMatchObject(APPLIED);
          const [record] = await recordsOf(db, org);
          expect(record?.content.exceptions).toStrictEqual([
            {
              account_id: ledger.id,
              reason: "The bank sent no statement yet.",
              status: "not_reconciled",
              reconciled_through: null,
              reconciliation_id: null,
              bank_account_id: books.bank,
              open_items: 0,
              unexplained: [],
              difference: "unknown",
              policy_version: null,
            },
          ]);
          await expect(unprovenIn(db, org)).resolves.toStrictEqual([]);

          const [audit] = await auditsOf(
            db,
            org.tenant,
            "accounting_period_hard_closed",
          );

          expect(audit).toMatchObject({
            details: { accepted_accounts: [ledger.id] },
          });
          await expect(acceptedRows(db, org)).resolves.toBe(0);
        }));

      it("names the known difference and the last day that was right", () =>
        atDesk(async (books) => {
          const { org } = books;
          const first = await finishedMonth(db, books, -3, OPENED_WITH);
          await closedMonth(books, THIRD);
          const second = await begunMonth(db, books, -2, first.after + 1);
          await expect(bankFinding(db, org, SECOND)).resolves.toStrictEqual(
            waits(books, "not_reconciled", lastDay(-3), 1),
          );
          await expect(
            closeWith(books, SECOND, because(books)),
          ).resolves.toMatchObject(APPLIED);
          expect(
            (await recordsOf(db, org))[1]?.content.exceptions,
          ).toMatchObject([
            {
              difference: 1,
              reconciled_through: lastDay(-3),
              reconciliation_id: second,
            },
          ]);
        }));

      it("asks for a reason for every account and for no other, and for the right", () =>
        atDesk(async (books) => {
          const { org } = books;
          await softClose(db, org, THIRD);

          for (const [exceptions, answer] of [
            [[], unfinished(BANK_CODE)],
            [
              [{ account_id: randomUUID(), reason: "Another." }],
              unfinished(BANK_CODE),
            ],
            [
              [
                because(books),
                { account_id: randomUUID(), reason: "Another." },
              ],
              refusedBy("exception_not_possible"),
            ],
            [[because(books, " ")], refusedBy("exception_reason_missing")],
            [
              [because(books, "x".repeat(501))],
              refusedBy("exception_reason_too_long"),
            ],
          ] as const) {
            await expect(
              tryToClose(db, org, THIRD, withExceptions(...exceptions)),
            ).resolves.toStrictEqual(answer);
          }

          for (const exceptions of [
            "all",
            {},
            ["x"],
            [{ account_id: "x", reason: "x" }],
            [{ account_id: books.ledger.id }],
            [because(books), because(books)],
          ]) {
            const args = await closing(db, org, THIRD);

            await expect(
              sendClose(db, org, {
                ...args,
                p_attestation: {
                  ...readRow(args.p_attestation),
                  exceptions,
                },
              }),
            ).resolves.toStrictEqual({ error: "22023" });
          }

          await expect(
            tryToClose(db, org, THIRD, withExceptions(because(books))),
          ).resolves.toMatchObject(APPLIED);
        }));

      it("needs a person who also decides the accounting policy", () =>
        atDesk(async (books) => {
          const { org } = books;
          await softClose(db, org, THIRD);
          await withoutFinanceAuthority(db);
          await expect(readClose(db, org, THIRD)).resolves.toMatchObject({
            may_accept_exceptions: false,
          });
          await expect(
            tryToClose(db, org, THIRD, withExceptions(because(books))),
          ).resolves.toStrictEqual(refusedBy("exception_needs_authority"));
        }));

      it("answers a repeated close once, and other reasons as a conflict", () =>
        atDesk(async (books) => {
          const { org } = books;
          await softClose(db, org, THIRD);

          const args = await closing(
            db,
            org,
            THIRD,
            withExceptions(because(books)),
          );

          await expect(sendClose(db, org, args)).resolves.toMatchObject(
            APPLIED,
          );
          await expect(sendClose(db, org, args)).resolves.toMatchObject({
            outcome: "exact_replay",
          });

          for (const other of [
            withExceptions(),
            withExceptions(because(books, "Another reason.")),
          ]) {
            await expect(
              sendClose(db, org, { ...args, ...other }),
            ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
          }
        }));

      it("covers its own month alone, and ends when the account is reconciled past it", () =>
        atDesk(async (books) => {
          const { org } = books;
          await closeWith(books, THIRD, because(books));
          await expect(closeWith(books, SECOND)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          const third = await begunMonth(db, books, -3, OPENED_WITH);
          await finish(db, org, third);
          await finish(db, org, await begunMonth(db, books, -2, OPENED_WITH));
          await expect(bankFinding(db, org, SECOND)).resolves.toStrictEqual(
            CLEAR,
          );
          await expect(tryToClose(db, org, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));
    });

    describe("the last month of a fiscal year", () => {
      it("stays open for one cent, also from a month that closed on an exception, until it is explained", () =>
        atDesk(async (books) => {
          const { org, general } = books;
          const cent = day(-3, 25);
          await yearEndsWith(db, org, LAST);

          const third = await begunMonth(db, books, -3, OPENED_WITH + 1, [
            bankRow(cent, 1, "One cent"),
          ]);

          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual(
            waits(books, "not_reconciled", null, 1),
          );
          await expect(
            closeWith(books, THIRD, because(books)),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            closeWith(books, SECOND, because(books)),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            closeWith(books, LAST, because(books)),
          ).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await expect(
            bankFinding(db, org, LAST, YEAR_CODE),
          ).resolves.toStrictEqual(waits(books, "not_reconciled", null, null));

          await act(
            db,
            org,
            "reopen_to_soft_closed",
            THIRD,
            await tenantAdmin(db, org),
          );

          const entry = await moved(db, books, general, cent, 1, {
            entry_kind: "adjusting",
          });

          await match(db, org, third, [
            together([await bankId(db, org, third, "One cent")], [{ entry }]),
          ]);
          await finish(db, org, third);

          for (const offset of [-2, -1]) {
            await finish(
              db,
              org,
              await begunMonth(db, books, offset, OPENED_WITH + 1),
            );
          }

          for (const start of [THIRD, SECOND, LAST]) {
            await closed(db, org, start);
          }

          expect((await recordsOf(db, org)).at(-1)?.content).toMatchObject({
            closes_year: true,
            exceptions: [],
          });
        }));

      it("closes the year when every account is reconciled through its last day, whatever closed on an exception before", () =>
        atDesk(async (books) => {
          const { org } = books;
          await yearEndsWith(db, org, LAST);
          await closeWith(books, THIRD, because(books));
          await closeWith(books, SECOND, because(books));
          let before = OPENED_WITH;

          for (const offset of [-3, -2]) {
            const id = await begunMonth(db, books, offset, before);
            await finish(db, org, id);
          }

          await expect(
            bankFinding(db, org, LAST, YEAR_CODE),
          ).resolves.toStrictEqual(
            waits(books, "not_reconciled", lastDay(-2), null),
          );
          before = (await finishedMonth(db, books, -1, before)).after;
          expect(before).toBe(OPENED_WITH + 6592);
          await expect(
            bankFinding(db, org, LAST, YEAR_CODE),
          ).resolves.toStrictEqual(CLEAR);
          await closedMonth(books, LAST);

          for (const start of [THIRD, SECOND, LAST]) {
            await expect(periodAt(db, org, start)).resolves.toMatchObject({
              state: "hard_closed",
              out_of_date: false,
            });
          }

          await expect(
            closeWith(books, month(0)).catch(() => "not over"),
          ).resolves.toBe("not over");
        }));

      it("lets nothing be finished before the reconciliation in front of it, so the last one proves them all", () =>
        atDesk(async (books) => {
          const { org } = books;
          const third = await begunMonth(db, books, -3, OPENED_WITH);

          await expect(
            send(
              db,
              org,
              "save_bank_reconciliation",
              saving(org, books.bank, {
                end_date: lastDay(-2),
                closing_balance: OPENED_WITH,
              }),
            ),
          ).resolves.toMatchObject(refusedBy("earlier_not_finished"));
          await finish(db, org, third);

          const second = await begunMonth(db, books, -2, OPENED_WITH);
          await finish(db, org, second);
          await expect(settle(db, org, third, "reopen")).resolves.toMatchObject(
            refusedBy("later_is_finished"),
          );
        }));

      it("takes an exception only up to the amount of the policy, to the cent, and never for what nobody knows", () =>
        atDesk(async (books) => {
          const { org } = books;
          await yearEndsWith(db, org, LAST);
          await closeWith(books, THIRD, because(books));
          await closeWith(books, SECOND, because(books));
          await softClose(db, org, LAST);

          const args = () =>
            tryToClose(db, org, LAST, withExceptions(because(books)));

          await allowAtYearEnd(db, org, 500);
          await expect(args()).resolves.toStrictEqual(unfinished(YEAR_CODE));

          for (const offset of [-3, -2]) {
            await finish(
              db,
              org,
              await begunMonth(db, books, offset, OPENED_WITH),
            );
          }

          await begunMonth(db, books, -1, OPENED_WITH - 500);
          await expect(
            bankFinding(db, org, LAST, YEAR_CODE),
          ).resolves.toStrictEqual(
            waits(books, "not_reconciled", lastDay(-2), 500),
          );
          await allowAtYearEnd(db, org, 499);
          await expect(args()).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await allowAtYearEnd(db, org, "none");
          await expect(args()).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await allowAtYearEnd(db, org, 500);

          const [seen] = await banksIn(db, org, LAST);
          expect(seen).toMatchObject({ may_accept: true, difference: 500 });
          await expect(args()).resolves.toMatchObject(APPLIED);
          const record = (await recordsOf(db, org)).at(-1);
          expect(record?.content).toMatchObject({
            year_end_exception: { amount: 500 },
          });

          const { policy_version: version } = readRow(
            record?.content.year_end_exception,
          );

          expect(rowsIn(record?.content.exceptions)).toMatchObject([
            { difference: 500, policy_version: version },
          ]);
          expect(version).toBeGreaterThan(3);
        }));

      it("adds up every account before it compares with the amount, and takes none while one is unknown", () =>
        atDesk(async (books) => {
          const { org } = books;
          await yearEndsWith(db, org, THIRD);
          await allowAtYearEnd(db, org, 100);
          await begunMonth(db, books, -3, OPENED_WITH + 60);

          const made = readRow(await change(db, org, adding(org)));

          const savings = {
            ...books,
            ledger: {
              id: readText(made.account_id),
              accountRole: "bank",
            },
            bank: await addAccount(db, org, { p_label: "Savings" }),
          };

          await applied(
            db,
            org,
            "link_bank_ledger",
            linking(org, savings.bank, savings.ledger.id),
          );

          const both = [because(books), because(savings)];
          await allowAtYearEnd(db, org, 1_000_000);
          await expect(
            bankFinding(db, org, THIRD, YEAR_CODE),
          ).resolves.toMatchObject({ found: 2, amount: null });
          await expect(closeWith(books, THIRD, ...both)).resolves.toStrictEqual(
            unfinished(YEAR_CODE),
          );
          await allowAtYearEnd(db, org, 100);

          const statement = (closing_balance: number) => ({
            end_date: lastDay(-3),
            closing_balance,
            opening_balance: 0,
          });

          const work = await applied(
            db,
            org,
            "save_bank_reconciliation",
            saving(org, savings.bank, statement(41)),
          );

          await expect(
            bankFinding(db, org, THIRD, YEAR_CODE),
          ).resolves.toMatchObject({ found: 2, amount: 101 });
          await expect(
            tryToClose(db, org, THIRD, withExceptions(...both)),
          ).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await applied(
            db,
            org,
            "save_bank_reconciliation",
            saving(
              org,
              savings.bank,
              statement(40),
              await workOf(db, org, readText(work.reconciliation_id)),
            ),
          );
          await expect(
            tryToClose(db, org, THIRD, withExceptions(because(books))),
          ).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await expect(
            tryToClose(db, org, THIRD, withExceptions(...both)),
          ).resolves.toMatchObject(APPLIED);
        }));
    });

    describe("bank evidence that changes after the close", () => {
      const closedTwo = async (books: Desk) => {
        const third = await finishedMonth(db, books, -3, OPENED_WITH);
        await closedMonth(books, THIRD);
        await reworded(books, -3, "Late");

        return third;
      };

      it("names two ways out: reopen the month, or accept the change with a reason", () =>
        atDesk(async (books) => {
          const { org } = books;
          const third = await closedTwo(books);
          const second = await begunMonth(db, books, -2, third.after);
          await expect(statementsOf(org)).resolves.toStrictEqual([
            "finished changed",
            "working waits",
          ]);
          await expect(
            settle(db, org, second, "finish"),
          ).resolves.toMatchObject(refusedBy("earlier_changed"));
          await expect(
            settle(db, org, third.id, "reopen"),
          ).resolves.toMatchObject(refusedBy("period_hard_closed"));
          await expect(changesOf(db, org, third.id)).resolves.toMatchObject({
            closed_month: THIRD,
            may_accept: true,
            is_accepted: false,
            found: 2,
            items: [
              { change: "added", date: day(-3, 27), amount: -40 },
              { change: "added", date: day(-3, 28), amount: 40 },
            ],
            exceptions: [],
          });

          await db.query("SAVEPOINT ways");
          await act(
            db,
            org,
            "reopen_to_soft_closed",
            THIRD,
            await tenantAdmin(db, org),
          );
          await expect(
            settle(db, org, third.id, "reopen"),
          ).resolves.toMatchObject(APPLIED);
          await role(db, null);
          await db.query("ROLLBACK TO SAVEPOINT ways");

          await expect(accept(db, org, third.id)).resolves.toMatchObject(
            APPLIED,
          );
          await expect(statementsOf(org)).resolves.toStrictEqual([
            "finished changed accepted",
            "working",
          ]);
          await expect(changesOf(db, org, third.id)).resolves.toMatchObject({
            is_accepted: true,
            exceptions: [
              {
                sequence: 1,
                counts_now: true,
                reason: "The bank only changed the wording of this line.",
              },
            ],
          });
          await finish(db, org, second);
          await closedMonth(books, SECOND);
          await expect(
            auditsOf(db, org.tenant, "bank_evidence_change_accepted"),
          ).resolves.toMatchObject([
            {
              details: {
                end_date: lastDay(-3),
                changes: [{ change: "added" }, { change: "added" }],
              },
            },
          ]);
        }));

      it("is accepted for the change that the person saw, and for no later one", () =>
        atDesk(async (books) => {
          const { org } = books;
          const third = await closedTwo(books);
          await accept(db, org, third.id);
          const second = await finishedMonth(db, books, -2, third.after);
          await reworded(books, -3, "Later");
          await expect(statementsOf(org)).resolves.toStrictEqual([
            "finished changed",
            "finished waits",
          ]);
          await expect(bankFinding(db, org, SECOND)).resolves.toStrictEqual(
            waits(books, "evidence_changed", null, 160),
          );
          await expect(accept(db, org, third.id)).resolves.toMatchObject(
            APPLIED,
          );
          await expect(statementsOf(org)).resolves.toStrictEqual([
            "finished changed accepted",
            "finished",
          ]);
          await expect(bankFinding(db, org, SECOND)).resolves.toStrictEqual(
            CLEAR,
          );
          expect(second.after).toBe(third.after + 6592);
        }));

      it("ends with the reconciliation: finished again, it needs no exception and has none", () =>
        atDesk(async (books) => {
          const { org } = books;
          const third = await closedTwo(books);
          await accept(db, org, third.id);
          await act(
            db,
            org,
            "reopen_to_soft_closed",
            THIRD,
            await tenantAdmin(db, org),
          );
          await expect(bankFinding(db, org, THIRD)).resolves.toMatchObject({
            state: "open",
            items: [{ why: "evidence_changed" }],
          });
          await settle(db, org, third.id, "reopen");
          await match(db, org, third.id, [
            together(
              [
                await bankId(db, org, third.id, "Late, a fee"),
                await bankId(db, org, third.id, "Late, given back"),
              ],
              [],
            ),
          ]);
          await finish(db, org, third.id);
          await closed(db, org, THIRD);
          await reworded(books, -3, "Once more");
          await expect(statementsOf(org)).resolves.toStrictEqual([
            "finished changed",
          ]);
          await expect(changesOf(db, org, third.id)).resolves.toMatchObject({
            is_accepted: false,
            exceptions: [{ counts_now: false }],
          });
        }));

      it("keeps an exception of the close itself for the later ones, but not for a change after it", () =>
        atDesk(async (books) => {
          const { org } = books;
          const third = await finishedMonth(db, books, -3, OPENED_WITH);
          await reworded(books, -3, "Before");
          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual(
            waits(books, "evidence_changed", null, 80),
          );
          await expect(
            closeWith(books, THIRD, because(books)),
          ).resolves.toMatchObject(APPLIED);
          await expect(acceptedRows(db, org)).resolves.toBe(1);
          const second = await begunMonth(db, books, -2, third.after);
          await expect(statementsOf(org)).resolves.toStrictEqual([
            "finished changed accepted",
            "working",
          ]);
          await reworded(books, -3, "After");
          await expect(
            settle(db, org, second, "finish"),
          ).resolves.toMatchObject(refusedBy("earlier_changed"));
          await accept(db, org, third.id);
          await finish(db, org, second);
        }));

      it("keeps the year open again, until it is explained or fits the policy", () =>
        atDesk(async (books) => {
          const { org } = books;
          await yearEndsWith(db, org, SECOND);
          const third = await closedTwo(books);
          await accept(db, org, third.id);
          await finishedMonth(db, books, -2, third.after);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toStrictEqual(waits(books, "evidence_changed", null, 80));
          await expect(
            closeWith(books, SECOND, because(books)),
          ).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await allowAtYearEnd(db, org, 79);
          await expect(
            tryToClose(db, org, SECOND, withExceptions(because(books))),
          ).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await allowAtYearEnd(db, org, 80);
          await expect(
            tryToClose(db, org, SECOND, withExceptions(because(books))),
          ).resolves.toMatchObject(APPLIED);
        }));

      it("does not keep the next year open, because the closed year was explained", () =>
        atDesk(async (books) => {
          const { org } = books;
          await yearEndsWith(db, org, THIRD);
          const third = await closedTwo(books);
          await accept(db, org, third.id);
          await finishedMonth(db, books, -2, third.after);
          await expect(bankFinding(db, org, SECOND)).resolves.toStrictEqual(
            CLEAR,
          );
          await role(db, null);

          const { rows } = await db.query(
            `SELECT s.status
               FROM private.accounting_books_state($1, $2) AS b,
                    private.close_bank_account_states($1, $2, b.native_preparation, $3) AS s`,
            [org.tenant, org.entity, month(8)],
          );

          expect(rows).toStrictEqual([{ status: "not_reconciled" }]);
        }));

      it("refuses what needs no acceptance, and answers a repeated one once", () =>
        atDesk(async (books) => {
          const { org } = books;
          const third = await finishedMonth(db, books, -3, OPENED_WITH);
          await expect(accept(db, org, third.id)).resolves.toStrictEqual(
            refusedBy("nothing_changed"),
          );
          await reworded(books, -3, "Late");
          await expect(accept(db, org, third.id)).resolves.toStrictEqual(
            refusedBy("month_not_closed"),
          );
          await closeWith(books, THIRD, because(books));
          await expect(accept(db, org, third.id)).resolves.toStrictEqual(
            refusedBy("already_accepted"),
          );
          await reworded(books, -3, "Later");

          for (const [reason, why] of [
            [" ", "reason_missing"],
            ["x".repeat(501), "reason_too_long"],
          ] as const) {
            await expect(
              accept(db, org, third.id, { p_reason: reason }),
            ).resolves.toStrictEqual(refusedBy(why));
          }

          const args = await accepting(db, org, third.id);

          for (const extra of [
            { p_expected_revision: 1 },
            { p_changes_sha256: "0".repeat(64) },
          ]) {
            await expect(
              sendAcceptance(db, org, { ...args, ...extra }),
            ).resolves.toStrictEqual({ outcome: "stale" });
          }

          const second = await begunMonth(db, books, -2, third.after);
          await expect(accept(db, org, second)).resolves.toStrictEqual(
            refusedBy("is_not_finished"),
          );
          const first = readRow(await sendAcceptance(db, org, args));
          expect(first).toMatchObject(APPLIED);
          await expect(sendAcceptance(db, org, args)).resolves.toStrictEqual({
            ...first,
            outcome: "exact_replay",
          });

          for (const extra of [
            { p_reason: "Another reason." },
            { p_changes_sha256: "0".repeat(64) },
            { p_expected_revision: 9 },
            { p_reconciliation_id: second },
          ]) {
            await expect(
              sendAcceptance(db, org, { ...args, ...extra }),
            ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
          }

          await expect(acceptedRows(db, org)).resolves.toBe(2);
        }));

      it("lets only a person with finance authority accept, in their own organization", () =>
        atDesk(async (books) => {
          const { org } = books;
          const { org: elsewhere } = await plainDesk(db);
          const third = await closedTwo(books);
          const args = await accepting(db, org, third.id);
          const next = await neighbourOf(db, org);
          const outside = { ...org, ...next };

          for (const [one, outcome] of [
            [outside, "multi_entity_not_ready"],
            [elsewhere, "not_found"],
          ] as const) {
            await expect(changesOf(db, one, third.id)).resolves.toStrictEqual({
              outcome,
            });
            await expect(
              sendAcceptance(
                db,
                one,
                {
                  ...args,
                  p_tenant_id: one.tenant,
                  p_legal_entity_id: one.entity,
                },
                one.finance,
              ),
            ).resolves.toStrictEqual({ outcome });
          }

          await expect(
            sendAcceptance(db, org, args, next.finance),
          ).resolves.toStrictEqual({ outcome: "not_found" });
          await expect(
            sendAcceptance(db, org, args, elsewhere.finance),
          ).resolves.toStrictEqual({ error: "42501" });
          await expect(
            sendAcceptance(db, org, {
              ...args,
              p_legal_entity_id: next.entity,
            }),
          ).resolves.toStrictEqual({ outcome: "not_found" });
          await expect(
            sendAcceptance(db, org, args, await staff(db, org, "development")),
          ).resolves.toStrictEqual({ error: "42501" });
          await withoutFinanceAuthority(db);
          await expect(changesOf(db, org, third.id)).resolves.toMatchObject({
            may_accept: false,
          });
          await expect(sendAcceptance(db, org, args)).resolves.toStrictEqual({
            error: "42501",
          });
          await expect(acceptedRows(db, org)).resolves.toBe(0);
        }));

      it("keeps every accepted exception as it was", () =>
        atDesk(async (books) => {
          const { org } = books;
          const third = await closedTwo(books);
          await accept(db, org, third.id);
          await role(db, null);

          for (const sql of [
            `UPDATE ${EXCEPTIONS} SET reason = 'x'`,
            `DELETE FROM ${EXCEPTIONS}`,
            `TRUNCATE ${EXCEPTIONS}`,
          ]) {
            await expect(attempt(db, sql)).resolves.toMatchObject({
              ok: false,
            });
          }

          await expect(shown(db, org, third.id)).resolves.toMatchObject({
            state: "finished",
          });
        }));
    });
  },
);
