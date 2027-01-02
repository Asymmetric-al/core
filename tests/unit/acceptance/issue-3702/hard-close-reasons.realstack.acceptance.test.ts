import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { entryOf, line, plant, posted } from "./accounting-entries-harness";
import { act, month, softClose } from "./accounting-periods-harness";
import {
  accountFor,
  adding,
  change,
  designate,
  designating,
} from "./chart-of-accounts-harness";
import {
  closed,
  CONFIRMED,
  fillSlots,
  findingOf,
  findingsOf,
  NO_CARDS,
  notClear,
  readClose,
  recordsOf,
  settleClose,
  tryToClose,
  unfinished,
  viewOf,
} from "./hard-close-harness";
import { rowsIn } from "./openings-harness";
import { confirmCheck, checkAll, holdBooks } from "./restore-check-harness";
import {
  bought,
  decideTerms,
  entryWith,
  received,
  receiving,
  releasedFrom,
  restrictionBooks,
  review,
  settleAll,
  spent,
  takenBack,
} from "./restrictions-harness";
import type { Restricted } from "./restrictions-harness";

const THIRD = month(-3);

const SECOND = month(-2);

const NOW = month(0);

const APPLIED = { outcome: "applied" };

const open = (found: number, amount: number | null, items: unknown[]) => ({
  state: "open",
  found,
  amount,
  items,
});

