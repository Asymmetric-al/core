import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { line, posted, reversing } from "./accounting-entries-harness";
import {
  FIRST,
  bankId,
  begun,
  day,
  desk,
  held,
  imported,
  lastDay,
  listed,
  listing,
  match,
  moved,
  moving,
  send,
  settle,
  sharesOf,
  shown,
  together,
  workOf,
} from "./bank-reconciliation-harness";
import type { Desk, Statement } from "./bank-reconciliation-harness";
import { rowsIn } from "./openings-harness";
import {
  APPLIED,
  atDeskOn,
  dayAfter,
  finishedOn,
  saveOn,
} from "./bank-reconciliation-rules-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: reading a reconciliation", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const atDesk = (run: (books: Desk) => Promise<void>) => atDeskOn(db, run);

  const save = (
    books: Desk,
    statement: Statement,
    work: { id: string; revision: number } | null = null,
  ) => saveOn(db, books, statement, work);

  const finished = (books: Desk, offset = -4) => finishedOn(db, books, offset);

  describe("reading", () => {
    it("filters both lists by amount, date and what is open, a page at a time", async () => {
      await atDesk(async (books) => {
        const { org, bank, general } = books;

        for (const date of [3, 4, 5]) {
          await moved(db, books, general, day(-4, date), date * -100);
        }

        await imported(
          db,
          books,
          [3, 4, 5].map((date) =>
            bankRow(day(-4, date), date * -100, `Payment of the ${date}`),
          ),
        );

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: -1200,
        });

        const page = async (list: "bank" | "books", extra: JsonObject) =>
          await send(
            db,
            org,
            "read_bank_reconciliation_list",
            listing(org, id, list, { ...extra }),
          );

        for (const list of ["bank", "books"] as const) {
          const amounts = async (extra: JsonObject) =>
            rowsIn((await page(list, extra)).items).map(({ amount }) => amount);

          await expect(amounts({})).resolves.toEqual([-300, -400, -500]);
          await expect(amounts({ p_amount: 400 })).resolves.toEqual([-400]);
          await expect(
            amounts({ p_from: day(-4, 4), p_to: day(-4, 4) }),
          ).resolves.toEqual([-400]);
          await expect(
            page(list, { p_offset: 1, p_limit: 1 }),
          ).resolves.toMatchObject({ total: 3, items: [{ amount: -400 }] });
        }

        const [row] = await listed(db, org, id, "bank");
        const [first] = await listed(db, org, id, "books");
        await match(db, org, id, [
          together(
            [readText(row?.observation_id)],
            [{ entry: readText(first?.entry_id), ordinal: 1 }],
          ),
        ]);

        for (const list of ["bank", "books"] as const) {
          await expect(
            page(list, { p_only_open: true }),
          ).resolves.toMatchObject({ total: 2 });
        }
      });
    });

    it("counts the lines of an entry on this account that are still open", async () => {
      await atDesk(async (books) => {
        const { org, bank, general, relief, ledger, other } = books;
        await moved(db, books, general, day(-4, 3), 500);

        const split = await posted(db, org, {
          ...moving(books, general, day(-4, 10), 1),
          lines: [
            line(ledger, general, "debit", 60),
            line(ledger, relief, "debit", 37),
            line(ledger, relief, "debit", 5),
            line(other, general, "credit", 60),
            line(other, relief, "credit", 42),
          ],
        });

        await imported(db, books, [
          bankRow(day(-4, 4), 500, "Alone"),
          bankRow(day(-4, 11), 97, "Two of them"),
        ]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 597,
        });

        const counted = async (extra: JsonObject = {}) =>
          (await listed(db, org, id, "books", extra)).map(
            ({ amount, open_in_entry: open }) => [amount, open],
          );

        await expect(counted()).resolves.toEqual([
          [500, 1],
          [60, 3],
          [37, 3],
          [5, 3],
        ]);
        await expect(
          counted({ p_amount: 37, p_only_open: true }),
        ).resolves.toEqual([[37, 3]]);
        await expect(
          match(db, org, id, [
            together(
              [await bankId(db, org, id, "Two of them")],
              [
                { entry: split, ordinal: 1 },
                { entry: split, ordinal: 2 },
              ],
            ),
          ]),
        ).resolves.toMatchObject(APPLIED);
        await expect(counted()).resolves.toEqual([
          [500, 1],
          [60, 1],
          [37, 1],
          [5, 1],
        ]);

        const [alone] = await listed(db, org, id, "books");
        await match(db, org, id, [
          together(
            [await bankId(db, org, id, "Alone")],
            [{ entry: readText(alone?.entry_id) }],
          ),
        ]);
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          APPLIED,
        );

        const next = await begun(db, org, bank, {
          end_date: lastDay(-3),
          closing_balance: 0,
        });

        await expect(listed(db, org, next, "books")).resolves.toMatchObject([
          { amount: 5, open_in_entry: 1 },
        ]);
      });
    });

    it("finds the open lines of an entry by what they add up to, as well as by their own amount", async () => {
      await atDesk(async (books) => {
        const { org, bank, general, relief, ledger, other } = books;
        await moved(db, books, general, day(-4, 3), 9700);
        await moved(db, books, general, day(-4, 3), 11_700);

        const split = await posted(db, org, {
          ...moving(books, general, day(-4, 10), 1),
          lines: [
            line(ledger, general, "debit", 6000),
            line(ledger, relief, "debit", 3700),
            line(ledger, relief, "debit", 2000),
            line(other, general, "credit", 6000),
            line(other, relief, "credit", 5700),
          ],
        });

        await posted(db, org, {
          ...moving(books, general, day(-4, 12), 1),
          lines: [
            line(other, general, "debit", 800),
            line(other, relief, "debit", 300),
            line(ledger, general, "credit", 800),
            line(ledger, relief, "credit", 300),
          ],
        });

        await imported(db, books, [bankRow(day(-4, 11), 2000, "Twenty")]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        const found = async (amount: number, onlyOpen = true) =>
          (
            await listed(db, org, id, "books", {
              p_amount: amount,
              p_only_open: onlyOpen,
            })
          ).map((one) => one.amount);

        await expect(found(11_700)).resolves.toEqual([
          11_700, 6000, 3700, 2000,
        ]);
        await expect(found(-11_700)).resolves.toEqual([
          11_700, 6000, 3700, 2000,
        ]);
        await expect(found(1100)).resolves.toEqual([-800, -300]);
        await expect(found(-1100)).resolves.toEqual([-800, -300]);
        await expect(found(9700)).resolves.toEqual([9700]);
        await expect(found(3700)).resolves.toEqual([3700]);
        await expect(
          match(db, org, id, [
            together(
              [await bankId(db, org, id, "Twenty")],
              [{ entry: split, ordinal: 3 }],
            ),
          ]),
        ).resolves.toMatchObject(APPLIED);

        for (const onlyOpen of [true, false]) {
          await expect(found(9700, onlyOpen)).resolves.toEqual([
            9700, 6000, 3700,
          ]);
          await expect(found(11_700, onlyOpen)).resolves.toEqual([11_700]);
        }
      });
    });

    it("doesn't add the open items of the opening up", async () => {
      await inTx(db, async () => {
        const { org, bank } = await desk(db);
        const id = await begun(db, org, bank, FIRST);

        const found = async (amount: number) =>
          (await listed(db, org, id, "books", { p_amount: amount })).map(
            (one) => one.amount,
          );

        await expect(found(-30_000)).resolves.toEqual([-30_000]);
        await expect(found(-50_000)).resolves.toEqual([]);
      });
    });

    describe("a line of the same amount just after the statement", () => {
      const seenBeside = async (
        booked: [date: string, cents: number, extra?: JsonObject][],
        seen: string,
      ) => {
        let days: unknown[] = [];
        await atDesk(async (books) => {
          const { org, bank, general } = books;

          for (const [date, cents, extra] of booked) {
            await moved(db, books, general, date, cents, extra);
          }

          await imported(db, books, [bankRow(seen, -5000, "Payment")]);

          const id = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: -5000,
          });

          days = (await listed(db, org, id, "bank")).map(
            ({ line_after: after }) => after,
          );
        });

        return days;
      };

      const seen = dayAfter(lastDay(-4), -2);

      it.each<[string, [date: string, cents: number][], string, string | null]>(
        [
          ["the day after it", [[day(-3, 1), -5000]], lastDay(-4), day(-3, 1)],
          [
            "seven days from the row",
            [[dayAfter(seen, 7), -5000]],
            seen,
            dayAfter(seen, 7),
          ],
          ["eight days from it", [[dayAfter(seen, 8), -5000]], seen, null],
          ["on its last day", [[lastDay(-4), -5000]], lastDay(-4), null],
          ["the other way round", [[day(-3, 1), 5000]], lastDay(-4), null],
          ["of another amount", [[day(-3, 1), -5001]], lastDay(-4), null],
          [
            "twice, the first one",
            [
              [day(-3, 3), -5000],
              [day(-3, 2), -5000],
            ],
            lastDay(-4),
            day(-3, 2),
          ],
        ],
      )("is named with its day: %s", async (_name, booked, at, after) => {
        await expect(seenBeside(booked, at)).resolves.toEqual([after]);
      });

      it("isn't named once it is matched or reversed, nor on a row that is matched, and an entry and its reversal can be matched on the next statement", async () => {
        await atDesk(async (books) => {
          const { org, bank, general } = books;
          const seenOn = lastDay(-4);

          const wrong = await moved(db, books, general, day(-3, 2), -5000, {
            reason: "Dated too late",
          });

          await imported(db, books, [bankRow(day(-3, 2), -5000, "Another")]);

          const first = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: 0,
          });

          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            APPLIED,
          );

          const second = await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: -10_000,
          });

          await imported(db, books, [bankRow(seenOn, -5000, "Payment")]);
          await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
            APPLIED,
          );
          await expect(
            save(
              books,
              { end_date: lastDay(-4), closing_balance: -5000 },
              await workOf(db, org, first),
            ),
          ).resolves.toMatchObject(APPLIED);

          const named = async () =>
            (await listed(db, org, first, "bank")).map(
              ({ line_after: after }) => after,
            );

          await expect(named()).resolves.toEqual([day(-3, 2)]);

          await match(db, org, second, [
            together(
              [await bankId(db, org, second, "Another")],
              [{ entry: wrong }],
            ),
          ]);
          await expect(named()).resolves.toEqual([null]);

          const [taken] = await listed(db, org, second, "matches");
          await match(db, org, second, [], [readText(taken?.match_id)]);
          await expect(named()).resolves.toEqual([day(-3, 2)]);

          const back = await posted(
            db,
            org,
            reversing(wrong, { entry_date: day(-3, 2) }),
          );

          await expect(named()).resolves.toEqual([null]);

          const right = await moved(db, books, general, seenOn, -5000, {
            reason: "With the day of the bank",
          });

          await moved(db, books, general, day(-3, 3), -5000, {
            reason: "Its own payment",
          });
          await expect(named()).resolves.toEqual([day(-3, 3)]);
          await expect(
            match(db, org, first, [
              together(
                [await bankId(db, org, first, "Payment")],
                [{ entry: right }],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(named()).resolves.toEqual([null]);
          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            APPLIED,
          );
          await expect(
            match(db, org, second, [
              together([], [{ entry: wrong }, { entry: back }]),
            ]),
          ).resolves.toMatchObject(APPLIED);
        });
      });

      it("takes the open lines of an entry as one amount, as well as each by itself", async () => {
        await atDesk(async (books) => {
          const { org, bank, general, relief, ledger, other } = books;
          const at = lastDay(-4);
          const nextDay = day(-3, 1);

          const deposit = await posted(db, org, {
            ...moving(books, general, nextDay, 1),
            lines: [
              line(ledger, general, "debit", 6000),
              line(ledger, relief, "debit", 3700),
              line(ledger, relief, "debit", 200),
              line(other, general, "credit", 6000),
              line(other, relief, "credit", 3900),
            ],
          });

          await imported(db, books, [bankRow(nextDay, 200, "Two")]);

          const first = await begun(db, org, bank, {
            end_date: at,
            closing_balance: 0,
          });

          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            APPLIED,
          );

          const second = await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: 0,
          });

          await imported(db, books, [
            bankRow(at, 9900, "All of it"),
            bankRow(at, 9700, "Two of three"),
            bankRow(at, 3700, "One"),
            bankRow(at, 9800, "None"),
          ]);
          await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
            APPLIED,
          );

          const named = async () =>
            Object.fromEntries(
              (await listed(db, org, first, "bank")).map(
                ({ description, line_after: after }) => [
                  readText(description),
                  after,
                ],
              ),
            );

          await expect(named()).resolves.toEqual({
            "All of it": nextDay,
            "Two of three": null,
            One: nextDay,
            None: null,
          });
          await expect(
            match(db, org, second, [
              together(
                [await bankId(db, org, second, "Two")],
                [{ entry: deposit, ordinal: 3 }],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(named()).resolves.toEqual({
            "All of it": null,
            "Two of three": nextDay,
            One: nextDay,
            None: null,
          });
        });
      });

      it("can be corrected back to nothing where it was corrected before, and entered with the day of the bank", async () => {
        await atDesk(async (books) => {
          const { org, bank, general, relief, ledger, other } = books;
          const nextDay = day(-3, 2);

          const printer = await moved(db, books, general, nextDay, -5000, {
            reason: "Printer",
          });

          const moving20 = await posted(
            db,
            org,
            moving(books, general, nextDay, 1, {
              reason: "20.00 was Relief's",
              correction: "adjustment",
              corrects_entry_id: printer,
              lines: [
                line(ledger, general, "debit", 2000),
                line(other, general, "credit", 2000),
                line(ledger, relief, "credit", 2000),
                line(other, relief, "debit", 2000),
              ],
            }),
          );

          await imported(db, books, [bankRow(lastDay(-4), -5000, "PRINTER")]);

          const first = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: -5000,
          });

          await expect(listed(db, org, first, "bank")).resolves.toMatchObject([
            { line_after: nextDay },
          ]);

          const back = await posted(
            db,
            org,
            moving(books, general, nextDay, 1, {
              reason: "Back to nothing",
              correction: "adjustment",
              corrects_entry_id: moving20,
              lines: [
                line(ledger, general, "debit", 3000),
                line(other, general, "credit", 3000),
                line(ledger, relief, "debit", 2000),
                line(other, relief, "credit", 2000),
              ],
            }),
          );

          const right = await moved(db, books, general, lastDay(-4), -5000, {
            reason: "Printer, with the day of the bank",
          });

          await expect(
            match(db, org, first, [
              together(
                [await bankId(db, org, first, "PRINTER")],
                [{ entry: right }],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            APPLIED,
          );

          const second = await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: -5000,
          });

          await expect(
            match(db, org, second, [
              together(
                [],
                [
                  { entry: printer },
                  { entry: moving20, ordinal: 1 },
                  { entry: moving20, ordinal: 3 },
                  { entry: back, ordinal: 1 },
                  { entry: back, ordinal: 3 },
                ],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            settle(db, org, second, "finish"),
          ).resolves.toMatchObject(APPLIED);
        });
      });

      it("names no reversal", async () => {
        await atDesk(async (books) => {
          const { org, bank, general } = books;
          const gift = await moved(db, books, general, day(-4, 20), 5000);
          await posted(db, org, reversing(gift, { entry_date: day(-3, 2) }));
          await imported(db, books, [bankRow(lastDay(-4), -5000, "Payment")]);

          const id = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: -5000,
          });

          await expect(listed(db, org, id, "bank")).resolves.toMatchObject([
            { line_after: null },
          ]);
        });
      });
    });

    it("counts in the balance of the books and the Fund shares what is dated through the last day, and nothing after it", async () => {
      await atDesk(async (books) => {
        const { org, bank, general, relief } = books;
        await moved(db, books, general, day(-4, 3), 5000);
        await moved(db, books, general, lastDay(-4), 700);
        await moved(db, books, general, day(-3, 1), 90);
        await moved(db, books, relief, day(-3, 1), 8);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        const { figures } = await shown(db, org, id);
        expect(figures).toMatchObject({ book_balance: 5700 });
        expect(sharesOf(figures)).toEqual({ [general]: 5700 });
      });
    });

    it("shows the share of a Fund that serves one worker without its name", async () => {
      await atDesk(async (books) => {
        const { org, general } = books;
        const { id } = await finished(books);

        const shares = async () => {
          const now = readRow((await shown(db, org, id)).figures);
          const then = readRow((await held(db, org, id, 1)).figures);

          return [now.funds, then.funds];
        };

        const share = (name: string | null) => [
          { fund_id: general, fund_name: name, amount: 10_000 },
        ];

        await role(db, null);

        const { rows } = await db.query(
          "SELECT name FROM public.funds WHERE id = $1",
          [general],
        );

        const name = readText(readRow(rows[0]).name);
        await expect(shares()).resolves.toEqual([share(name), share(name)]);
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "UPDATE public.funds SET fund_kind = 'missionary', missionary_id = gen_random_uuid() WHERE id = $1",
          [general],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(shares()).resolves.toEqual([share(null), share(null)]);
      });
    });
  });
});
