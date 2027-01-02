import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { addAccount } from "../issue-1086/bank-evidence-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  entryBooks,
  line,
  neighbourBooks,
  post,
  posted,
  previewed,
  reversing,
} from "./accounting-entries-harness";
import { month, softClose, tenantAdmin } from "./accounting-periods-harness";
import {
  SAVINGS,
  added,
  adminOfOneEntity,
  between,
  earned,
  ledgerAt,
  matchedWithItem,
  onPaper,
  openedWithSavings,
  reconciled,
  sent,
} from "./bank-accounts-harness";
import type { LedgerAccount } from "./bank-accounts-harness";
import {
  applied,
  day,
  desk,
  deskOn,
  lastDay,
  linking,
  moved,
  moving,
  overview,
  plainDesk,
  saving,
  send,
  settle,
  shown,
  workOf,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import {
  asGuard,
  change,
  changing,
  retiring,
} from "./chart-of-accounts-harness";
import {
  fillSlots,
  recordsOf,
  settleClose,
  tryToClose,
  unfinished,
} from "./hard-close-harness";
import { rowsIn } from "./openings-harness";
import { withoutFinanceAuthority } from "./restrictions-harness";
import {
  BANK_CODE,
  OPENED_WITH,
  YEAR_CODE,
  allowAtYearEnd,
  bankFinding,
  banksIn,
  withExceptions,
  yearEndsWith,
} from "./year-end-harness";

const FOURTH = month(-4);

const THIRD = month(-3);

const SECOND = month(-2);

const APPLIED = { outcome: "applied" };

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const COUNTED = "Counted on the last day of the month: 50.00.";

const refusedBy = (reason: string) => ({ outcome: "refused", reason });

const unlinked = (id: string, difference: number) => ({
  id,
  why: "account_not_linked",
  reconciled_through: null,
  difference,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: every bank account of the books at a month end",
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

    const fromNothing = (run: (books: Desk) => Promise<void>) =>
      inTx(db, async () => {
        await run(await plainDesk(db));
      });

    const hardClose = async (
      { org }: Pick<Desk, "org">,
      start: string,
      ...exceptions: { account_id: string; reason: string }[]
    ) => {
      const answer = await tryToClose(
        db,
        org,
        start,
        withExceptions(...exceptions),
      );

      await settleClose(db);

      return answer;
    };

    const closeWith = async (
      books: Pick<Desk, "org">,
      start: string,
      ...exceptions: { account_id: string; reason: string }[]
    ) => {
      await softClose(db, books.org, start);

      return await hardClose(books, start, ...exceptions);
    };

    const retire = async (
      { org }: Pick<Desk, "org">,
      { id }: Pick<LedgerAccount, "id">,
    ) => await change(db, org, retiring(org, { id, revision: 1 }));

    const pettyCash = async (books: Desk, cents = 5000) => {
      const { org, general, ledger } = books;
      const cash = await added(db, org, "1020", "Petty cash");

      const entry = await sent(db, org, {
        from: ledger,
        to: cash,
        fund: general,
        date: day(-3, 9),
        cents,
      });

      return { cash, entry };
    };

    const withdrawn = async (books: Desk, entry: string, cents = 5000) =>
      await reconciled(db, books, {
        opening: OPENED_WITH,
        closing: OPENED_WITH - cents,
        rows: [
          {
            text: "Cash",
            date: day(-3, 9),
            cents: -cents,
            entry,
            ordinal: 2,
          },
        ],
      });

    describe("an account that belongs to no bank account in Asym", () => {
      it("isn't asked for when its opening balance was moved away and it is retired", () =>
        inTx(db, async () => {
          const { books, savings } = await openedWithSavings(
            db,
            700_000,
            40_000,
          );

          const { org, general, ledger } = books;

          const entry = await sent(db, org, {
            from: savings,
            to: ledger,
            fund: general,
            date: day(-3, 4),
            cents: 40_000,
          });

          await expect(retire(books, savings)).resolves.toMatchObject(APPLIED);
          await reconciled(db, books, {
            opening: 700_000,
            closing: 740_000,
            rows: [
              {
                text: "From savings",
                date: day(-3, 4),
                cents: 40_000,
                entry,
                ordinal: 1,
              },
            ],
          });
          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual(
            CLEAR,
          );
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
          await reconciled(db, books, { closing: 740_000, offset: -2 });
          await expect(closeWith(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it("isn't asked for when what it got in the month was given back and it is retired", () =>
        atDesk(async (books) => {
          const { org, general, ledger } = books;
          const savings = await added(db, org, SAVINGS, "New savings");

          const out = await sent(db, org, {
            from: ledger,
            to: savings,
            fund: general,
            date: day(-3, 5),
            cents: 50_000,
          });

          const back = await sent(db, org, {
            from: savings,
            to: ledger,
            fund: general,
            date: day(-3, 20),
            cents: 50_000,
          });

          await expect(retire(books, savings)).resolves.toMatchObject(APPLIED);
          await reconciled(db, books, {
            opening: OPENED_WITH,
            closing: OPENED_WITH,
            rows: [
              {
                text: "To savings",
                date: day(-3, 5),
                cents: -50_000,
                entry: out,
                ordinal: 2,
              },
              {
                text: "Back from savings",
                date: day(-3, 20),
                cents: 50_000,
                entry: back,
                ordinal: 1,
              },
            ],
          });
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
        }));

      it("isn't asked for when it was added by mistake and its one entry was reversed", () =>
        atDesk(async (books) => {
          const { org, general } = books;
          const mistake = await added(db, org, SAVINGS, "Checking, again");

          const entry = await earned(db, org, {
            to: mistake,
            fund: general,
            date: day(-3, 8),
            cents: 700,
          });

          await posted(db, org, reversing(entry, { entry_date: day(-3, 8) }));
          await reconciled(db, books, {
            opening: OPENED_WITH,
            closing: OPENED_WITH,
          });
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
        }));

      it.each([
        ["holds one cent that came in on the last day of the month", 1],
        ["is one cent overdrawn since the last day of the month", -1],
      ])("is asked for when it %s, and can't be retired", (_, cents) =>
        atDesk(async (books) => {
          const { org, general, ledger } = books;
          const cash = await added(db, org, "1020", "Petty cash");
          const [from, to] = cents > 0 ? [ledger, cash] : [cash, ledger];
          await sent(db, org, {
            from,
            to,
            fund: general,
            date: lastDay(-3),
            cents: 1,
          });
          const items: unknown = expect.arrayContaining([unlinked(cash.id, 1)]);
          await expect(bankFinding(db, org, THIRD)).resolves.toMatchObject({
            found: 2,
            items,
          });
          await expect(retire(books, cash)).resolves.toStrictEqual(
            refusedBy("account_holds_money"),
          );
        }),
      );

      it("is asked for when it is zero in total and one fund owes the other, with both amounts", () =>
        atDesk(async (books) => {
          const { org, general, relief, ledger } = books;
          const savings = await added(db, org, SAVINGS, "Savings");

          for (const [fund, from, to] of [
            [general, ledger, savings],
            [relief, savings, ledger],
          ] as const) {
            await sent(db, org, {
              from,
              to,
              fund,
              date: day(-3, 9),
              cents: 10_000,
            });
          }

          await reconciled(db, books, {
            opening: OPENED_WITH,
            closing: OPENED_WITH,
          });
          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual({
            state: "open",
            found: 1,
            amount: 20_000,
            items: [unlinked(savings.id, 20_000)],
          });
          await expect(closeWith(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await expect(retire(books, savings)).resolves.toStrictEqual(
            refusedBy("account_holds_money"),
          );
        }));
    });

    describe("a retired account", () => {
      it("is the only change that money stands in the way of", () =>
        atDesk(async ({ org, general, ledger }) => {
          const savings = await added(db, org, SAVINGS, "Savings");
          await sent(db, org, {
            from: ledger,
            to: savings,
            fund: general,
            date: day(-3, 9),
            cents: 1,
          });
          await expect(
            change(
              db,
              org,
              changing(org, {
                ...(await ledgerAt(db, org, SAVINGS)),
                number: SAVINGS,
                name: "Savings at the credit union",
              }),
            ),
          ).resolves.toMatchObject(APPLIED);
        }));

      it("may still show a balance when it is no bank account", () =>
        atDesk(async (books) => {
          const { org, general, other } = books;
          await moved(db, books, general, day(-3, 5), -700);
          await added(db, org, "5010", "Other costs", other.accountRole);
          await expect(
            retire(books, await ledgerAt(db, org, "5000")),
          ).resolves.toMatchObject(APPLIED);
        }));

      const emptiedLater = async (books: Desk) => {
        const { org, general, ledger } = books;
        const savings = await added(db, org, SAVINGS, "Savings");

        const out = await sent(db, org, {
          from: ledger,
          to: savings,
          fund: general,
          date: day(-3, 5),
          cents: 50_000,
        });

        const back = await sent(db, org, {
          from: savings,
          to: ledger,
          fund: general,
          date: day(-2, 4),
          cents: 50_000,
        });

        await expect(retire(books, savings)).resolves.toMatchObject(APPLIED);
        await withdrawn(books, out, 50_000);

        return { savings, out, back };
      };

      it("keeps the month open that ends while it held money, until its bank account is linked and reconciled", () =>
        atDesk(async (books) => {
          const { org } = books;
          const { savings, out, back } = await emptiedLater(books);
          await expect(closeWith(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await expect(bankFinding(db, org, THIRD)).resolves.toMatchObject({
            items: [
              { ...unlinked(savings.id, 50_000), why: "account_retired" },
            ],
          });

          const bank = await addAccount(db, org, { p_label: "Savings" });

          await expect(
            send(db, org, "link_bank_ledger", linking(org, bank, savings.id)),
          ).resolves.toMatchObject(APPLIED);
          await expect(hardClose(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await reconciled(
            db,
            { org, bank },
            {
              opening: 0,
              closing: 50_000,
              rows: [
                {
                  text: "First deposit",
                  date: day(-3, 6),
                  cents: 50_000,
                  entry: out,
                  ordinal: 1,
                },
              ],
            },
          );
          await expect(hardClose(books, THIRD)).resolves.toMatchObject(APPLIED);

          await reconciled(db, books, {
            offset: -2,
            closing: OPENED_WITH,
            rows: [
              {
                text: "Back from savings",
                date: day(-2, 4),
                cents: 50_000,
                entry: back,
                ordinal: 1,
              },
            ],
          });
          await expect(closeWith(books, SECOND)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await reconciled(
            db,
            { org, bank },
            {
              offset: -2,
              closing: 0,
              rows: [
                {
                  text: "Account closed",
                  date: day(-2, 4),
                  cents: -50_000,
                  entry: back,
                  ordinal: 2,
                },
              ],
            },
          );
          await expect(hardClose(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it("takes no new entry when it is linked, and can't be linked when it was never used", () =>
        atDesk(async (books) => {
          const { org, general, ledger } = books;
          const { savings } = await emptiedLater(books);
          const unused = await added(db, org, "1030", "Never used");
          await expect(retire(books, unused)).resolves.toMatchObject(APPLIED);

          const bank = await addAccount(db, org, { p_label: "Old bank" });

          const link = async (id: string) =>
            await send(db, org, "link_bank_ledger", linking(org, bank, id));

          await expect(link(unused.id)).resolves.toStrictEqual(
            refusedBy("account_retired"),
          );

          const offered = rowsIn((await overview(db, org)).ledger_accounts);

          expect(
            offered.find((one) => one.account_id === unused.id),
          ).toMatchObject({ is_retired: true, has_lines: false });
          expect(
            offered.find((one) => one.account_id === savings.id),
          ).toMatchObject({ is_retired: true, has_lines: true });
          await expect(link(savings.id)).resolves.toMatchObject(APPLIED);
          await expect(
            previewed(
              db,
              org,
              between({
                from: ledger,
                to: savings,
                fund: general,
                date: day(-2, 6),
                cents: 100,
              }),
            ),
          ).resolves.toMatchObject({
            refusals: [{ reason: "account_retired", line: 1 }],
          });
        }));

      it("isn't made of an account that still holds money, in total or in one fund", () =>
        atDesk(async (books) => {
          const { org, general, relief, ledger } = books;
          const savings = await added(db, org, SAVINGS, "Savings");

          const give = async (
            fund: string,
            cents: number,
            from: LedgerAccount,
            to: LedgerAccount,
          ) => {
            await sent(db, org, {
              from,
              to,
              fund,
              date: day(-3, 9),
              cents,
            });
          };

          const held = refusedBy("account_holds_money");
          await give(general, 1, ledger, savings);
          await expect(retire(books, savings)).resolves.toStrictEqual(held);
          await give(relief, 1, savings, ledger);
          await expect(retire(books, savings)).resolves.toStrictEqual(held);
          await give(general, 1, savings, ledger);
          await expect(retire(books, savings)).resolves.toStrictEqual(held);
          await give(relief, 1, ledger, savings);
          await expect(retire(books, savings)).resolves.toMatchObject(APPLIED);

          const main = await ledgerAt(db, org, "1000");
          await added(db, org, "1030", "Another");
          await expect(retire(books, main)).resolves.toStrictEqual(held);

          const spare = await change(db, org, {
            ...retiring(org, main),
            p_action: "add",
            p_chart_entry_id: null,
            p_expected_revision: 0,
            p_chart_role: "other_asset",
            p_number: "1410",
            p_name: "Deposits",
          });

          const asset = {
            id: String(readRow(spare).account_id),
            accountRole: "other_asset",
          };

          await give(general, 1, ledger, asset);
          await expect(retire(books, asset)).resolves.toMatchObject(APPLIED);
        }));

      it("isn't made past the command either while a fund holds money in it, and takes a reversal later", () =>
        atDesk(async (books) => {
          const { org, general, relief, ledger } = books;
          const savings = await added(db, org, SAVINGS, "Savings");

          const pastTheCommand = async ({ id }: Pick<LedgerAccount, "id">) =>
            await asGuard(db, org.tenant, async () => {
              await db.query("SAVEPOINT direct");

              const answer = await attempt(
                db,
                `UPDATE private.accounting_accounts
                    SET retired_at = now(), revision = revision + 1
                  WHERE tenant_id = $1 AND account_id = $2`,
                [org.tenant, id],
              );

              if (!answer.ok) {
                await db.query("ROLLBACK TO SAVEPOINT direct");
              }

              return answer;
            });

          const held = {
            ok: false,
            code: "23514",
            message:
              "accounting_accounts: a bank account that holds money is never retired",
          };

          await sent(db, org, {
            from: ledger,
            to: savings,
            fund: general,
            date: day(-3, 9),
            cents: 1,
          });
          await expect(pastTheCommand(savings)).resolves.toMatchObject(held);

          const other = await sent(db, org, {
            from: savings,
            to: ledger,
            fund: relief,
            date: day(-3, 9),
            cents: 1,
          });

          await expect(pastTheCommand(savings)).resolves.toMatchObject(held);
          await posted(db, org, reversing(other, { entry_date: day(-3, 9) }));

          const back = await sent(db, org, {
            from: savings,
            to: ledger,
            fund: general,
            date: day(-3, 9),
            cents: 1,
          });

          await expect(pastTheCommand(savings)).resolves.toMatchObject({
            ok: true,
          });
          await posted(db, org, reversing(back, { entry_date: day(-3, 10) }));
          await expect(bankFinding(db, org, THIRD)).resolves.toMatchObject({
            found: 2,
          });
        }));
    });

    describe("cash that no bank keeps", () => {
      it("closes a month of the year with a reason, and the close keeps the whole balance", () =>
        atDesk(async (books) => {
          const { org } = books;
          const { cash, entry } = await pettyCash(books);
          await withdrawn(books, entry);
          await expect(bankFinding(db, org, THIRD)).resolves.toStrictEqual({
            state: "open",
            found: 1,
            amount: 5000,
            items: [unlinked(cash.id, 5000)],
          });
          await expect(closeWith(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await db.query("SAVEPOINT rights");
          await withoutFinanceAuthority(db);
          await expect(
            hardClose(books, THIRD, { account_id: cash.id, reason: COUNTED }),
          ).resolves.toStrictEqual(refusedBy("exception_needs_authority"));
          await role(db, null);
          await db.query("ROLLBACK TO SAVEPOINT rights");
          await expect(
            hardClose(books, THIRD, { account_id: cash.id, reason: " " }),
          ).resolves.toStrictEqual(refusedBy("exception_reason_missing"));
          await expect(
            hardClose(books, THIRD, { account_id: cash.id, reason: COUNTED }),
          ).resolves.toMatchObject(APPLIED);

          const [record] = await recordsOf(db, org);
          expect(record?.content.exceptions).toStrictEqual([
            {
              account_id: cash.id,
              reason: COUNTED,
              status: "account_not_linked",
              reconciled_through: null,
              reconciliation_id: null,
              bank_account_id: null,
              open_items: 0,
              unexplained: [],
              difference: 5000,
              policy_version: null,
            },
          ]);
        }));

      it("counts with its whole balance at the year end, also when an earlier month closed on it", () =>
        atDesk(async (books) => {
          const { org } = books;
          await yearEndsWith(db, org, SECOND);
          const { cash, entry } = await pettyCash(books);
          const counted = { account_id: cash.id, reason: COUNTED };
          await withdrawn(books, entry);
          await expect(closeWith(books, THIRD, counted)).resolves.toMatchObject(
            APPLIED,
          );
          await reconciled(db, books, {
            offset: -2,
            closing: OPENED_WITH - 5000,
          });

          const open = unfinished(YEAR_CODE);
          await expect(
            closeWith(books, SECOND, counted),
          ).resolves.toStrictEqual(open);
          await allowAtYearEnd(db, org, 4999);
          await expect(
            hardClose(books, SECOND, counted),
          ).resolves.toStrictEqual(open);
          await expect(banksIn(db, org, SECOND)).resolves.toMatchObject([
            { status: "reconciled", difference: 0, may_accept: false },
            { account_id: cash.id, difference: 5000, may_accept: false },
          ]);
          await allowAtYearEnd(db, org, 5000);
          await expect(hardClose(books, SECOND)).resolves.toStrictEqual(open);
          await expect(
            hardClose(books, SECOND, counted),
          ).resolves.toMatchObject(APPLIED);

          const record = (await recordsOf(db, org)).at(-1);
          expect(record?.content).toMatchObject({
            closes_year: true,
            year_end_exception: { amount: 5000 },
            exceptions: [
              {
                account_id: cash.id,
                status: "account_not_linked",
                difference: 5000,
                policy_version: readRow(record?.content.year_end_exception)
                  .policy_version,
              },
            ],
          });
        }));

      it("adds up with a statement that is off by a cent, and never hides it", () =>
        atDesk(async (books) => {
          const { org, ledger } = books;
          await yearEndsWith(db, org, THIRD);
          const { cash, entry } = await pettyCash(books);

          await onPaper(db, books, {
            opening: OPENED_WITH,
            closing: OPENED_WITH - 5001,
            rows: [
              {
                text: "Cash",
                date: day(-3, 9),
                cents: -5000,
                entry,
                ordinal: 2,
              },
            ],
          });

          const both = [
            { account_id: ledger.id, reason: "One cent is open." },
            { account_id: cash.id, reason: COUNTED },
          ];

          await allowAtYearEnd(db, org, 5000);
          await expect(closeWith(books, THIRD, ...both)).resolves.toStrictEqual(
            unfinished(YEAR_CODE),
          );
          await expect(
            bankFinding(db, org, THIRD, YEAR_CODE),
          ).resolves.toMatchObject({ found: 2, amount: 5001 });
          await allowAtYearEnd(db, org, 5001);
          await expect(
            hardClose(books, THIRD, { account_id: cash.id, reason: COUNTED }),
          ).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await expect(hardClose(books, THIRD, ...both)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it("is no longer asked for when it was spent to 0.00 before the year ends", () =>
        atDesk(async (books) => {
          const { org, general, other } = books;
          await yearEndsWith(db, org, SECOND);
          const { cash, entry } = await pettyCash(books);
          await withdrawn(books, entry);
          await closeWith(books, THIRD, {
            account_id: cash.id,
            reason: COUNTED,
          });
          await sent(db, org, {
            from: cash,
            to: other,
            fund: general,
            date: day(-2, 3),
            cents: 5000,
          });
          await reconciled(db, books, {
            offset: -2,
            closing: OPENED_WITH - 5000,
          });
          await expect(closeWith(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it("leaves a linked bank account as it was: it needs a statement, also at zero", () =>
        atDesk(async (books) => {
          const { org } = books;
          await yearEndsWith(db, org, THIRD);
          await reconciled(db, books, {
            opening: OPENED_WITH,
            closing: OPENED_WITH,
          });

          const empty = await added(db, org, SAVINGS, "Savings");
          const bank = await addAccount(db, org, { p_label: "Savings" });
          await applied(
            db,
            org,
            "link_bank_ledger",
            linking(org, bank, empty.id),
          );
          await allowAtYearEnd(db, org, 1_000_000);
          await expect(
            closeWith(books, THIRD, {
              account_id: empty.id,
              reason: "It is empty.",
            }),
          ).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await expect(
            bankFinding(db, org, THIRD, YEAR_CODE),
          ).resolves.toMatchObject({
            items: [{ why: "not_reconciled", difference: null }],
          });
        }));
    });

    it("closes with a reason when a bank keeps the account in another currency", () =>
      atDesk(async (books) => {
        const { org, general, ledger } = books;
        const nairobi = await added(db, org, "1040", "Field office, Nairobi");

        const entry = await sent(db, org, {
          from: ledger,
          to: nairobi,
          fund: general,
          date: day(-3, 9),
          cents: 20_000,
        });

        const bank = await addAccount(db, org, {
          p_label: "Nairobi",
          p_currency: "kes",
        });

        await expect(
          send(db, org, "link_bank_ledger", linking(org, bank, nairobi.id)),
        ).resolves.toStrictEqual(refusedBy("currency_not_supported"));
        await withdrawn(books, entry, 20_000);
        await expect(closeWith(books, THIRD)).resolves.toStrictEqual(
          unfinished(BANK_CODE),
        );
        await expect(
          hardClose(books, THIRD, {
            account_id: nairobi.id,
            reason: "The bank in Nairobi says 25,800.00 shillings.",
          }),
        ).resolves.toMatchObject(APPLIED);
        expect((await recordsOf(db, org))[0]?.content).toMatchObject({
          exceptions: [{ status: "account_not_linked", difference: 20_000 }],
        });
      }));

    describe("books that started from nothing while the bank already held money", () => {
      const EARLIER = "Deposit of 20 July";

      const july = {
        date: day(-5, 20),
        reference: EARLIER,
        amount: -10_000,
        missing_from: "books",
      };

      const august = (opening: number | null, items: JsonObject[]) => ({
        end_date: day(-4, 28),
        closing_balance: 10_500,
        opening_balance: opening,
        opening_list: items,
      });

      const booked = async (books: Desk) => {
        const { org, general, ledger } = books;

        const on = async (date: string, cents: number) =>
          await earned(db, org, { to: ledger, fund: general, date, cents });

        return {
          deposit: await on(day(-4, 1), 10_000),
          interest: await on(day(-4, 27), 500),
        };
      };

      const explained = async (books: Desk, offset = -4) => {
        const { org } = books;
        const { deposit, interest } = await booked(books);

        const id = await onPaper(db, books, {
          offset,
          opening: 10_000,
          items: [july],
          closing: 10_500,
          rows: [
            {
              text: "Interest",
              date: day(-4, 27),
              cents: 500,
              entry: interest,
              ordinal: 1,
            },
          ],
        });

        expect((await shown(db, org, id)).figures).toMatchObject({
          opening_off: 0,
          lines_open: 2,
          lines_open_in: 10_000,
          lines_open_out: -10_000,
        });
        await expect(
          matchedWithItem(db, org, id, { reference: EARLIER, entry: deposit }),
        ).resolves.toMatchObject(APPLIED);
        expect((await shown(db, org, id)).figures).toMatchObject({
          balance_before: 10_000,
          opening_items: -10_000,
          opening_off: 0,
          bank_off: 0,
          books_off: 0,
          lines_open: 0,
          book_balance: 10_500,
          refusals: [],
        });
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          APPLIED,
        );

        return id;
      };

      it("reconciles the first month to 0.00 and goes on from there", () =>
        fromNothing(async (books) => {
          const { org } = books;
          await explained(books);
          await expect(closeWith(books, FOURTH)).resolves.toMatchObject(
            APPLIED,
          );

          for (const [opening, items] of [
            [10_500, []],
            [null, [july]],
          ] as const) {
            await expect(
              send(
                db,
                org,
                "save_bank_reconciliation",
                saving(org, books.bank, {
                  end_date: day(-3, 28),
                  closing_balance: 10_500,
                  opening_balance: opening,
                  opening_list: [...items],
                }),
              ),
            ).resolves.toStrictEqual(refusedBy("opening_not_asked"));
          }

          await reconciled(db, books, { closing: 10_500 });
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
        }));

      it("closes the year to 0.00 without a standard", () =>
        fromNothing(async (books) => {
          await yearEndsWith(db, books.org, FOURTH);
          await explained(books);
          await expect(closeWith(books, FOURTH)).resolves.toMatchObject(
            APPLIED,
          );
          expect((await recordsOf(db, books.org))[0]?.content).toMatchObject({
            closes_year: true,
            exceptions: [],
          });
        }));

      it("asks for the balance beside its items, for a day before the books began, and for the whole difference", () =>
        fromNothing(async (books) => {
          const { org, bank } = books;

          const save = async (
            opening: number | null,
            items: JsonObject[],
            work: { id: string; revision: number } | null = null,
          ) =>
            await send(
              db,
              org,
              "save_bank_reconciliation",
              saving(org, bank, august(opening, items), work),
            );

          await expect(save(null, [july])).resolves.toStrictEqual(
            refusedBy("opening_balance_missing"),
          );
          await expect(
            save(10_000, [{ ...july, date: day(-4, 1) }]),
          ).resolves.toStrictEqual(refusedBy("open_item_too_late"));

          const id = String(
            (await save(10_000, [{ ...july, amount: -9999 }]))
              .reconciliation_id,
          );

          expect((await shown(db, org, id)).figures).toMatchObject({
            has_opening: false,
            opening_off: 1,
          });
          expect(
            readRow((await shown(db, org, id)).figures).refusals,
          ).toContain("opening_unexplained");
          await expect(
            save(null, [], await workOf(db, org, id)),
          ).resolves.toMatchObject(APPLIED);
          expect((await shown(db, org, id)).figures).toMatchObject({
            balance_before: 0,
            opening_off: 0,
          });
        }));
    });

    describe("the preview of an entry", () => {
      it("says that a finished statement protects the date, with the account and the day of the refusal", () =>
        atDesk(async (books) => {
          const { org, general, relief, ledger, other } = books;
          await reconciled(db, books, {
            opening: OPENED_WITH,
            closing: OPENED_WITH,
          });

          const label = rowsIn((await overview(db, org)).bank_accounts)[0]
            ?.label;

          const last = month(-2).replace(/\d\d$/u, "01");

          const end = new Date(Date.parse(`${last}T00:00:00Z`) - 86_400_000)
            .toISOString()
            .slice(0, 10);

          const refusal = {
            reason: "balance_is_reconciled",
            bank_account: label,
            end_date: end,
          };

          for (const date of [day(-3, 1), end]) {
            const entry = moving(books, general, date, -100);
            await expect(previewed(db, org, entry)).resolves.toMatchObject({
              refusals: [refusal],
            });
            await db.query("SAVEPOINT entry");
            await expect(post(db, org, entry)).resolves.toMatchObject(APPLIED);
            await role(db, null);

            const saved = await attempt(
              db,
              "SET CONSTRAINTS private.accounting_entry_lines_reconciled IMMEDIATE",
            );

            expect(saved).toMatchObject({
              ok: false,
              code: "23R01",
              message: "accounting_entry_changes_reconciled_balance",
            });
            await db.query("ROLLBACK TO SAVEPOINT entry");
          }

          await expect(
            previewed(db, org, moving(books, general, last, -100)),
          ).resolves.toMatchObject({ refusals: [] });

          const share = moving(books, general, day(-3, 9), 1, {
            lines: [
              line(ledger, general, "credit", 400),
              line(other, general, "debit", 400),
              line(ledger, relief, "debit", 400),
              line(other, relief, "credit", 400),
            ],
          });

          await expect(previewed(db, org, share)).resolves.toMatchObject({
            refusals: [],
          });
        }));

      it.each([
        ["sees both legal entities", true],
        ["sees only the first", false],
      ])(
        "says nothing about a bank account of another legal entity to a person who %s",
        (_, seesBoth) =>
          inTx(db, async () => {
            const first = await entryBooks(db);
            const second = await neighbourBooks(db, first);

            const who = seesBoth
              ? await tenantAdmin(db, first.org)
              : await adminOfOneEntity(db, first.org);

            const books = await deskOn(
              db,
              second.org,
              second.general,
              second.relief,
            );

            await reconciled(db, books, { closing: 0 });

            const draft = moving(
              { ledger: second.bank, other: first.expense },
              first.general,
              day(-3, 1),
              -100,
            );

            await expect(
              previewed(db, first.org, draft, who),
            ).resolves.toMatchObject({
              refusals: [{ reason: "account_unknown", line: 1 }],
            });

            const own = await deskOn(
              db,
              first.org,
              first.general,
              first.relief,
            );

            await reconciled(db, own, { closing: 0 });
            await expect(
              previewed(
                db,
                first.org,
                moving(own, first.general, day(-3, 1), -100),
                who,
              ),
            ).resolves.toMatchObject({
              refusals: [{ reason: "balance_is_reconciled" }],
            });
          }),
      );

      it("says nothing about an account of earlier books of the same legal entity", () =>
        atDesk(async (books) => {
          const { org, general, ledger } = books;
          await reconciled(db, books, {
            opening: OPENED_WITH,
            closing: OPENED_WITH,
          });

          const draft = moving(books, general, day(-3, 1), -100);
          await expect(previewed(db, org, draft)).resolves.toMatchObject({
            refusals: [{ reason: "balance_is_reconciled" }],
          });
          await role(db, null);
          await db.query(
            `SET CONSTRAINTS ALL IMMEDIATE;
             ALTER TABLE private.accounting_accounts DISABLE TRIGGER USER;
             SET LOCAL session_replication_role = replica;`,
          );
          await db.query(
            `UPDATE private.accounting_accounts
                SET native_preparation = native_preparation + 1
              WHERE tenant_id = $1 AND account_id = $2`,
            [org.tenant, ledger.id],
          );
          await db.query("SET LOCAL session_replication_role = origin");
          await expect(previewed(db, org, draft)).resolves.toMatchObject({
            refusals: [{ reason: "account_unknown" }],
          });
        }));

      it("says it for a reversal too, beside every other refusal", () =>
        atDesk(async (books) => {
          const { org, general } = books;
          const entry = await moved(db, books, general, day(-3, 10), 6592);
          await reconciled(db, books, {
            opening: OPENED_WITH,
            closing: OPENED_WITH + 6592,
            rows: [
              {
                text: "Gift",
                date: day(-3, 11),
                cents: 6592,
                entry,
                ordinal: 1,
              },
            ],
          });
          await expect(
            previewed(
              db,
              org,
              reversing(entry, { entry_date: day(-3, 12), reason: "" }),
            ),
          ).resolves.toMatchObject({
            refusals: [
              { reason: "reason_missing" },
              { reason: "balance_is_reconciled" },
            ],
          });
        }));
    });
  },
);
