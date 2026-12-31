import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { admitted, bankRow } from "../issue-1086/bank-evidence-harness";
import type { BankRow } from "../issue-1086/bank-evidence-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { line, posted, reversing } from "./accounting-entries-harness";
import {
  FIRST,
  bankId,
  begun,
  day,
  desk,
  imported,
  lastDay,
  match,
  moved,
  moving,
  settle,
  shown,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { atDeskOn, offeredOn } from "./bank-reconciliation-proposals-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what a rule that is nearly right would offer",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const atDesk = (run: (books: Desk) => Promise<void>) => atDeskOn(db, run);

    const offered = (books: Desk, id: string) => offeredOn(db, books, id);

    describe("what a rule that is nearly right would offer", () => {
      const working = async ({ org, bank }: Desk) =>
        await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

      const inFunds = async (books: Desk, date: string, parts: number[]) => {
        const { org, ledger, other, general } = books;

        return await posted(db, org, {
          ...moving(books, general, date, 1),
          reason: "Split",
          lines: parts.flatMap((cents) => [
            line(ledger, general, "debit", cents),
            line(other, general, "credit", cents),
          ]),
        });
      };

      const rowsChanged = async ({ org, bank }: Desk, rows: BankRow[]) => {
        await admitted(
          db,
          org,
          { account: bank, rows },
          { p_accepts_changes: true },
        );
      };

      it("offers no entry of the last days that is reversed next month", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;

          const voided = await moved(db, books, general, day(-4, 25), -5000, {
            reason: "Voided",
          });

          await posted(
            db,
            org,
            reversing(voided, { entry_date: day(-3, 15), reason: "Void" }),
          );
          await imported(db, books, [bankRow(day(-4, 26), -5000, "CATERER")]);
          await expect(offered(books, await working(books))).resolves.toEqual(
            [],
          );
        });
      });

      it.each<[string, number, string[]]>([
        ["its other two", 9700, []],
        ["all three", 11_700, ["ROW = Other"]],
      ])(
        "counts what is open of an entry with three lines, one matched, for a row equal to %s",
        async (_name, cents, pairs) => {
          await atDesk(async (books) => {
            const { org, general } = books;
            const entry = await inFunds(books, day(-4, 10), [6000, 3700, 2000]);
            await moved(db, books, general, day(-4, 11), cents, {
              reason: "Other",
            });
            await imported(db, books, [
              bankRow(day(-4, 10), 2000, "TWENTY"),
              bankRow(day(-4, 12), cents, "ROW"),
            ]);
            const id = await working(books);
            await expect(
              match(db, org, id, [
                together(
                  [await bankId(db, org, id, "TWENTY")],
                  [{ entry, ordinal: 5 }],
                ),
              ]),
            ).resolves.toMatchObject({ outcome: "applied" });
            await expect(offered(books, id)).resolves.toEqual(pairs);
          });
        },
      );

      it("offers no line of an entry whose earlier lines are matched", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const entry = await inFunds(books, day(-4, 10), [6000, 3700]);
          await imported(db, books, [
            bankRow(day(-4, 10), 6000, "SIXTY"),
            bankRow(day(-4, 12), 3700, "THIRTY-SEVEN"),
          ]);
          const id = await working(books);
          await match(db, org, id, [
            together(
              [await bankId(db, org, id, "SIXTY")],
              [{ entry, ordinal: 1 }],
            ),
          ]);
          await expect(offered(books, id)).resolves.toEqual([]);
        });
      });

      it("counts all of an entry when one of its lines is in a match that lost its bank row", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;
          const entry = await inFunds(books, day(-4, 10), [6000, 3700]);
          await moved(db, books, general, day(-4, 11), 9700, {
            reason: "Other",
          });

          const row = (text: string) =>
            bankRow(day(-4, 10), 3700, text, { reference: "P1" });

          await imported(db, books, [
            row("THIRTY-SEVEN"),
            bankRow(day(-4, 12), 9700, "ROW"),
          ]);
          const id = await working(books);
          await expect(
            match(db, org, id, [
              together(
                [await bankId(db, org, id, "THIRTY-SEVEN")],
                [{ entry, ordinal: 3 }],
              ),
            ]),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(offered(books, id)).resolves.toEqual(["ROW = Other"]);
          await rowsChanged(books, [row("THIRTY-SEVEN, REWORDED")]);
          await expect(offered(books, id)).resolves.toEqual([]);
        });
      });

      it("heeds the number of a line in a match that lost its bank row, however far away", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;

          const printer = await moved(db, books, general, day(-4, 2), -5000, {
            reason: "Printer",
            reference: "1001",
          });

          await moved(db, books, general, day(-4, 18), -5000, {
            reason: "Caterer",
          });

          const first = (cents: number) =>
            bankRow(day(-4, 3), cents, "FIRST", { reference: "P1" });

          await imported(db, books, [
            first(-5000),
            bankRow(day(-4, 20), -5000, "CHECK", { reference: "1001" }),
          ]);
          const id = await working(books);
          await expect(
            match(db, org, id, [
              together(
                [await bankId(db, org, id, "FIRST")],
                [{ entry: printer }],
              ),
            ]),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(offered(books, id)).resolves.toEqual([
            "CHECK = Caterer",
          ]);
          await rowsChanged(books, [first(-4000)]);
          await expect(offered(books, id)).resolves.toEqual([]);
        });
      });

      it("counts a line of the week after a reopened statement that a match of the next one holds, once its bank row is lost", async () => {
        await atDesk(async (books) => {
          const { org, bank, general } = books;
          await moved(db, books, general, lastDay(-4), -5000, {
            reason: "Mine",
          });

          const later = await moved(db, books, general, day(-3, 3), -5000, {
            reason: "Later",
          });

          const first = await working(books);
          await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
            {
              outcome: "applied",
            },
          );

          const second = await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: 0,
          });

          const row = (cents: number) =>
            bankRow(day(-3, 4), cents, "ROW", { reference: "P1" });

          await imported(db, books, [row(-5000)]);
          await expect(
            match(db, org, second, [
              together(
                [await bankId(db, org, second, "ROW")],
                [{ entry: later }],
              ),
            ]),
          ).resolves.toMatchObject({ outcome: "applied" });
          await imported(db, books, [bankRow(lastDay(-4), -5000, "LATE")]);
          await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
            {
              outcome: "applied",
            },
          );
          await expect(offered(books, first)).resolves.toEqual(["LATE = Mine"]);
          await rowsChanged(books, [row(-4000)]);
          await expect(offered(books, first)).resolves.toEqual([]);
        });
      });
    });

    it("counts an open item of the opening, near and by its number", async () => {
      await inTx(db, async () => {
        const books = await desk(db);
        const { org, bank, general } = books;

        for (const [date, cents, reason] of [
          [2, -30_000, "Rent"],
          [2, -700, "Stamps"],
          [18, -20_000, "Hall"],
        ] as const) {
          await moved(db, books, general, day(-3, date), cents, { reason });
        }

        await imported(db, books, [
          bankRow(day(-3, 1), -30_000, "Near"),
          bankRow(day(-3, 3), -700, "Post"),
          bankRow(day(-3, 20), -20_000, "Number", { reference: "0502" }),
        ]);

        const id = await begun(db, org, bank, {
          ...FIRST,
          opening_list: [
            { date: day(-4, 25), reference: "Check 501", amount: -30_000 },
            { date: day(-4, 27), reference: "502", amount: -20_000 },
          ],
        });

        await expect(offered(books, id)).resolves.toEqual(["Post = Stamps"]);
      });
    });

    it.each([
      ["1001", "1002", null],
      [" 0001001 ", "1002", null],
      ["0001001", "1001", true],
      ["1001 ", "1001", true],
      [" INV 7", "INV 7", true],
      ["000", "0", true],
      ["0", "1", null],
      ["inv 7", "INV 7", false],
      ["CHK 1001", "1002", false],
      ["1001", "Rent of May", false],
      ["1001", null, false],
      [null, "1002", false],
    ])(
      "offers bank reference %s with %s in the books as the same reference: %s",
      async (reference, inBooks, isSame) => {
        await atDesk(async (books) => {
          const { org, bank, general } = books;
          await moved(db, books, general, day(-4, 5), -100, {
            reference: inBooks,
          });
          await imported(db, books, [
            bankRow(day(-4, 6), -100, "Check", { reference }),
          ]);

          const id = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: 0,
          });

          const { shown: pairs } = readRow(
            (await shown(db, org, id)).proposals,
          );

          expect(pairs).toHaveLength(isSame === null ? 0 : 1);
          expect(pairs).toMatchObject(
            isSame === null
              ? []
              : [
                  {
                    bank_reference: reference,
                    book_reference: inBooks,
                    same_reference: isSame,
                  },
                ],
          );
        });
      },
    );

    it("offers nothing where the same number stands twice in two spellings", async () => {
      await atDesk(async (books) => {
        const { org, bank, general } = books;

        for (const [date, reference] of [
          [10, "1001"],
          [12, "01001"],
        ] as const) {
          await moved(db, books, general, day(-4, date), -50, { reference });
        }

        await imported(db, books, [
          bankRow(day(-4, 11), -50, "Check", { reference: "1001" }),
        ]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });
  },
);