const CLEAR = { state: "clear" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: each reason that keeps a month from closing for good",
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

    const withBooks = (
      run: (books: Restricted) => Promise<void>,
      monthsAgo = 3,
      choices = {},
    ) =>
      inTx(db, async () => {
        await run(
          await restrictionBooks(
            db,
            { earlier_expense: "can_release", ...choices },
            monthsAgo,
          ),
        );
      });

    const refusedFor = async (books: Restricted, ...codes: string[]) => {
      await expect(tryToClose(db, books.org, THIRD)).resolves.toStrictEqual(
        unfinished(...codes),
      );
    };

    it("1: waits until the month is over and soft closed, and closes a closed month only again when it is out of date", () =>
      withBooks(async ({ org }) => {
        const why = async (start: string) =>
          rowsIn((await findingOf(db, org, start, "period")).items).map(
            (item) => item.why,
          );

        await expect(why(NOW)).resolves.toStrictEqual(["period_not_over"]);
        await expect(why(THIRD)).resolves.toStrictEqual(["period_is_open"]);
        await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(
          unfinished("period"),
        );
        await softClose(db, org, THIRD);
        await closed(db, org, THIRD);
        await expect(why(THIRD)).resolves.toStrictEqual([
          "period_is_hard_closed",
        ]);
        await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(
          unfinished("period"),
        );
      }));

    it("2: closes February before March, and again after February was reopened", () =>
      withBooks(async ({ org }) => {
        await softClose(db, org, THIRD, SECOND);
        await expect(
          findingOf(db, org, SECOND, "earlier_periods"),
        ).resolves.toMatchObject(
          open(1, null, [{ id: THIRD, state: "soft_closed" }]),
        );
        await expect(tryToClose(db, org, SECOND)).resolves.toStrictEqual(
          unfinished("earlier_periods"),
        );
        await closed(db, org, THIRD);
        await closed(db, org, SECOND);
        await act(db, org, "reopen_to_soft_closed", THIRD);
        await expect(notClear(db, org, SECOND)).resolves.toStrictEqual([
          "earlier_periods",
        ]);
        await closed(db, org, THIRD);
        await closed(db, org, SECOND);
        await expect(notClear(db, org, SECOND)).resolves.toStrictEqual([
          "period",
        ]);
      }));

    it("3: waits for the check after a restore", () =>
      withBooks(async (books) => {
        const { org } = books;
        await softClose(db, org, THIRD);
        await holdBooks(db, org);
        await refusedFor(books, "books_check");
        await checkAll(db, org);
        await expect(confirmCheck(db, org)).resolves.toMatchObject(APPLIED);
        await closed(db, org, THIRD);
      }));

    it("8: waits for the release of money that was spent for its purpose, or for a reason why not", () =>
      withBooks(async (books) => {
        const { org, relief, food } = books;
        const cost = await spent(db, books, relief, 12_000, THIRD);
        await softClose(db, org, THIRD);
        await expect(
          findingOf(db, org, THIRD, "due_releases"),
        ).resolves.toMatchObject(
          open(1, 12_000, [
            { kind: "entry", id: cost, ordinal: 1, amount: 12_000 },
          ]),
        );
        await refusedFor(books, "due_releases");
        await db.query("SAVEPOINT due");
        await expect(
          review(db, org, {
            p_finding: "other_source",
            p_evidence_entry_id: cost,
            p_evidence_ordinal: 1,
          }),
        ).resolves.toMatchObject(APPLIED);
        await closed(db, org, THIRD);
        await db.query("ROLLBACK TO SAVEPOINT due");
        await releasedFrom(db, org, food, [{ entry: cost, cents: 12_000 }], {
          entry_date: THIRD,
          entry_kind: "adjusting",
        });
        await closed(db, org, THIRD);
      }));

    it("8: does not take a release that is dated in a later month", () =>
      withBooks(async (books) => {
        const { org, relief, food } = books;
        const cost = await spent(db, books, relief, 12_000, THIRD);
        await softClose(db, org, THIRD);
        await releasedFrom(db, org, food, [{ entry: cost, cents: 12_000 }], {
          entry_date: SECOND,
        });
        await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(
          unfinished("due_releases"),
        );
      }));

    it("8: waits for the release of money whose date has passed", () =>
      withBooks(async (books) => {
        const { org, relief } = books;
        const until = dayIn(-3, 15);

        const winter = await decideTerms(
          db,
          org,
          relief,
          "Winter",
          "date",
          until,
        );

        await received(db, books, winter, 5000, THIRD);
        await softClose(db, org, THIRD);
        await expect(
          findingOf(db, org, THIRD, "due_releases"),
        ).resolves.toMatchObject(
          open(1, 5000, [{ kind: "restriction", id: winter.key }]),
        );
        await releasedFrom(
          db,
          org,
          winter,
          [{ passedOn: until, cents: 5000 }],
          {
            entry_date: dayIn(-3, 20),
            entry_kind: "adjusting",
          },
        );
        await closed(db, org, THIRD);
      }));

    it("8: waits for the rule when an expense is older than the money, and for the terms when nobody decided how they end", () =>
      withBooks(
        async (books) => {
          const { org, relief } = books;
          const other = await decideTerms(db, org, relief, "Tents", null);
          await spent(db, books, relief, 70_000, THIRD);
          await expect(
            findingOf(db, org, THIRD, "due_releases"),
          ).resolves.toMatchObject({ state: "open", amount: 60_050 });
          const tents = await received(db, books, other, 1000, dayIn(-3, 20));
          const later = await decideTerms(db, org, relief, "Wells", "purpose");
          await posted(
            db,
            org,
            entryWith(books, {
              entry_date: dayIn(-3, 20),
              reason: "Second gift, for wells.",
              lines: receiving(books, later, 1000),
              separate: [tents],
            }),
          );

          const items = rowsIn(
            (await findingOf(db, org, THIRD, "due_releases")).items,
          );

          expect(items).toHaveLength(1);
          expect(items[0]?.waits_for).toBeNull();
        },
        3,
        { earlier_expense: "not_decided" },
      ));

    it("8: lets the person who closes say that a purchase was not yet in service", () =>
      withBooks(async (books) => {
        const { org, relief } = books;
        await bought(db, books, relief, 20_000, THIRD);
        const view = await viewOf(db, org, THIRD);
        expect(view.assets).toMatchObject({ found: 1, amount: 20_000 });

        const text: unknown = expect.stringMatching(
          /One purchase in a Fund that still holds restricted money, \$200\.00, was not yet in service\.$/u,
        );

        expect(rowsIn(view.statements)).toContainEqual(
          expect.objectContaining({
            code: "assets_in_service",
            text,
          }),
        );
        await softClose(db, org, THIRD);
        await closed(db, org, THIRD);
      }));

    it("9: waits while a restriction holds less than nothing", () =>
      withBooks(async (books) => {
        const { org, relief } = books;
        const wells = await decideTerms(db, org, relief, "Wells", "purpose");
        await received(db, books, wells, 1000, THIRD);
        await takenBack(db, books, wells, 3000, dayIn(-3, 10));
        await softClose(db, org, THIRD);
        await expect(
          findingOf(db, org, THIRD, "restrictions_short"),
        ).resolves.toMatchObject(open(1, 2000, [{ id: wells.key }]));
        await refusedFor(books, "restrictions_short");
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: dayIn(-3, 25),
            entry_kind: "adjusting",
            reason: "The general Fund bears the refund.",
            lines: [
              line(books.bank, relief, "debit", 2000),
              line(books.income, relief, "credit", 2000, {
                donor_restriction: "with_donor_restrictions",
                restriction_key: wells.key,
              }),
            ],
          }),
        );
        await closed(db, org, THIRD);
      }));

    it("10: waits while more is released against an expense than it cost", () =>
      withBooks(async (books) => {
        const { org, relief, food } = books;
        const cost = await spent(db, books, relief, 12_000, THIRD);

        const freed = await releasedFrom(
          db,
          org,
          food,
          [{ entry: cost, cents: 12_000 }],
          { entry_date: THIRD },
        );

        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: dayIn(-3, 9),
            reason: "The invoice was lower.",
            correction: "adjustment",
            corrects_entry_id: cost,
            lines: [
              line(books.bank, relief, "debit", 5000),
              line(books.expense, relief, "credit", 5000),
            ],
          }),
        );
        await softClose(db, org, THIRD);
        await expect(
          findingOf(db, org, THIRD, "released_too_much"),
        ).resolves.toMatchObject(open(1, 5000, [{ kind: "entry", id: cost }]));
        await refusedFor(books, "released_too_much");
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: dayIn(-3, 11),
            entry_kind: "adjusting",
            reason: "Too much was released.",
            correction: "reversal",
            corrects_entry_id: freed,
            lines: undefined,
          }),
        );
        await releasedFrom(db, org, food, [{ entry: cost, cents: 7000 }], {
          entry_date: dayIn(-3, 12),
          entry_kind: "adjusting",
        });
        await settleAll(db);
        await closed(db, org, THIRD);
      }));

    it("11: names an expense that does not say what it was for", () =>
      withBooks(async (books) => {
        const { org, general } = books;
        await role(db, null);
        await db.query(
          "ALTER TABLE private.accounting_entry_lines DROP CONSTRAINT accounting_entry_lines_expense_check",
        );

        const planted = await plant(db, org, {
          date: THIRD,
          preparation: 2,
          lines: [
            {
              account: books.expense,
              fund: general,
              debit: 700,
              restriction: "without_donor_restrictions",
              purpose: null,
            },
            { account: books.bank, fund: general, credit: 700 },
          ],
        });

        await softClose(db, org, THIRD);
        await expect(
          findingOf(db, org, THIRD, "expenses"),
        ).resolves.toMatchObject(open(1, 700, [{ id: planted.id }]));
        await refusedFor(books, "expenses");
      }));

    it("12: waits until the shared costs are divided", () =>
      withBooks(async (books) => {
        const { org, general } = books;
        const pool = { expense_function: "shared_cost_pool" };
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: THIRD,
            lines: [
              line(books.expense, general, "debit", 9000, pool),
              line(books.bank, general, "credit", 9000),
            ],
          }),
        );
        await softClose(db, org, THIRD);
        await expect(
          findingOf(db, org, THIRD, "shared_costs"),
        ).resolves.toMatchObject(open(1, 9000, [{ id: books.expense.id }]));
        await refusedFor(books, "shared_costs");
        await posted(
          db,
          org,
          entryWith(books, {
            entry_date: dayIn(-3, 28),
            entry_kind: "adjusting",
            reason: "Divided by floor space.",
            lines: [
              line(books.expense, general, "debit", 9000),
              line(books.expense, general, "credit", 9000, pool),
            ],
          }),
        );
        await closed(db, org, THIRD);
      }));

    it("13: closes nothing while bills or organization cards hold a line", () =>
      withBooks(async (books) => {
        const { org, general } = books;
        const card = await accountFor(db, org, "organization_card");
        await plant(db, org, {
          origin: "source_fact",
          kind: "release",
          preparation: 2,
          date: THIRD,
          lines: [
            {
              account: books.expense,
              fund: general,
              debit: 800,
              restriction: "without_donor_restrictions",
            },
            { account: card, fund: general, credit: 800 },
          ],
        });
        await softClose(db, org, THIRD);
        await expect(
          findingOf(db, org, THIRD, "subledgers"),
        ).resolves.toMatchObject(
          open(1, 800, [{ id: card.id, role: "organization_card", lines: 1 }]),
        );
        await refusedFor(books, "subledgers");
      }));

    it("18: tests every board designation against the net assets of the day and never refuses", () =>
      withBooks(async (books) => {
        const { org } = books;

        const answer = await designate(
          db,
          org,
          designating(org, {
            p_amount_cents: 1_200_000,
            p_decided_on: dayIn(-3, 5),
          }),
        );

        expect(answer).toMatchObject(APPLIED);
        await softClose(db, org, THIRD);
        await expect(
          findingOf(db, org, THIRD, "designations"),
        ).resolves.toMatchObject({
          state: "clear",
          found: 1,
          amount: 200_000,
          items: [
            {
              kind: "designation",
              amount: 1_200_000,
              net_assets: 1_000_000,
              short: 200_000,
            },
          ],
        });
        await closed(db, org, THIRD);
      }));

    it("20 and 21: are clear while Core keeps no outside record and nobody can place an error", () =>
      withBooks(async ({ org }) => {
        await expect(
          findingOf(db, org, THIRD, "outside_record"),
        ).resolves.toMatchObject(CLEAR);
        await expect(
          findingOf(db, org, THIRD, "errors"),
        ).resolves.toMatchObject(CLEAR);
      }));

    it("asks about the bank by the rule of the year only in its last month", () =>
      withBooks(async ({ org }) => {
        const codes = async (start: string) =>
          (await findingsOf(db, org, start))
            .map(({ code }) => readText(code))
            .filter((code) => code.startsWith("bank_"));

        await expect(codes(THIRD)).resolves.toStrictEqual(["bank_accounts"]);
      }));

    it("offers a liability account as a card and stores what the person said", () =>
      withBooks(async (books) => {
        const { org, general } = books;
        await change(db, org, adding(org));
        const owed = await accountFor(db, org, "other_liability");
        await posted(
          db,
          org,
          entryOf(books, {
            entry_date: THIRD,
            lines: [
              line(books.expense, general, "debit", 80_000),
              line(owed, general, "credit", 80_000),
            ],
          }),
        );
        await softClose(db, org, THIRD);

        const { name, number } = readRow(
          rowsIn((await viewOf(db, org, THIRD)).accounts).find(
            ({ account_id: id }) => id === owed.id,
          ),
        );

        const said = (cards: string[], text: string) => ({
          p_attestation: {
            confirmed: CONFIRMED,
            cards,
            cards_text: text,
          },
        });

        const sentence = (money: string) =>
          `What we owe on organization cards is ${money} in these books (${readText(number)} ${readText(name)}). It agrees with the card statement, with later charges added.`;

        for (const [cards, text, reason] of [
          [[owed.id], sentence("$799.99"), "attestation_differs"],
          [[owed.id], NO_CARDS, "attestation_differs"],
          [[], sentence("$800.00"), "attestation_differs"],
          [[books.expense.id], NO_CARDS, "card_account_unknown"],
          [[randomUUID()], NO_CARDS, "card_account_unknown"],
        ] as const) {
          await expect(
            tryToClose(db, org, THIRD, said([...cards], text)),
          ).resolves.toStrictEqual({ outcome: "refused", reason });
        }

        await expect(
          tryToClose(db, org, THIRD, said([owed.id], sentence("$800.00"))),
        ).resolves.toMatchObject(APPLIED);
        await settleClose(db);
        const [record] = await recordsOf(db, org);
        expect(record?.content.cards).toStrictEqual({
          accounts: [owed.id],
          text: sentence("$800.00"),
        });
        await softClose(db, org, SECOND);
        await expect(readClose(db, org, SECOND)).resolves.toMatchObject({
          cards_last_month: [owed.id],
        });
      }));
  },
);
