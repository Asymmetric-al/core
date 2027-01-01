import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  addAccount,
  bankRow,
  callBank,
  withdrawing,
} from "../issue-1086/bank-evidence-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  entryBooks,
  neighbourBooks,
  posted,
  reversing,
} from "./accounting-entries-harness";
import { act, month, softClose } from "./accounting-periods-harness";
import {
  added,
  adminOfOneEntity,
  between,
  bothLines,
  earned,
  matchedWithItem,
  onPaper,
  reconciled,
  sent,
} from "./bank-accounts-harness";
import type { Moving } from "./bank-accounts-harness";
import {
  applied,
  bankId,
  day,
  desk,
  deskOn,
  imported,
  itemId,
  lastDay,
  linking,
  match,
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
import { change, changing, retiring } from "./chart-of-accounts-harness";
import {
  closedForGood,
  fillSlots,
  readClose,
  recordsOf,
  settleClose,
  tryToClose,
  unfinished,
} from "./hard-close-harness";
import { rowsIn } from "./openings-harness";
import {
  BANK_CODE,
  OPENED_WITH,
  YEAR_CODE,
  allowAtYearEnd,
  bankFinding,
  banksIn,
  finish,
  withExceptions,
  yearEndsWith,
} from "./year-end-harness";

const FOURTH = month(-4);

const THIRD = month(-3);

const SECOND = month(-2);

const APPLIED = { outcome: "applied" };

const CLEAR = { state: "clear", found: 0, amount: null, items: [] };

const SPARE = "1030";

const DEPOSIT = "Deposit nobody entered";

const WHY = "The bank owes us an answer about one deposit.";

const refusedBy = (reason: string) => ({ outcome: "refused", reason });

const UNKNOWN = "unknown";

const USED = "link_is_used";

const LINKED = [
  "still linked",
  "unlinked and linked again",
  "moved to another account of the books",
  "linked, and its account retired",
] as const;

const UNLINKED = ["unlinked", "unlinked, and its account retired"] as const;

const REPLACED = "replaced by another bank account";

type Change =
  | (typeof LINKED)[number]
  | (typeof UNLINKED)[number]
  | typeof REPLACED;

type Closed =
  | "with a known amount"
  | "with an unknown amount"
  | "without a reason";

type Counted = number | typeof UNKNOWN | typeof USED;

type Papers = {
  none: Counted;
  unfinished: Counted;
  finished: Counted;
  "finished a day early": Counted;
};

const AT_THE_YEAR_END = [
  {
    closed: "with a known amount",
    changes: LINKED,
    counts: {
      none: UNKNOWN,
      unfinished: 7500,
      finished: 1,
      "finished a day early": 7500,
    },
  },
  {
    closed: "with a known amount",
    changes: UNLINKED,
    counts: {
      none: UNKNOWN,
      unfinished: UNKNOWN,
      finished: USED,
      "finished a day early": USED,
    },
  },
  {
    closed: "with a known amount",
    changes: [REPLACED],
    counts: {
      none: UNKNOWN,
      unfinished: UNKNOWN,
      finished: UNKNOWN,
      "finished a day early": UNKNOWN,
    },
  },
  {
    closed: "with an unknown amount",
    changes: LINKED,
    counts: {
      none: UNKNOWN,
      unfinished: UNKNOWN,
      finished: 1,
      "finished a day early": UNKNOWN,
    },
  },
  {
    closed: "with an unknown amount",
    changes: UNLINKED,
    counts: {
      none: UNKNOWN,
      unfinished: UNKNOWN,
      finished: USED,
      "finished a day early": USED,
    },
  },
  {
    closed: "with an unknown amount",
    changes: [REPLACED],
    counts: {
      none: UNKNOWN,
      unfinished: UNKNOWN,
      finished: UNKNOWN,
      "finished a day early": UNKNOWN,
    },
  },
  {
    closed: "without a reason",
    changes: LINKED,
    counts: {
      none: UNKNOWN,
      unfinished: 1,
      finished: 1,
      "finished a day early": 1,
    },
  },
  {
    closed: "without a reason",
    changes: UNLINKED,
    counts: {
      none: 0,
      unfinished: UNKNOWN,
      finished: USED,
      "finished a day early": USED,
    },
  },
  {
    closed: "without a reason",
    changes: [REPLACED],
    counts: {
      none: UNKNOWN,
      unfinished: 1,
      finished: 1,
      "finished a day early": 1,
    },
  },
] satisfies { closed: Closed; changes: readonly Change[]; counts: Papers }[];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what was accepted or left open about a bank account stays counted",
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

    const hardClose = async (
      { org }: Pick<Desk, "org">,
      start: string,
      ...accounts: { id: string }[]
    ) => {
      const answer = await tryToClose(
        db,
        org,
        start,
        withExceptions(
          ...accounts.map(({ id }) => ({ account_id: id, reason: WHY })),
        ),
      );

      await settleClose(db);

      return answer;
    };

    const closeWith = async (
      books: Pick<Desk, "org">,
      start: string,
      ...accounts: { id: string }[]
    ) => {
      await softClose(db, books.org, start);

      return await hardClose(books, start, ...accounts);
    };

    const relink = async (
      { org, bank }: Pick<Desk, "org" | "bank">,
      account: string | null,
      revision = 1,
    ) =>
      await applied(
        db,
        org,
        "link_bank_ledger",
        linking(org, bank, account, revision),
      );

    const labelOf = async ({ org, bank }: Pick<Desk, "org" | "bank">) =>
      readText(
        rowsIn((await overview(db, org)).bank_accounts).find(
          (one) => one.bank_account_id === bank,
        )?.label,
      );

    const bankOf = async (books: Desk, start: string, id = books.ledger.id) =>
      (await banksIn(db, books.org, start)).find(
        (one) => one.account_id === id,
      );

    const booksWithADesk = async (closes = SECOND) => {
      const { org, general, relief } = await entryBooks(db);
      await yearEndsWith(db, org, closes);
      await closedForGood(db, org, FOURTH);

      return await deskOn(db, org, general, relief);
    };

    const depositAtTheBank = async (books: Desk, date = day(-3, 4)) =>
      await imported(db, books, [bankRow(date, 7500, DEPOSIT)]);

    const accepted = async (books: Desk, date = day(-3, 4)) => {
      await depositAtTheBank(books, date);
      const id = await onPaper(db, books, { closing: 7500 });
      await expect(settle(db, books.org, id, "finish")).resolves.toMatchObject({
        refusals: ["rows_open", "books_off"],
      });
      await expect(
        closeWith(books, THIRD, books.ledger),
      ).resolves.toMatchObject(APPLIED);

      return id;
    };

    const written = async (
      { org, bank }: Pick<Desk, "org" | "bank">,
      statement: { end_date: string; closing_balance: number },
      work: string | null = null,
    ) =>
      readText(
        (
          await applied(
            db,
            org,
            "save_bank_reconciliation",
            saving(
              org,
              bank,
              statement,
              work === null ? null : await workOf(db, org, work),
            ),
          )
        ).reconciliation_id,
      );

    const withdrawn = async ({ org }: Pick<Desk, "org">, statement: string) => {
      await expect(
        callBank(
          db,
          org.finance,
          "withdraw_bank_statement",
          withdrawing(org, statement),
        ),
      ).resolves.toMatchObject({ data: APPLIED });
    };

    const anotherBank = async (books: Desk): Promise<Desk> => ({
      ...books,
      bank: await addAccount(db, books.org, { p_label: "Another bank" }),
    });

    const retired = async ({ org, ledger }: Desk) => {
      await expect(
        change(db, org, retiring(org, { id: ledger.id, revision: 1 })),
      ).resolves.toMatchObject(APPLIED);
    };

    const closesWith = async (
      books: Pick<Desk, "org">,
      cents: number,
      ...accounts: { id: string }[]
    ) => {
      await allowAtYearEnd(db, books.org, cents - 1);
      await expect(
        closeWith(books, SECOND, ...accounts),
      ).resolves.toStrictEqual(unfinished(YEAR_CODE));
      await allowAtYearEnd(db, books.org, cents);
      await expect(
        hardClose(books, SECOND, ...accounts),
      ).resolves.toMatchObject(APPLIED);
    };

    const withException = (run: (books: Desk) => Promise<void>) =>
      inTx(db, async () => {
        const books = await booksWithADesk();
        await accepted(books);
        await run(books);
      });

    const unlinkedWithNothing = async (books: Desk, work: string) => {
      await written(books, { end_date: lastDay(-1), closing_balance: 0 }, work);
      await relink(books, null);
    };

    const withOnlyTheAmount = (run: (books: Desk) => Promise<void>) =>
      inTx(db, async () => {
        const books = await booksWithADesk();
        const work = await onPaper(db, books, { closing: 7500 });
        await expect(
          closeWith(books, THIRD, books.ledger),
        ).resolves.toMatchObject(APPLIED);
        await unlinkedWithNothing(books, work);
        await run(books);
      });

    const enteredAndFinished = async (books: Desk, id: string) => {
      const { org, ledger, general } = books;

      const entry = await earned(db, org, {
        to: ledger,
        fund: general,
        date: day(-2, 3),
        cents: 7500,
      });

      await match(db, org, id, [
        together([await bankId(db, org, id, DEPOSIT)], [{ entry }]),
      ]);
      await finish(db, org, id);
    };

    describe("an exception of an earlier month", () => {
      it("is kept with the bank account it was about", () =>
        withException(async (books) => {
          const [, record] = await recordsOf(db, books.org);
          expect(record?.content.exceptions).toMatchObject([
            {
              account_id: books.ledger.id,
              bank_account_id: books.bank,
              status: "not_reconciled",
              difference: 7500,
              unexplained: [],
            },
          ]);
        }));

      it.each([0, 500])(
        "counts at the year end after its bank account is unlinked with nothing left of it, beside the %i cents in the books",
        (held) =>
          withOnlyTheAmount(async (books) => {
            const { org, ledger, general, bank } = books;

            if (held > 0) {
              await earned(db, org, {
                to: ledger,
                fund: general,
                date: day(-2, 5),
                cents: held,
              });
            }

            await expect(
              bankFinding(db, org, SECOND, YEAR_CODE),
            ).resolves.toStrictEqual({
              state: "open",
              found: 1,
              amount: 7500 + held,
              items: [
                {
                  id: ledger.id,
                  why: held > 0 ? "account_not_linked" : "not_explained",
                  reconciled_through: null,
                  difference: 7500 + held,
                },
              ],
            });

            const open = unfinished(YEAR_CODE);
            await expect(closeWith(books, SECOND)).resolves.toStrictEqual(open);
            await expect(
              hardClose(books, SECOND, ledger),
            ).resolves.toStrictEqual(open);
            await allowAtYearEnd(db, org, 7499 + held);
            await expect(
              hardClose(books, SECOND, ledger),
            ).resolves.toStrictEqual(open);
            await allowAtYearEnd(db, org, 7500 + held);
            await expect(hardClose(books, SECOND)).resolves.toStrictEqual(open);
            await expect(
              hardClose(books, SECOND, ledger),
            ).resolves.toMatchObject(APPLIED);
            expect(
              (await recordsOf(db, org)).at(-1)?.content.exceptions,
            ).toMatchObject([
              {
                account_id: ledger.id,
                bank_account_id: null,
                difference: held,
                unexplained: [
                  {
                    why: "exception",
                    bank_account_id: bank,
                    bank_account: await labelOf(books),
                    month: THIRD,
                    amount: 7500,
                  },
                ],
              },
            ]);
          }),
      );

      it("counts after its ledger account is retired", () =>
        withOnlyTheAmount(async (books) => {
          const { org, ledger } = books;
          await added(db, org, SPARE, "Savings");
          await expect(
            change(db, org, retiring(org, { id: ledger.id, revision: 1 })),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 7500 });
        }));

      it("counts after its ledger account becomes another kind of account", () =>
        withOnlyTheAmount(async (books) => {
          const { org, ledger } = books;
          await added(db, org, SPARE, "Savings");
          await expect(
            change(
              db,
              org,
              changing(org, {
                id: ledger.id,
                revision: 1,
                number: "1410",
                name: "Deposits",
                accountRole: "other_asset",
              }),
            ),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 7500 });
        }));

      it("counts next to another bank account's own difference, and isn't ended by its finished statement", () =>
        withOnlyTheAmount(async (books) => {
          const { org, ledger, bank } = books;
          const other = await anotherBank(books);
          await relink(other, ledger.id, 0);
          const id = await onPaper(db, other, { closing: 40, offset: -2 });
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 7540 });
          await written(
            other,
            { end_date: lastDay(-2), closing_balance: 0 },
            id,
          );
          await finish(db, org, id);
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            status: "not_explained",
            bank_account_id: other.bank,
            difference: 0,
            unexplained: [
              {
                why: "exception",
                bank_account_id: bank,
                month: THIRD,
                amount: 7500,
              },
            ],
          });
          await closesWith(books, 7500, ledger);
        }));

      it("adds up when two bank accounts that belonged to one account of the books both had one", () =>
        inTx(db, async () => {
          const last = month(-1);
          const books = await booksWithADesk(last);
          const { org, ledger, bank } = books;
          const work = await onPaper(db, books, { closing: 7500 });
          await expect(closeWith(books, THIRD, ledger)).resolves.toMatchObject(
            APPLIED,
          );
          await unlinkedWithNothing(books, work);
          const other = await anotherBank(books);
          await relink(other, ledger.id, 0);

          const paper = await onPaper(db, other, { closing: 5000, offset: -2 });

          await expect(closeWith(books, SECOND, ledger)).resolves.toMatchObject(
            APPLIED,
          );
          await unlinkedWithNothing(other, paper);

          const unexplained: unknown = expect.arrayContaining([
            expect.objectContaining({
              bank_account_id: bank,
              month: THIRD,
              amount: 7500,
            }),
            expect.objectContaining({
              bank_account_id: other.bank,
              month: SECOND,
              amount: 5000,
            }),
          ]);

          await expect(bankOf(books, last)).resolves.toMatchObject({
            unexplained,
          });
          await expect(
            bankFinding(db, org, last, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 12_500 });
        }));

      it("ends when a bank account that was replaced gets an account of its own and is finished there", () =>
        withException(async (books) => {
          const { org, ledger } = books;
          await relink(books, null);
          const other = await anotherBank(books);
          await relink(other, ledger.id, 0);
          await reconciled(db, other, { closing: 0, offset: -2 });
          const own = await added(db, org, SPARE, "The old bank");
          await relink(books, own.id, 2);
          const id = await onPaper(db, books, { closing: 7500, offset: -2 });
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 7500 });
          await enteredAndFinished({ ...books, ledger: own }, id);
          await expect(closeWith(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it("is one amount when its bank account moves to another account of the books", () =>
        withException(async (books) => {
          const { org } = books;
          const right = await added(db, org, SPARE, "The right account");
          await relink(books, right.id);
          await onPaper(db, books, { closing: 7500, offset: -2 });
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({
            found: 1,
            amount: 7500,
            items: [{ id: right.id, difference: 7500 }],
          });
          await closesWith(books, 7500, right);
        }));

      it("counts in full after the import was withdrawn and the unfinished statement says less", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { bank, ledger } = books;
          const statement = await depositAtTheBank(books);
          const id = await onPaper(db, books, { closing: 7500 });
          await closeWith(books, THIRD, ledger);
          await withdrawn(books, statement);
          await written(
            books,
            { end_date: lastDay(-2), closing_balance: 1 },
            id,
          );
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            status: "not_reconciled",
            difference: 1,
            unexplained: [
              {
                why: "exception",
                bank_account_id: bank,
                month: THIRD,
                amount: 7500,
              },
            ],
          });
          await closesWith(books, 7500, ledger);
        }));

      it("stays unknown when its bank account is linked again with an unfinished statement", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { org, ledger } = books;
          const statement = await depositAtTheBank(books);
          await relink(books, null);
          await closeWith(books, THIRD, ledger);
          await withdrawn(books, statement);
          await relink(books, ledger.id, 2);
          const id = await onPaper(db, books, { closing: 1, offset: -2 });
          await allowAtYearEnd(db, org, 1_000_000);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: null });
          await expect(closeWith(books, SECOND, ledger)).resolves.toStrictEqual(
            unfinished(YEAR_CODE),
          );
          await written(
            books,
            { end_date: lastDay(-2), closing_balance: 0 },
            id,
          );
          await finish(db, org, id);
          await expect(hardClose(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it("is replaced when its month is reopened and closed with another amount", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { org, ledger } = books;
          const id = await onPaper(db, books, { closing: 7500 });
          await closeWith(books, THIRD, ledger);
          await expect(
            act(db, org, "reopen_to_soft_closed", THIRD),
          ).resolves.toMatchObject(APPLIED);
          await written(
            books,
            { end_date: lastDay(-3), closing_balance: 7400 },
            id,
          );
          await expect(hardClose(books, THIRD, ledger)).resolves.toMatchObject(
            APPLIED,
          );
          await unlinkedWithNothing(books, id);
          await closesWith(books, 7400, ledger);
          await expect(
            act(db, org, "reopen_to_soft_closed", SECOND),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ amount: 7400 });
        }));

      it("ends when the bank account is reconciled with the right ledger account", () =>
        withException(async (books) => {
          const { org } = books;
          const right = await added(db, org, SPARE, "The right account");
          await relink(books, right.id);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: null });
          await imported(db, books, [bankRow(day(-3, 8), 33, "Interest")]);
          const id = await onPaper(db, books, { closing: 7533, offset: -2 });

          const interest = await earned(db, org, {
            to: right,
            fund: books.general,
            date: day(-2, 2),
            cents: 33,
          });

          await match(db, org, id, [
            together(
              [await bankId(db, org, id, "Interest")],
              [{ entry: interest }],
            ),
          ]);
          await enteredAndFinished({ ...books, ledger: right }, id);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toStrictEqual(CLEAR);
          await expect(closeWith(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it("isn't ended by a statement that stops before the last day of its month", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { org, general } = books;
          const last = lastDay(-3);
          await accepted(books, last);
          const right = await added(db, org, SPARE, "The right account");
          await relink(books, right.id);

          const id = await written(books, {
            end_date: day(-3, Number(last.slice(-2)) - 1),
            closing_balance: 0,
          });

          await finish(db, org, id);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: null });

          const entry = await earned(db, org, {
            to: right,
            fund: general,
            date: day(-2, 3),
            cents: 7500,
          });

          const next = await onPaper(db, books, { closing: 7501, offset: -2 });
          await match(db, org, next, [
            together([await bankId(db, org, next, DEPOSIT)], [{ entry }]),
          ]);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 7500 });
        }));

      it("is one amount as long as its bank account belongs to the same ledger account", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { org, ledger } = books;
          const id = await accepted(books);

          const through = async (closing: number) =>
            await applied(
              db,
              org,
              "save_bank_reconciliation",
              saving(
                org,
                books.bank,
                { end_date: lastDay(-2), closing_balance: closing },
                await workOf(db, org, id),
              ),
            );

          await through(7500);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 7500 });
          await relink(books, null);
          await relink(books, ledger.id, 2);
          await onPaper(db, books, { closing: 7500, offset: -2 });
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            status: "not_reconciled",
            difference: 7500,
            unexplained: [],
          });
        }));

      it("ends when its own statement is finished", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { org, bank } = books;
          const id = await accepted(books);
          await applied(
            db,
            org,
            "save_bank_reconciliation",
            saving(
              org,
              bank,
              { end_date: lastDay(-2), closing_balance: 7500 },
              await workOf(db, org, id),
            ),
          );
          await enteredAndFinished(books, id);
          await expect(closeWith(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it("counts once when two months accepted it, with the larger amount", () =>
        inTx(db, async () => {
          const { org, general, relief } = await entryBooks(db);
          await yearEndsWith(db, org, SECOND);
          const books = await deskOn(db, org, general, relief);
          const { bank, ledger } = books;
          const id = await onPaper(db, books, { closing: 9000, offset: -4 });
          await expect(closeWith(books, FOURTH, ledger)).resolves.toMatchObject(
            APPLIED,
          );
          await applied(
            db,
            org,
            "save_bank_reconciliation",
            saving(
              org,
              bank,
              { end_date: lastDay(-3), closing_balance: 7500 },
              await workOf(db, org, id),
            ),
          );
          await expect(closeWith(books, THIRD, ledger)).resolves.toMatchObject(
            APPLIED,
          );
          expect(
            (await recordsOf(db, org)).flatMap(({ content }) =>
              rowsIn(content.exceptions).map(({ difference }) => difference),
            ),
          ).toStrictEqual([9000, 7500]);
          await unlinkedWithNothing(books, id);
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            difference: 0,
            unexplained: [{ why: "exception", month: FOURTH, amount: 9000 }],
          });
        }));

      it("never fits a standard when nobody knew how far it was off, also beside a known amount", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { org, general, ledger, other } = books;
          await expect(closeWith(books, THIRD, ledger)).resolves.toMatchObject(
            APPLIED,
          );
          await relink(books, null);
          await allowAtYearEnd(db, org, 1_000_000);
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            may_accept: false,
            unexplained: [{ why: "exception", amount: null }],
          });

          const cash = await added(db, org, SPARE, "Petty cash");
          await sent(db, org, {
            from: other,
            to: cash,
            fund: general,
            date: day(-2, 3),
            cents: 5000,
          });
          await expect(
            closeWith(books, SECOND, ledger, cash),
          ).resolves.toStrictEqual(unfinished(YEAR_CODE));
          await expect(bankOf(books, SECOND, cash.id)).resolves.toMatchObject({
            difference: 5000,
            may_accept: false,
          });
        }));

      it("stays unknown when a later month knew the amount", () =>
        inTx(db, async () => {
          const { org, general, relief } = await entryBooks(db);
          await yearEndsWith(db, org, SECOND);
          const books = await deskOn(db, org, general, relief);
          await expect(
            closeWith(books, FOURTH, books.ledger),
          ).resolves.toMatchObject(APPLIED);
          const id = await accepted(books);
          await written(
            books,
            { end_date: lastDay(-2), closing_balance: 1 },
            id,
          );
          await allowAtYearEnd(db, org, 1_000_000);
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            may_accept: false,
            unexplained: [{ why: "exception", month: FOURTH, amount: null }],
          });
        }));

      it("counts only in the month that ends the year when nothing of it is left", () =>
        inTx(db, async () => {
          const last = month(-1);
          const books = await booksWithADesk(last);
          const work = await onPaper(db, books, { closing: 7500 });
          await closeWith(books, THIRD, books.ledger);
          await unlinkedWithNothing(books, work);
          await expect(
            bankFinding(db, books.org, SECOND),
          ).resolves.toStrictEqual(CLEAR);
          await expect(closeWith(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
          await expect(
            bankFinding(db, books.org, last, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 7500 });
        }));

      it.each(["working", "finished"] as const)(
        "isn't ended by a statement that was finished before its month was closed, with the next one %s",
        (next) =>
          inTx(db, async () => {
            const books = await booksWithADesk();
            const { org, bank, ledger } = books;
            await reconciled(db, books, { closing: 0 });

            const later = await onPaper(db, books, { closing: 0, offset: -2 });

            if (next === "finished") {
              await finish(db, org, later);
            }

            const deposit = await depositAtTheBank(books);
            await expect(bankOf(books, THIRD)).resolves.toMatchObject({
              status: "evidence_changed",
              difference: 7500,
            });
            await expect(
              closeWith(books, THIRD, ledger),
            ).resolves.toMatchObject(APPLIED);
            await withdrawn(books, deposit);
            await db.query("SAVEPOINT as_it_was");
            await imported(db, books, [
              bankRow(day(-3, 22), 1, "A different line"),
            ]);
            await expect(bankOf(books, SECOND)).resolves.toMatchObject({
              unexplained: [
                {
                  why: "exception",
                  bank_account_id: bank,
                  month: THIRD,
                  amount: 7500,
                },
              ],
            });
            await closesWith(books, 7500, ledger);
            await db.query("ROLLBACK TO SAVEPOINT as_it_was");
            await expect(bankOf(books, SECOND)).resolves.toMatchObject({
              unexplained: [{ why: "exception", month: THIRD, amount: 7500 }],
            });

            if (next === "finished") {
              await settle(db, org, later, "reopen");
            }

            await finish(db, org, later);
            await expect(closeWith(books, SECOND)).resolves.toMatchObject(
              APPLIED,
            );
          }),
      );

      it("is gone when its month was reopened and closed without it", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { org, ledger } = books;
          const statement = await depositAtTheBank(books);
          await onPaper(db, books, { closing: 7500 });
          await closeWith(books, THIRD, ledger);
          await relink(books, null);
          await expect(
            act(db, org, "reopen_to_soft_closed", THIRD),
          ).resolves.toMatchObject(APPLIED);
          await expect(hardClose(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await callBank(
            db,
            org.finance,
            "withdraw_bank_statement",
            withdrawing(org, statement),
          );
          await relink(books, ledger.id, 2);
          await onPaper(db, books, { closing: 0 });
          await relink(books, null, 3);
          await expect(hardClose(books, THIRD)).resolves.toMatchObject(APPLIED);
          await expect(closeWith(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it("isn't gone when its month was reopened and closed again with the same evidence", () =>
        withException(async (books) => {
          const { org, ledger } = books;
          await relink(books, null);
          await expect(
            act(db, org, "reopen_to_soft_closed", THIRD),
          ).resolves.toMatchObject(APPLIED);
          await expect(hardClose(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await expect(hardClose(books, THIRD, ledger)).resolves.toMatchObject(
            APPLIED,
          );
          await allowAtYearEnd(db, org, 1_000_000);
          await expect(
            bankFinding(db, org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: null });
          await expect(closeWith(books, SECOND, ledger)).resolves.toStrictEqual(
            unfinished(YEAR_CODE),
          );
        }));

      it("counts for cash that got a bank account later, until a statement is finished", () =>
        inTx(db, async () => {
          const first = await entryBooks(db);
          const { org, general, relief } = first;
          const second = await neighbourBooks(db, first);
          await yearEndsWith(db, org, SECOND);
          await closedForGood(db, org, FOURTH);
          const books = await deskOn(db, org, general, relief);
          const { ledger } = books;
          const cash = await added(db, org, "1020", "Petty cash");

          const entry = await sent(db, org, {
            from: ledger,
            to: cash,
            fund: general,
            date: day(-3, 9),
            cents: 5000,
          });

          await onPaper(db, books, { closing: 0 });
          await expect(
            closeWith(books, THIRD, ledger, cash),
          ).resolves.toMatchObject(APPLIED);
          await sent(db, org, {
            from: cash,
            to: ledger,
            fund: general,
            date: day(-2, 5),
            cents: 3000,
          });
          await expect(bankOf(books, SECOND, cash.id)).resolves.toMatchObject({
            status: "account_not_linked",
            difference: 2000,
            unexplained: [],
          });
          const bank = await addAccount(db, org, { p_label: "Cash card" });
          await relink({ org, bank }, cash.id, 0);
          await expect(bankOf(books, SECOND, cash.id)).resolves.toMatchObject({
            status: "not_reconciled",
            bank_account_id: bank,
            unexplained: [
              { why: "exception", bank_account_id: null, amount: 5000 },
            ],
          });
          await expect(
            bankFinding(db, second.org, SECOND, YEAR_CODE),
          ).resolves.toStrictEqual(CLEAR);
          await reconciled(
            db,
            { org, bank },
            {
              closing: 5000,
              rows: [
                {
                  date: day(-3, 9),
                  cents: 5000,
                  text: "Paid in",
                  entry,
                  ordinal: 1,
                },
              ],
            },
          );
          await expect(bankOf(books, SECOND, cash.id)).resolves.toMatchObject({
            unexplained: [],
          });
        }));
    });

    describe("a bank account that was unlinked before anybody accepted anything", () => {
      const unlinkedWith = async (books: Desk) => {
        await expect(bankOf(books, THIRD)).resolves.toMatchObject({
          status: "not_explained",
          difference: 0,
          may_accept: true,
          unexplained: [
            {
              why: "unlinked",
              bank_account_id: books.bank,
              bank_account: await labelOf(books),
              month: null,
              amount: null,
            },
          ],
        });
        await expect(closeWith(books, THIRD)).resolves.toStrictEqual(
          unfinished(BANK_CODE),
        );
      };

      it("is asked for while Asym holds bank lines of it, also when it is unlinked twice", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { org } = books;
          const statement = await depositAtTheBank(books);
          await relink(books, null);
          await unlinkedWith(books);
          await relink(books, null, 2);
          await expect(hardClose(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await callBank(
            db,
            org.finance,
            "withdraw_bank_statement",
            withdrawing(org, statement),
          );
          await expect(hardClose(books, THIRD)).resolves.toMatchObject(APPLIED);
        }));

      it("counts by the record of a month that was closed with it, until that month is closed without it", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          const { org, ledger, bank } = books;
          const statement = await depositAtTheBank(books);
          await relink(books, null);
          await expect(closeWith(books, THIRD, ledger)).resolves.toMatchObject(
            APPLIED,
          );
          await callBank(
            db,
            org.finance,
            "withdraw_bank_statement",
            withdrawing(org, statement),
          );
          await allowAtYearEnd(db, org, 1_000_000);
          await expect(closeWith(books, SECOND, ledger)).resolves.toStrictEqual(
            unfinished(YEAR_CODE),
          );
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            status: "not_explained",
            may_accept: false,
            unexplained: [
              {
                why: "exception",
                bank_account_id: bank,
                month: THIRD,
                amount: null,
              },
            ],
          });
          await expect(
            act(db, org, "reopen_to_soft_closed", THIRD),
          ).resolves.toMatchObject(APPLIED);
          await expect(hardClose(books, THIRD)).resolves.toMatchObject(APPLIED);
          await expect(hardClose(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }));

      it.each([
        {
          named: "an opening balance",
          paper: {
            opening: 10_000,
            closing: 0,
            items: [
              {
                date: day(-5, 20),
                reference: DEPOSIT,
                amount: -10_000,
                missing_from: "books",
              },
            ],
          },
        },
        { named: "a closing balance", paper: { closing: 10_000 } },
      ])(
        "is asked for when its given-up statement named $named, until a newer one that reaches as far corrects it",
        ({ paper }) =>
          inTx(db, async () => {
            const books = await booksWithADesk();
            const { ledger } = books;
            await onPaper(db, books, paper);
            await relink(books, null);
            await relink(books, null, 2);
            await unlinkedWith(books);
            await relink(books, ledger.id, 3);
            await relink(books, null, 4);
            await expect(hardClose(books, THIRD)).resolves.toStrictEqual(
              unfinished(BANK_CODE),
            );
            await relink(books, ledger.id, 5);
            await onPaper(db, books, { closing: 0, offset: -4 });
            await relink(books, null, 6);
            await expect(hardClose(books, THIRD)).resolves.toStrictEqual(
              unfinished(BANK_CODE),
            );
            await relink(books, ledger.id, 7);
            await onPaper(db, books, { closing: 0 });
            await relink(books, null, 8);
            await expect(hardClose(books, THIRD)).resolves.toMatchObject(
              APPLIED,
            );
          }),
      );

      it("is asked for in every month while its given-up statement has a balance", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          await onPaper(db, books, { closing: 7500, offset: -2 });
          await relink(books, null);
          await expect(closeWith(books, THIRD)).resolves.toStrictEqual(
            unfinished(BANK_CODE),
          );
          await expect(
            hardClose(books, THIRD, books.ledger),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            bankFinding(db, books.org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: null });
        }));

      it("is asked for by each statement that was given up together", () =>
        inTx(db, async () => {
          const { org, general, relief } = await entryBooks(db);
          const books = await deskOn(db, org, general, relief);
          const { ledger } = books;

          const entry = await earned(db, org, {
            to: ledger,
            fund: general,
            date: day(-3, 6),
            cents: 7500,
          });

          const first = await onPaper(db, books, {
            opening: 7500,
            closing: 7500,
            items: [
              {
                date: day(-5, 20),
                reference: DEPOSIT,
                amount: -7500,
                missing_from: "books",
              },
            ],
          });

          await matchedWithItem(db, org, first, { reference: DEPOSIT, entry });
          await finish(db, org, first);
          const second = await onPaper(db, books, { closing: 0, offset: -2 });
          await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
            APPLIED,
          );
          await written(
            books,
            { end_date: lastDay(-2), closing_balance: 0 },
            second,
          );
          await relink(books, null);
          await expect(bankOf(books, THIRD)).resolves.toMatchObject({
            unexplained: [{ why: "unlinked", bank_account_id: books.bank }],
          });
        }));

      it("isn't asked for because of lines that the opening of the books already holds", () =>
        inTx(db, async () => {
          const books = await desk(db);

          const kept = async () =>
            (await bankOf(books, THIRD))?.unexplained ?? [];

          await imported(db, books, [
            bankRow(day(-4, 20), 7500, "Before the opening"),
          ]);
          await relink(books, null);
          await expect(kept()).resolves.toStrictEqual([]);
          await depositAtTheBank(books);
          await expect(kept()).resolves.toMatchObject([{ why: "unlinked" }]);
        }));

      it.each([
        {
          left: "a line that a month was closed with",
          accept: async (books: Desk) => {
            const work = await accepted(books);
            await written(
              books,
              { end_date: lastDay(-1), closing_balance: 0 },
              work,
            );
          },
        },
        {
          left: "a balance that a month was closed with",
          accept: async (books: Desk) => {
            await onPaper(db, books, { closing: 7500 });
            await closeWith(books, THIRD, books.ledger);
          },
        },
        {
          left: "a new line under an older, larger amount",
          accept: async (books: Desk) => {
            const work = await onPaper(db, books, { closing: 10_000 });
            await closeWith(books, THIRD, books.ledger);
            await written(
              books,
              { end_date: lastDay(-1), closing_balance: 0 },
              work,
            );
            await imported(db, books, [
              bankRow(day(-3, 12), 9999, "New deposit"),
            ]);
          },
        },
        {
          left: "a smaller line in the place of the one a month was closed with",
          accept: async (books: Desk) => {
            const deposit = await depositAtTheBank(books);
            const work = await onPaper(db, books, { closing: 7500 });
            await closeWith(books, THIRD, books.ledger);
            await withdrawn(books, deposit);
            await imported(db, books, [
              bankRow(day(-3, 23), -7000, "Actual payment"),
            ]);
            await expect(bankOf(books, THIRD)).resolves.toMatchObject({
              difference: 14_500,
            });
            await written(
              books,
              { end_date: lastDay(-1), closing_balance: 0 },
              work,
            );
          },
        },
      ])(
        "is known to nobody in any month while Asym holds $left",
        ({ accept }) =>
          inTx(db, async () => {
            const last = month(-1);
            const books = await booksWithADesk(last);
            const { org, ledger, bank } = books;
            await accept(books);
            await relink(books, null);
            await expect(bankOf(books, SECOND)).resolves.toMatchObject({
              status: "not_explained",
              difference: 0,
              unexplained: [
                {
                  why: "unlinked",
                  bank_account_id: bank,
                  month: null,
                  amount: null,
                },
              ],
            });
            await expect(closeWith(books, SECOND)).resolves.toStrictEqual(
              unfinished(BANK_CODE),
            );
            await expect(
              hardClose(books, SECOND, ledger),
            ).resolves.toMatchObject(APPLIED);
            await allowAtYearEnd(db, org, 1_000_000);
            await expect(
              bankFinding(db, org, last, YEAR_CODE),
            ).resolves.toMatchObject({ found: 1, amount: null });
            await expect(closeWith(books, last, ledger)).resolves.toStrictEqual(
              unfinished(YEAR_CODE),
            );
          }),
      );

      it("isn't asked for because of a line that the bank hasn't booked", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          await imported(db, books, [
            bankRow(day(-3, 4), 7500, DEPOSIT, { status: "pending" }),
          ]);
          await relink(books, null);
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
        }));

      it("isn't asked for before its first bank line", () =>
        inTx(db, async () => {
          const books = await booksWithADesk();
          await depositAtTheBank(books, day(-2, 4));
          await relink(books, null);
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
          await expect(
            bankFinding(db, books.org, SECOND, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: null });
        }));
    });

    it("counts bank lines nobody matched, also when they cancel each other", () =>
      inTx(db, async () => {
        const books = await booksWithADesk();
        const { org, ledger } = books;
        await imported(db, books, [
          bankRow(day(-3, 4), 7500, DEPOSIT),
          bankRow(day(-2, 4), -7500, "Payment nobody entered"),
        ]);
        await onPaper(db, books, { closing: 0, offset: -2 });
        await expect(closeWith(books, THIRD, ledger)).resolves.toMatchObject(
          APPLIED,
        );
        await expect(
          bankFinding(db, org, SECOND, YEAR_CODE),
        ).resolves.toMatchObject({ found: 1, amount: 15_000 });
        await expect(closeWith(books, SECOND, ledger)).resolves.toStrictEqual(
          unfinished(YEAR_CODE),
        );
      }));

    it("counts unmatched rows and withdrawn matches without cancelling either pair", () =>
      inTx(db, async () => {
        const books = await booksWithADesk();
        const { org, ledger } = books;

        const statement = await imported(db, books, [
          bankRow(day(-3, 4), 7500, "Old deposit"),
          bankRow(day(-3, 5), -7500, "Old return"),
        ]);

        const id = await onPaper(db, books, { closing: 0 });
        await match(db, org, id, [
          together(
            [
              await bankId(db, org, id, "Old deposit"),
              await bankId(db, org, id, "Old return"),
            ],
            [],
          ),
        ]);
        await finish(db, org, id);
        await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
        await reconciled(db, books, { closing: 0, offset: -2 });
        await withdrawn(books, statement);
        await imported(db, books, [
          bankRow(day(-3, 14), 4900, "Unrelated deposit"),
          bankRow(day(-3, 18), -4900, "Unrelated payment"),
        ]);
        await expect(
          bankFinding(db, org, SECOND, YEAR_CODE),
        ).resolves.toMatchObject({ found: 1, amount: 24_800 });
        await closesWith(books, 24_800, ledger);
      }));

    it("asks for an unlinked bank account in its own legal entity only", () =>
      inTx(db, async () => {
        const first = await entryBooks(db);
        const { org, general, relief } = first;
        const second = await neighbourBooks(db, first);
        await yearEndsWith(db, org, month(-1));
        await closedForGood(db, org, FOURTH);
        const books = await deskOn(db, org, general, relief);
        const who = await adminOfOneEntity(db, second.org);
        await depositAtTheBank(books);
        await relink(books, null);
        await expect(
          send(
            db,
            second.org,
            "link_bank_ledger",
            linking(second.org, books.bank, second.bank.id, 2),
          ),
        ).resolves.toMatchObject({ outcome: "not_found" });
        await expect(readClose(db, org, THIRD, who)).resolves.toMatchObject({
          outcome: "not_found",
        });
        await expect(bankFinding(db, org, THIRD)).resolves.toMatchObject({
          found: 1,
          amount: null,
        });
        await expect(bankFinding(db, second.org, THIRD)).resolves.toStrictEqual(
          CLEAR,
        );
      }));

    describe("an entry that takes back one that the bank confirmed", () => {
      const CENTS = 10_000;

      const LAST = month(-1);

      const takenBack = async ({ org }: Desk, entry: string, date: string) =>
        await posted(db, org, reversing(entry, { entry_date: date }));

      const withADeposit = (
        run: (books: Desk, entry: string) => Promise<void>,
        closes = SECOND,
      ) =>
        inTx(db, async () => {
          const books = await booksWithADesk(closes);
          const { org, ledger, general } = books;

          const entry = await earned(db, org, {
            to: ledger,
            fund: general,
            date: day(-3, 4),
            cents: CENTS,
          });

          await reconciled(db, books, {
            closing: CENTS,
            rows: [
              {
                text: "Deposit",
                date: day(-3, 6),
                cents: CENTS,
                entry,
                ordinal: 1,
              },
            ],
          });
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
          await run(books, entry);
        });

      it("counts in the last month of the year only, under the standard", () =>
        withADeposit(async (books, entry) => {
          const { org, ledger } = books;
          await takenBack(books, entry, day(-2, 7));
          await reconciled(db, books, { closing: CENTS, offset: -2 });
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            status: "reconciled",
            open_items: 0,
            taken_back: 0,
          });
          await expect(closeWith(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
          await reconciled(db, books, { closing: CENTS, offset: -1 });
          await expect(bankOf(books, LAST)).resolves.toMatchObject({
            open_items: CENTS,
            taken_back: CENTS,
          });
          await expect(
            bankFinding(db, org, LAST, YEAR_CODE),
          ).resolves.toStrictEqual({
            state: "open",
            found: 1,
            amount: CENTS,
            items: [
              {
                id: ledger.id,
                why: "items_open",
                reconciled_through: lastDay(-1),
                difference: CENTS,
              },
            ],
          });
          await allowAtYearEnd(db, org, CENTS - 1);
          await expect(closeWith(books, LAST, ledger)).resolves.toStrictEqual(
            unfinished(YEAR_CODE),
          );
          await allowAtYearEnd(db, org, CENTS);
          await expect(hardClose(books, LAST, ledger)).resolves.toMatchObject(
            APPLIED,
          );
        }, LAST));

      it.each([
        {
          what: "it is matched with the line that shows the money going back",
          change: async (books: Desk, entry: string) => {
            await reconciled(db, books, {
              closing: 0,
              offset: -2,
              rows: [
                {
                  text: "Returned",
                  date: day(-2, 9),
                  cents: -CENTS,
                  entry: await takenBack(books, entry, day(-2, 7)),
                  ordinal: 1,
                },
              ],
            });
          },
        },
        {
          what: "it is matched with the entry that replaces the first one",
          change: async (books: Desk, entry: string) => {
            const { org, ledger, general } = books;
            const reversal = await takenBack(books, entry, day(-2, 7));

            const again = await earned(db, org, {
              to: ledger,
              fund: general,
              date: day(-2, 8),
              cents: CENTS,
            });

            const id = await onPaper(db, books, { closing: CENTS, offset: -2 });
            await match(db, org, id, [
              together([], [{ entry: reversal }, { entry: again }]),
            ]);
            await finish(db, org, id);
          },
        },
        {
          what: "it is matched with its own reversal",
          change: async (books: Desk, entry: string) => {
            const reversal = await takenBack(books, entry, day(-2, 7));
            const undone = await takenBack(books, reversal, day(-2, 8));
            const id = await onPaper(db, books, { closing: CENTS, offset: -2 });
            await match(db, books.org, id, [
              together([], [{ entry: reversal }, { entry: undone }]),
            ]);
            await finish(db, books.org, id);
          },
        },
        {
          what: "it takes back a payment that never went out",
          change: async (books: Desk) => {
            const { org, ledger, other, general } = books;

            const payment = await sent(db, org, {
              from: ledger,
              to: other,
              fund: general,
              date: day(-2, 3),
              cents: 2500,
            });

            await takenBack(books, payment, day(-2, 7));
            await reconciled(db, books, { closing: CENTS, offset: -2 });
          },
        },
        {
          what: "it moves the money to another fund in the same bank account",
          change: async (books: Desk, entry: string) => {
            const { org, ledger, other, general, relief } = books;
            const date = day(-2, 7);
            const out = { from: ledger, to: other, fund: general, date };
            const back = { from: other, to: ledger, fund: relief, date };

            await posted(
              db,
              org,
              between(
                { ...out, cents: 4000 },
                {
                  correction: "adjustment",
                  corrects_entry_id: entry,
                  lines: [
                    ...bothLines({ ...out, cents: 4000 }),
                    ...bothLines({ ...back, cents: 4000 }),
                  ],
                },
              ),
            );
            await reconciled(db, books, { closing: CENTS, offset: -2 });
          },
        },
        {
          what: "it is dated after the year",
          change: async (books: Desk, entry: string) => {
            await reconciled(db, books, { closing: CENTS, offset: -2 });
            await takenBack(books, entry, day(-1, 1));
          },
        },
        {
          what: "it is dated after the year, in a statement that reaches further",
          change: async (books: Desk, entry: string) => {
            await takenBack(books, entry, day(-1, 1));
            await reconciled(db, books, { closing: CENTS, offset: -1 });
          },
        },
        {
          what: "the bank confirms the first entry only after the year",
          change: async (books: Desk) => {
            const { org, ledger, general } = books;

            const late = await earned(db, org, {
              to: ledger,
              fund: general,
              date: day(-2, 20),
              cents: 300,
            });

            await takenBack(books, late, day(-2, 25));
            await reconciled(db, books, { closing: CENTS, offset: -2 });
            await reconciled(db, books, {
              closing: CENTS + 300,
              offset: -1,
              rows: [
                {
                  text: "Late deposit",
                  date: day(-1, 3),
                  cents: 300,
                  entry: late,
                  ordinal: 1,
                },
              ],
            });
          },
        },
      ])("counts nothing when $what", ({ change: changed }) =>
        withADeposit(async (books, entry) => {
          await changed(books, entry);
          await expect(
            bankFinding(db, books.org, SECOND, YEAR_CODE),
          ).resolves.toStrictEqual(CLEAR);
          await expect(closeWith(books, SECOND)).resolves.toMatchObject(
            APPLIED,
          );
        }),
      );

      it("counts as long as the bank shows the money going back only after the year", () =>
        withADeposit(async (books, entry) => {
          const reversal = await takenBack(books, entry, day(-2, 20));
          await reconciled(db, books, { closing: CENTS, offset: -2 });
          await reconciled(db, books, {
            closing: 0,
            offset: -1,
            rows: [
              {
                text: "Returned",
                date: day(-1, 3),
                cents: -CENTS,
                entry: reversal,
                ordinal: 1,
              },
            ],
          });
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            status: "items_open",
            taken_back: CENTS,
          });
          await closesWith(books, CENTS, books.ledger);
        }));

      it("counts only at the bank account that confirmed the first entry", () =>
        withADeposit(async (books) => {
          const { org, ledger, general } = books;

          const second = {
            ...books,
            ledger: await added(db, org, SPARE, "Second account"),
            bank: await addAccount(db, org, { p_label: "Second bank" }),
          };

          await relink(second, second.ledger.id, 0);

          const transfer = await sent(db, org, {
            from: ledger,
            to: second.ledger,
            fund: general,
            date: day(-2, 3),
            cents: 2500,
          });

          await takenBack(books, transfer, day(-2, 7));

          const early = await written(second, {
            end_date: day(-2, 2),
            closing_balance: 0,
          });

          await finish(db, org, early);
          await reconciled(db, second, { closing: 0, offset: -2 });
          await reconciled(db, books, {
            closing: 7500,
            offset: -2,
            rows: [
              {
                text: "Transfer",
                date: day(-2, 5),
                cents: -2500,
                entry: transfer,
                ordinal: 2,
              },
            ],
          });
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            taken_back: 2500,
          });
          await expect(
            bankOf(books, SECOND, second.ledger.id),
          ).resolves.toMatchObject({ status: "reconciled", taken_back: 0 });
        }));

      it("never evens out money in and money out", () =>
        withADeposit(async (books, entry) => {
          const { org, ledger, other, general } = books;

          const payment = await sent(db, org, {
            from: ledger,
            to: other,
            fund: general,
            date: day(-2, 3),
            cents: 2500,
          });

          await reconciled(db, books, {
            closing: 7500,
            offset: -2,
            rows: [
              {
                text: "Payment",
                date: day(-2, 5),
                cents: -2500,
                entry: payment,
                ordinal: 2,
              },
            ],
          });
          await takenBack(books, entry, day(-2, 20));
          await takenBack(books, payment, day(-2, 21));
          await expect(bankOf(books, SECOND)).resolves.toMatchObject({
            taken_back: 12_500,
          });
        }));
    });

    describe("at the year end the larger amount counts, once for each bank account", () => {
      const prepared = async (closed: Closed) => {
        if (closed === "without a reason") {
          const { org, general, relief } = await entryBooks(db);
          await yearEndsWith(db, org, SECOND);
          await closedForGood(db, org, FOURTH, THIRD);

          return { books: await deskOn(db, org, general, relief), work: null };
        }

        const books = await booksWithADesk();

        const work =
          closed === "with a known amount"
            ? await onPaper(db, books, { closing: 7500 })
            : null;

        await expect(
          closeWith(books, THIRD, books.ledger),
        ).resolves.toMatchObject(APPLIED);

        return { books, work };
      };

      const early = day(-3, Number(lastDay(-3).slice(-2)) - 1);

      const papers = {
        none: null,
        unfinished: { end_date: lastDay(-2), closing_balance: 1 },
        finished: { end_date: lastDay(-3), closing_balance: 0 },
        "finished a day early": { end_date: early, closing_balance: 0 },
      };

      const papered = async (
        books: Desk,
        paper: keyof Papers,
        work: string | null,
      ) => {
        const statement = papers[paper];

        if (statement === null) {
          return;
        }

        const id = await written(books, statement, work);

        if (statement.closing_balance === 0) {
          await finish(db, books.org, id);
          await written(books, papers.unfinished);
        }
      };

      const linkedAfter: Record<
        (typeof LINKED)[number] | typeof REPLACED,
        (books: Desk, work: string | null) => Promise<[Desk, string | null]>
      > = {
        "still linked": (books, work) => Promise.resolve([books, work]),
        "linked, and its account retired": async (books, work) => {
          await retired(books);

          return [books, work];
        },
        "unlinked and linked again": async (books) => {
          await relink(books, null);
          await relink(books, books.ledger.id, 2);

          return [books, null];
        },
        "moved to another account of the books": async (books) => {
          const right = await added(db, books.org, "1040", "Right account");
          await relink(books, right.id);

          return [books, null];
        },
        [REPLACED]: async (books) => {
          await relink(books, null);
          const other = await anotherBank(books);
          await relink(other, books.ledger.id, 0);

          return [other, null];
        },
      };

      const isUnlinked = (link: Change): link is (typeof UNLINKED)[number] =>
        UNLINKED.some((one) => one === link);

      const standardThatCloses = async ({
        org,
      }: Desk): Promise<Counted | "nothing"> => {
        const { found, amount, items } = await bankFinding(
          db,
          org,
          SECOND,
          YEAR_CODE,
        );

        const accounts = items.map(({ id }) => ({ id: readText(id) }));

        if (found === 0) {
          const { outcome } = readRow(await closeWith({ org }, SECOND));

          return outcome === "applied" ? 0 : "nothing";
        }

        const cents = amount === null ? null : readInteger(amount);
        await softClose(db, org, SECOND);

        for (const allowed of cents === null
          ? [1_000_000]
          : [cents - 1, cents]) {
          await allowAtYearEnd(db, org, allowed);

          const { outcome } = readRow(
            await hardClose({ org }, SECOND, ...accounts),
          );

          if (outcome === "applied") {
            return allowed;
          }
        }

        return cents === null ? UNKNOWN : "nothing";
      };

      const countedAfter = async (
        closed: Closed,
        link: Change,
        paper: keyof Papers,
      ) =>
        await inTx(db, async () => {
          const { books, work } = await prepared(closed);
          await added(db, books.org, SPARE, "Savings");

          if (!isUnlinked(link)) {
            const [holder, open] = await linkedAfter[link](books, work);
            await papered(holder, paper, open);

            return await standardThatCloses(books);
          }

          await papered(books, paper, work);

          const answer = readRow(
            await send(
              db,
              books.org,
              "link_bank_ledger",
              linking(books.org, books.bank, null, 1),
            ),
          );

          if (answer.outcome !== "applied") {
            return answer.reason;
          }

          if (link === "unlinked, and its account retired") {
            await retired(books);
          }

          return await standardThatCloses(books);
        });

      it.each(
        AT_THE_YEAR_END.flatMap(({ closed, changes, counts }) =>
          changes.map((link) => ({ closed, link, counts })),
        ),
      )(
        "a month closed $closed, then the bank account is $link",
        async ({ closed, link, counts }) => {
          expect({
            none: await countedAfter(closed, link, "none"),
            unfinished: await countedAfter(closed, link, "unfinished"),
            finished: await countedAfter(closed, link, "finished"),
            "finished a day early": await countedAfter(
              closed,
              link,
              "finished a day early",
            ),
          }).toStrictEqual(counts);
        },
      );
    });

    it("counts for two bank accounts what the rule says, in whatever order things happened", () =>
      inTx(db, async () => {
        const NOBODY_KNOWS = Number.POSITIVE_INFINITY;
        const YEAR_END = lastDay(-2);

        type Paper = { end: string; balance: number };

        type Facts = {
          books: Desk;
          revision: number;
          isLinked: boolean;
          work: string | null;
          paper: Paper | null;
          lines: number;
          givenUp: Paper[];
          finishes: { end: string; at: number }[];
          closes: { end: string; at: number; amount: number }[];
        };

        type Step = (bank: Facts, cents: number) => Promise<void>;

        let seed = 441_004;
        let clock = 0;

        const oneOf = (choices: readonly number[]) => {
          seed = (seed * 48_271) % 2_147_483_647;

          return choices[seed % choices.length] ?? 0;
        };

        const now = () => {
          clock += 1;

          return clock;
        };

        const write = async (bank: Facts, end: string, balance: number) => {
          bank.work = await written(
            bank.books,
            { end_date: end, closing_balance: balance },
            bank.work,
          );
          bank.paper = { end, balance };
        };

        const finishAt = async (bank: Facts, end: string) => {
          await write(bank, end, 0);
          await finish(db, bank.books.org, readText(bank.work));
          bank.finishes.push({ end, at: now() });
          bank.work = null;
          bank.paper = null;
        };

        const link = async (bank: Facts, account: Desk["ledger"] | null) => {
          await relink(bank.books, account?.id ?? null, bank.revision);
          bank.revision += 1;
          bank.isLinked = account !== null;
          bank.books.ledger = account ?? bank.books.ledger;
          bank.givenUp.push(...(bank.paper === null ? [] : [bank.paper]));
          bank.work = null;
          bank.paper = null;
        };

        const lineOf = async (
          { books }: Facts,
          offset: number,
          cents: number,
        ) =>
          await imported(db, books, [bankRow(day(offset, 12), cents, "Late")]);

        const offNow = ({ isLinked, paper, finishes, ...bank }: Facts) => {
          if (!isLinked) {
            const newest = bank.givenUp.filter(
              ({ end }, place) =>
                !bank.givenUp.slice(place + 1).some((one) => one.end >= end),
            );

            return bank.lines > 0 || newest.some(({ balance }) => balance !== 0)
              ? NOBODY_KNOWS
              : 0;
          }

          if (paper !== null && paper.end >= YEAR_END) {
            return paper.balance;
          }

          return finishes.some(({ end }) => end >= YEAR_END) ? 0 : NOBODY_KNOWS;
        };

        const byTheRule = (bank: Facts) =>
          Math.max(
            offNow(bank),
            ...bank.closes
              .filter(
                ({ end, at }) =>
                  !bank.finishes.some((one) => one.end >= end && one.at > at),
              )
              .map(({ amount }) => amount),
          );

        const early = day(-3, Number(lastDay(-3).slice(-2)) - 1);

        const endings = {
          nothing: () => Promise.resolve(),
          "a new balance": async (bank, cents) => {
            await write(bank, YEAR_END, cents);
          },
          finished: async (bank) => {
            await finishAt(bank, YEAR_END);
          },
          "finished to the first month": async (bank, cents) => {
            await finishAt(bank, lastDay(-4));
            await write(bank, YEAR_END, cents);
          },
          "finished a day early": async (bank, cents) => {
            await finishAt(bank, early);
            await write(bank, YEAR_END, cents);
          },
          unlinked: async (bank) => {
            await link(bank, null);
          },
          "unlinked at 0.00": async (bank) => {
            await write(bank, YEAR_END, 0);
            await link(bank, null);
          },
          "unlinked at 0.00 with a new line": async (bank, cents) => {
            await write(bank, YEAR_END, 0);
            await lineOf(bank, -2, cents);
            bank.lines += 1;
            await link(bank, null);
          },
          "unlinked at 0.00 after a line was withdrawn": async (
            bank,
            cents,
          ) => {
            await write(bank, YEAR_END, 0);
            await withdrawn(bank.books, await lineOf(bank, -2, cents));
            await link(bank, null);
          },
          "linked again": async (bank, cents) => {
            const { ledger } = bank.books;
            await link(bank, null);
            await link(bank, ledger);
            await write(bank, YEAR_END, cents);
          },
        } satisfies Record<string, Step>;

        const { org, general, relief } = await entryBooks(db);
        await yearEndsWith(db, org, SECOND);
        const first = await deskOn(db, org, general, relief);

        const second = {
          ...first,
          ledger: await added(db, org, SPARE, "Second account"),
          bank: await addAccount(db, org, { p_label: "Second bank" }),
        };

        await relink(second, second.ledger.id, 0);

        const begun = (books: Desk): Facts => ({
          books: { ...books },
          revision: 1,
          isLinked: true,
          work: null,
          paper: null,
          lines: 0,
          givenUp: [],
          finishes: [],
          closes: [],
        });

        const closed = async (banks: Facts[], offset: number) => {
          const end = lastDay(offset);
          const wrong: { bank: Facts; statement: string }[] = [];
          const amounts: number[] = [];

          for (const bank of banks) {
            const amount = oneOf([75, 6400, 50_001, NOBODY_KNOWS]);
            amounts.push(amount);

            if (amount !== NOBODY_KNOWS && oneOf([0, 1, 2]) === 0) {
              await finishAt(bank, end);
              const statement = await lineOf(bank, offset, amount);
              wrong.push({ bank, statement });
            } else if (amount !== NOBODY_KNOWS) {
              await write(bank, end, amount);
            }
          }

          await expect(
            closeWith(
              first,
              month(offset),
              ...banks.map((b) => b.books.ledger),
            ),
          ).resolves.toMatchObject(APPLIED);
          const at = now();

          for (const [place, bank] of banks.entries()) {
            bank.closes.push({ end, at, amount: amounts[place] ?? 0 });
          }

          for (const { bank, statement } of wrong) {
            await withdrawn(bank.books, statement);
          }
        };

        const told: string[] = [];
        const ruled: string[] = [];

        for (const history of [0, 1, 2, 3]) {
          await db.query("SAVEPOINT history");
          const banks = [begun(first), begun(second)];
          await closed(banks, -4);

          if (
            history % 2 === 1 &&
            banks.every(({ finishes }) => finishes.length === 0)
          ) {
            const accounts = banks
              .map(({ books }) => books.ledger)
              .toReversed();

            for (const bank of banks) {
              await link(bank, null);
            }

            for (const [place, bank] of banks.entries()) {
              await link(bank, accounts[place] ?? null);
            }
          }

          await closed(banks, -3);

          for (const ending of [0, 1, 2, 3, 4, 5]) {
            await db.query("SAVEPOINT ending");
            const after = structuredClone(banks);
            const steps: string[] = [];

            for (const bank of after) {
              const possible = Object.entries<Step>(endings).slice(
                0,
                bank.finishes.length === 0 ? undefined : 3,
              );

              const place = oneOf([...possible.keys()]);

              for (const [step, take] of possible.slice(place, place + 1)) {
                await take(bank, oneOf([1, 419, 8010, 60_010]));
                steps.push(
                  `${bank.closes.map(({ amount }) => amount).join(", ")}, ${step}`,
                );
              }
            }

            const { found, amount } = await bankFinding(
              db,
              org,
              SECOND,
              YEAR_CODE,
            );

            const counted = found === 0 ? 0 : (amount ?? NOBODY_KNOWS);
            const [a, b] = after.map(byTheRule);
            const name = `${history}.${ending}: ${steps.join("; ")}`;
            told.push(`${name}: ${JSON.stringify(counted)}`);
            ruled.push(`${name}: ${JSON.stringify((a ?? 0) + (b ?? 0))}`);
            await db.query("ROLLBACK TO SAVEPOINT ending");
          }

          await db.query("ROLLBACK TO SAVEPOINT history");
        }

        expect(told).toStrictEqual(ruled);
      }));

    describe("the items of a first statement in books that began from nothing", () => {
      const EARLIER = "From before the books";

      const item = (extra: JsonObject = {}) => ({
        date: day(-5, 20),
        reference: EARLIER,
        amount: -10_000,
        missing_from: "books",
        ...extra,
      });

      const onItsWay = item({ missing_from: "bank" });

      const first = async (books: Desk, items = [item()], offset = -4) =>
        await onPaper(db, books, {
          offset,
          opening: 10_000,
          closing: 10_000,
          items,
        });

      const fromNothing = (run: (books: Desk) => Promise<void>) =>
        inTx(db, async () => {
          const books = await plainDesk(db);
          await yearEndsWith(db, books.org, THIRD);
          await run(books);
        });

      const refusalsOf = async ({ org }: Desk, id: string) =>
        readRow((await shown(db, org, id)).figures).refusals;

      const entered = async (
        { org, ledger, general }: Desk,
        cents = 10_000,
        date = day(-4, 1),
      ) => await earned(db, org, { to: ledger, fund: general, date, cents });

      const spent = async (
        { org, ledger, other, general }: Desk,
        cents: number,
      ) =>
        await sent(db, org, {
          from: ledger,
          to: other,
          fund: general,
          date: day(-4, 9),
          cents,
        });

      it("don't let it finish while money that was at the bank is missing in the books", () =>
        fromNothing(async (books) => {
          const { org } = books;
          await imported(db, books, [
            bankRow(day(-5, 20), 10_000, "The bank already held it"),
          ]);
          const id = await first(books);
          await expect(settle(db, org, id, "finish")).resolves.toMatchObject({
            outcome: "refused",
            reason: "opening_item_not_entered",
            refusals: ["opening_item_not_entered"],
          });
          await expect(bankOf(books, FOURTH)).resolves.toMatchObject({
            status: "not_reconciled",
            difference: 10_000,
            open_items: 10_000,
          });
          expect((await shown(db, org, id)).opening_list).toMatchObject([
            { reference: EARLIER, missing_from: "books" },
          ]);
          const entry = await entered(books);
          await expect(refusalsOf(books, id)).resolves.toStrictEqual([
            "opening_item_not_entered",
          ]);
          await matchedWithItem(db, org, id, { reference: EARLIER, entry });
          await finish(db, org, id);
          await expect(closeWith(books, FOURTH)).resolves.toMatchObject(
            APPLIED,
          );
          await reconciled(db, books, { closing: 10_000 });
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
        }));

      it("say which of the two they are, and a line the bank already showed is never on its way", () =>
        fromNothing(async (books) => {
          const { org, bank } = books;

          const save = async (...items: JsonObject[]) =>
            await send(
              db,
              org,
              "save_bank_reconciliation",
              saving(org, bank, {
                end_date: lastDay(-4),
                closing_balance: 10_000,
                opening_balance: 10_000,
                opening_list: items,
              }),
            );

          await expect(
            save(item({ missing_from: null })),
          ).resolves.toStrictEqual(refusedBy("open_item_kind_missing"));
          await db.query("SAVEPOINT unknown");
          await expect(save(item({ missing_from: "both" }))).rejects.toThrow(
            "bank_reconciliation_invalid",
          );
          await db.query("ROLLBACK TO SAVEPOINT unknown");
          await imported(db, books, [
            bankRow(day(-5, 20), 10_000, "The bank already held it"),
          ]);
          await expect(save(onItsWay)).resolves.toStrictEqual(
            refusedBy("open_item_is_at_bank"),
          );
          await expect(
            save(item({ ...onItsWay, amount: -9999 })),
          ).resolves.toMatchObject(APPLIED);
        }));

      it.each([
        { missing_from: "bank", proposed: 1 },
        { missing_from: "books", proposed: 0 },
      ])(
        "are proposed for a line of the bank only when they were on their way: $missing_from",
        ({ missing_from, proposed }) =>
          fromNothing(async (books) => {
            const { org } = books;
            await imported(db, books, [
              bankRow(day(-4, 2), -10_000, "Check paid"),
            ]);

            const id = await first(books, [
              item({ date: day(-5, 27), missing_from }),
            ]);

            const { proposals } = await shown(db, org, id);
            expect(rowsIn(readRow(proposals).shown)).toHaveLength(proposed);
          }),
      );

      it("know the line of the bank also when it is imported later", () =>
        fromNothing(async (books) => {
          const { org } = books;
          const id = await first(books, [onItsWay]);
          await expect(refusalsOf(books, id)).resolves.toStrictEqual([]);
          await imported(db, books, [
            bankRow(day(-5, 20), 10_000, "The bank already held it"),
          ]);
          await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
            refusedBy("opening_item_not_entered"),
          );
        }));

      it("may name a check of the same amount beside the line of the bank, which stands for one item", () =>
        fromNothing(async (books) => {
          const two = async (...items: JsonObject[]) =>
            await onPaper(db, books, {
              offset: -4,
              opening: 20_000,
              closing: 20_000,
              items,
            });

          const shownBefore = bankRow(
            day(-5, 20),
            10_000,
            "The bank already held it",
          );

          const check = { ...onItsWay, reference: "Check 9" };

          const missing = async () => (await bankOf(books, FOURTH))?.open_items;

          await db.query("SAVEPOINT empty");
          await imported(db, books, [shownBefore]);
          await two(item(), check);
          await expect(missing()).resolves.toBe(10_000);
          await db.query("ROLLBACK TO SAVEPOINT empty");
          await two(onItsWay, check);
          await expect(missing()).resolves.toBe(0);
          await imported(db, books, [shownBefore]);
          await expect(missing()).resolves.toBe(10_000);
        }));

      it("carry a check forward that is on its way, and count it under the standard at the year end", () =>
        fromNothing(async (books) => {
          const { org, ledger } = books;
          await finish(db, org, await first(books, [onItsWay]));
          await expect(closeWith(books, FOURTH)).resolves.toMatchObject(
            APPLIED,
          );
          await reconciled(db, books, { closing: 10_000 });
          await expect(
            bankFinding(db, org, THIRD, YEAR_CODE),
          ).resolves.toStrictEqual({
            state: "open",
            found: 1,
            amount: 10_000,
            items: [
              {
                id: ledger.id,
                why: "items_open",
                reconciled_through: lastDay(-3),
                difference: 10_000,
              },
            ],
          });

          const open = unfinished(YEAR_CODE);
          await expect(closeWith(books, THIRD, ledger)).resolves.toStrictEqual(
            open,
          );
          await allowAtYearEnd(db, org, 9999);
          await expect(hardClose(books, THIRD, ledger)).resolves.toStrictEqual(
            open,
          );
          await allowAtYearEnd(db, org, 10_000);
          await expect(hardClose(books, THIRD)).resolves.toStrictEqual(open);
          await expect(hardClose(books, THIRD, ledger)).resolves.toMatchObject(
            APPLIED,
          );
          expect(
            (await recordsOf(db, org)).at(-1)?.content.exceptions,
          ).toMatchObject([
            {
              status: "items_open",
              difference: 10_000,
              open_items: 10_000,
              reconciliation_id: null,
            },
          ]);
        }));

      it("are explained when the bank shows them, also in a later month, once that statement is finished", () =>
        fromNothing(async (books) => {
          const { org } = books;
          const id = await first(books, [onItsWay]);
          await finish(db, org, id);
          await closeWith(books, FOURTH);
          await reconciled(db, books, { closing: 10_000 });
          await imported(db, books, [
            bankRow(day(-2, 3), -10_000, "The check"),
          ]);
          const later = await onPaper(db, books, { offset: -2, closing: 0 });
          await match(db, org, later, [
            together(
              [await bankId(db, org, later, "The check")],
              [{ item: await itemId(db, org, id, EARLIER) }],
            ),
          ]);
          await expect(
            bankFinding(db, org, THIRD, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 10_000 });
          await finish(db, org, later);
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
        }));

      it.each([
        ["only a line of the bank", -10_000, []],
        ["an entry that is too small", -9999, [1]],
        ["entries that cancel each other", -10_000, [500, -500]],
        ["an entry the same way", -20_000, [-10_000]],
      ])("aren't entered by %s", (_, cents, entries) =>
        fromNothing(async (books) => {
          const { org } = books;
          await imported(db, books, [
            bankRow(day(-4, 9), cents, "Out the same month"),
          ]);

          const id = await onPaper(db, books, {
            offset: -4,
            opening: 10_000,
            closing: 10_000 + cents,
            items: [item()],
          });

          const lines: { entry: string; ordinal: number }[] = [];

          for (const amount of entries) {
            lines.push(
              amount > 0
                ? { entry: await entered(books, amount), ordinal: 1 }
                : { entry: await spent(books, -amount), ordinal: 2 },
            );
          }

          await expect(
            match(db, org, id, [
              together(
                [await bankId(db, org, id, "Out the same month")],
                [{ item: await itemId(db, org, id, EARLIER) }, ...lines],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(refusalsOf(books, id)).resolves.toStrictEqual([
            "opening_item_not_entered",
          ]);
        }),
      );

      const matchedWithAnEntry = async (books: Desk, items = [item()]) => {
        const { org } = books;
        const id = await first(books, items);
        const entry = await entered(books);
        await matchedWithItem(db, org, id, { reference: EARLIER, entry });
        await expect(refusalsOf(books, id)).resolves.toStrictEqual([]);

        return { id, entry };
      };

      const takenBack = async (
        { org }: Desk,
        entry: string,
        date = day(-4, 7),
      ) => await posted(db, org, reversing(entry, { entry_date: date }));

      const adjusted = async (
        { org, general }: Desk,
        entry: string,
        accounts: Pick<Moving, "from" | "to">,
      ) =>
        await posted(
          db,
          org,
          between(
            { ...accounts, fund: general, date: day(-4, 7), cents: 1 },
            { correction: "adjustment", corrects_entry_id: entry },
          ),
        );

      it.each([
        { what: "reversed", change: takenBack, open: 10_000 },
        {
          what: "corrected to one cent less",
          change: async (books: Desk, entry: string) =>
            await adjusted(books, entry, {
              from: books.ledger,
              to: books.other,
            }),
          open: 1,
        },
        {
          what: "corrected to one cent more",
          change: async (books: Desk, entry: string) =>
            await adjusted(books, entry, {
              from: books.other,
              to: books.ledger,
            }),
          open: 1,
        },
      ])(
        "are explained by their entry in the month, and what corrects it counts at the year end: $what",
        ({ change: changed, open }) =>
          fromNothing(async (books) => {
            const { org, ledger } = books;
            const { id, entry } = await matchedWithAnEntry(books);
            await changed(books, entry);
            await expect(refusalsOf(books, id)).resolves.toStrictEqual([]);
            await finish(db, org, id);
            await expect(closeWith(books, FOURTH)).resolves.toMatchObject(
              APPLIED,
            );
            await reconciled(db, books, { closing: 10_000 });
            await expect(bankOf(books, THIRD)).resolves.toMatchObject({
              status: "items_open",
              difference: open,
              open_items: open,
              taken_back: open,
            });
            await allowAtYearEnd(db, org, open - 1);
            await expect(
              closeWith(books, THIRD, ledger),
            ).resolves.toStrictEqual(unfinished(YEAR_CODE));
            await allowAtYearEnd(db, org, open);
            await expect(
              hardClose(books, THIRD, ledger),
            ).resolves.toMatchObject(APPLIED);
          }),
      );

      it.each([
        { when: "in the same month", date: day(-4, 12) },
        { when: "in the next month", date: day(-3, 2) },
      ])(
        "count again when the entry that replaced a reversed one is reversed too, $when",
        ({ date }) =>
          fromNothing(async (books) => {
            const { org, ledger } = books;
            const { id, entry } = await matchedWithAnEntry(books);
            const reversal = await takenBack(books, entry);
            const again = await entered(books, 10_000, day(-4, 8));
            await match(db, org, id, [
              together([], [{ entry: reversal }, { entry: again }]),
            ]);
            await db.query("SAVEPOINT replaced");
            await finish(db, org, id);
            await closeWith(books, FOURTH);
            await reconciled(db, books, { closing: 10_000 });
            await expect(
              bankFinding(db, org, THIRD, YEAR_CODE),
            ).resolves.toStrictEqual(CLEAR);
            await db.query("ROLLBACK TO SAVEPOINT replaced");
            await takenBack(books, again, date);
            await finish(db, org, id);
            await expect(closeWith(books, FOURTH)).resolves.toMatchObject(
              APPLIED,
            );
            await reconciled(db, books, { closing: 10_000 });
            await expect(
              bankFinding(db, org, THIRD, YEAR_CODE),
            ).resolves.toMatchObject({ found: 1, amount: 10_000 });
            await expect(
              closeWith(books, THIRD, ledger),
            ).resolves.toStrictEqual(unfinished(YEAR_CODE));
          }),
      );

      it.each(["in its journal", "in a journal of its own"])(
        "are explained by their entry beside a payment of another fund that is on its way %s",
        (where) =>
          fromNothing(async (books) => {
            const { org, ledger, other, general, relief } = books;

            const date = day(-4, 3);

            const deposit = {
              from: other,
              to: ledger,
              fund: general,
              date,
              cents: 10_000,
            };

            const payment = {
              from: ledger,
              to: other,
              fund: relief,
              date,
              cents: 1000,
            };

            const isOne = where === "in its journal";

            const lines = [
              ...bothLines(deposit),
              ...(isOne ? bothLines(payment) : []),
            ];

            const entry = await posted(db, org, between(deposit, { lines }));

            if (!isOne) {
              await sent(db, org, payment);
            }

            const id = await first(books);
            await matchedWithItem(db, org, id, { reference: EARLIER, entry });
            await expect(refusalsOf(books, id)).resolves.toStrictEqual([]);
            await finish(db, org, id);
            await expect(closeWith(books, FOURTH)).resolves.toMatchObject(
              APPLIED,
            );
          }),
      );

      it("are explained when an entry takes back a check that nobody ever cashed", () =>
        fromNothing(async (books) => {
          const { org } = books;
          const { id } = await matchedWithAnEntry(books, [onItsWay]);
          await finish(db, org, id);
          await expect(closeWith(books, FOURTH)).resolves.toMatchObject(
            APPLIED,
          );
          await reconciled(db, books, { closing: 10_000 });
          await expect(
            bankFinding(db, org, THIRD, YEAR_CODE),
          ).resolves.toStrictEqual(CLEAR);
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
        }));

      it("count again when the entry that took a check back is reversed", () =>
        fromNothing(async (books) => {
          const { org, ledger } = books;
          const { id, entry } = await matchedWithAnEntry(books, [onItsWay]);
          await finish(db, org, id);
          await closeWith(books, FOURTH);
          await takenBack(books, entry, day(-3, 2));
          await reconciled(db, books, { closing: 10_000 });
          await expect(
            bankFinding(db, org, THIRD, YEAR_CODE),
          ).resolves.toMatchObject({ found: 1, amount: 10_000 });
          await expect(closeWith(books, THIRD, ledger)).resolves.toStrictEqual(
            unfinished(YEAR_CODE),
          );
        }));

      it("take the exact amount of one entry, and each entry once", () =>
        fromNothing(async (books) => {
          const { org } = books;
          const large = await entered(books, 10_001);
          const exact = await entered(books, 10_000, day(-4, 4));
          const id = await first(books);
          const which = await itemId(db, org, id, EARLIER);

          const tried = async (entry: string) =>
            await match(db, org, id, [
              together([], [{ item: which }, { entry }]),
            ]);

          await expect(tried(large)).resolves.toMatchObject(
            refusedBy("match_unequal"),
          );
          await expect(tried(exact)).resolves.toMatchObject(APPLIED);
          await expect(tried(exact)).resolves.toMatchObject(
            refusedBy("match_member_taken"),
          );
        }));

      it("may be of both kinds in one match, with an entry for one and a line of the bank for the other", () =>
        fromNothing(async (books) => {
          const { org } = books;
          const entry = await entered(books);
          await imported(db, books, [bankRow(day(-4, 6), -300, "Check 7")]);

          const id = await onPaper(db, books, {
            offset: -4,
            opening: 10_300,
            closing: 10_000,
            items: [
              item(),
              { ...onItsWay, reference: "Check 7", amount: -300 },
            ],
          });

          await expect(
            match(db, org, id, [
              together(
                [await bankId(db, org, id, "Check 7")],
                [
                  { item: await itemId(db, org, id, EARLIER) },
                  { item: await itemId(db, org, id, "Check 7") },
                  { entry },
                ],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(refusalsOf(books, id)).resolves.toStrictEqual([]);
          await finish(db, org, id);
        }));

      it("don't explain each other", () =>
        fromNothing(async (books) => {
          const { org } = books;

          const id = await first(books, [
            onItsWay,
            { ...onItsWay, reference: "Check 7", amount: -300 },
            { ...onItsWay, reference: "Deposit 7", amount: 300 },
          ]);

          await expect(
            match(db, org, id, [
              together(
                [],
                [
                  { item: await itemId(db, org, id, "Check 7") },
                  { item: await itemId(db, org, id, "Deposit 7") },
                ],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await finish(db, org, id);
          await closeWith(books, FOURTH);
          await reconciled(db, books, { closing: 10_000 });
          await expect(
            bankFinding(db, org, THIRD, YEAR_CODE),
          ).resolves.toMatchObject({ amount: 10_600 });
        }));

      it("stay as they were in books that began with an opening", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org } = books;
          await yearEndsWith(db, org, THIRD);
          await reconciled(db, books, {
            opening: OPENED_WITH + 10_000,
            closing: OPENED_WITH + 10_000,
            items: [
              item({ amount: -6000, missing_from: "books" }),
              item({ amount: -4000, missing_from: null }),
            ],
          });
          await role(db, null);
          await expect(
            db.query(
              "SELECT missing_from FROM private.bank_reconciliation_open_items WHERE tenant_id = $1",
              [org.tenant],
            ),
          ).resolves.toMatchObject({
            rows: [{ missing_from: null }, { missing_from: null }],
          });
          await expect(closeWith(books, THIRD)).resolves.toMatchObject(APPLIED);
        }));
    });
  },
);
