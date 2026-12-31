import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { admitted, bankRow } from "../issue-1086/bank-evidence-harness";
import { readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { line, posted, reversing } from "./accounting-entries-harness";
import {
  bankId,
  begun,
  day,
  imported,
  lastDay,
  listed,
  match,
  moved,
  moving,
  settle,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { accountsOf } from "./chart-of-accounts-harness";
import { atDeskOn, offeredOn } from "./bank-reconciliation-proposals-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what is proposed for multi-line and corrected entries",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const atDesk = (run: (books: Desk) => Promise<void>) => atDeskOn(db, run);

    const offered = (books: Desk, id: string) => offeredOn(db, books, id);

    describe("an entry with several lines on the account", () => {
      const entered = async (
        { org, ledger, other, general, relief }: Desk,
        [one, two]: [number, number],
        reference: string | null,
      ) => {
        const side = (cents: number) => (cents > 0 ? "debit" : "credit");

        return await posted(db, org, {
          ...moving({ ledger, other }, general, day(-4, 10), 1),
          reason: "Split",
          reference,
          lines: [
            line(ledger, general, side(one), Math.abs(one)),
            line(ledger, relief, side(two), Math.abs(two)),
            line(other, general, side(-one), Math.abs(one)),
            line(other, relief, side(-two), Math.abs(two)),
          ],
        });
      };

      it.each<[string, [number, number], number, string | null, string[]]>([
        ["a row equal to one of its lines", [60, 37], 37, null, []],
        ["a row equal to all of it", [60, 37], 97, null, []],
        ["a row equal to all of it, same reference", [60, 37], 97, "A", []],
        [
          "a row equal to one of its lines, same reference",
          [60, 37],
          37,
          "A",
          [],
        ],
        ["a row where it moves money between Funds", [50, -50], 50, null, []],
      ])(
        "isn't offered with %s",
        async (_name, parts, cents, reference, pairs) => {
          await atDesk(async (books) => {
            const { org, bank } = books;
            await entered(books, parts, reference);
            await imported(db, books, [
              bankRow(day(-4, 11), cents, "Row", { reference }),
            ]);

            const id = await begun(db, org, bank, {
              end_date: lastDay(-4),
              closing_balance: 0,
            });

            await expect(offered(books, id)).resolves.toEqual(pairs);
          });
        },
      );

      it.each<[string, number, string | null, string[]]>([
        ["one of its lines", 37, null, []],
        ["all of it", 97, null, []],
        [
          "all of it, which has the reference of another row",
          97,
          "A",
          ["Row = Other"],
        ],
        [
          "one of its lines, which has the reference of another row",
          37,
          "A",
          [],
        ],
        ["nothing of it", 23, null, ["Row = Other"]],
      ])(
        "is another candidate for a row equal to %s",
        async (_name, cents, reference, pairs) => {
          await atDesk(async (books) => {
            const { org, bank, general } = books;
            await entered(books, [60, 37], reference);
            await moved(db, books, general, day(-4, 12), cents, {
              reason: "Other",
            });
            await imported(db, books, [
              bankRow(day(-4, 11), cents, "Row"),
              ...(reference
                ? [bankRow(day(-4, 11), cents, "Named", { reference })]
                : []),
            ]);

            const id = await begun(db, org, bank, {
              end_date: lastDay(-4),
              closing_balance: 0,
            });

            await expect(offered(books, id)).resolves.toEqual(pairs);
          });
        },
      );
    });

    describe("an entry that was reversed", () => {
      const withReversal = async (
        reference: string | null,
        cents: number,
        other: boolean,
      ) => {
        const pairs: string[] = [];
        await atDesk(async (books) => {
          const { org, bank, general } = books;

          const entry = await moved(db, books, general, day(-4, 10), -50, {
            reason: "Voided",
            reference: "1001",
          });

          await posted(
            db,
            org,
            reversing(entry, {
              entry_date: day(-4, 12),
              reason: "Reversal",
            }),
          );

          if (other) {
            await moved(db, books, general, day(-4, 13), cents, {
              reason: "Other",
            });
          }

          await imported(db, books, [
            bankRow(day(-4, 11), cents, "Row", { reference }),
          ]);

          const id = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: 0,
          });

          pairs.push(...(await offered(books, id)));
        });

        return pairs;
      };

      it.each<[string, string | null, number, boolean, string[]]>([
        ["isn't offered for another payment", null, -50, false, []],
        ["its reversal isn't offered for a deposit", null, 50, false, []],
        [
          "is offered with its own number",
          "1001",
          -50,
          false,
          ["Row = Voided"],
        ],
        ["still counts beside another payment", null, -50, true, []],
        ["its reversal still counts beside a deposit", null, 50, true, []],
      ])("%s", async (_name, reference, cents, other, pairs) => {
        await expect(withReversal(reference, cents, other)).resolves.toEqual(
          pairs,
        );
      });
    });

    describe("an entry and its corrections", () => {
      const correcting = (
        id: string,
        reason: string,
        extra: JsonObject = {},
      ) => ({
        reason,
        correction: "adjustment",
        corrects_entry_id: id,
        ...extra,
      });

      const working = async ({ org, bank }: Desk) =>
        await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

      const printerWith = async (
        books: Desk,
        { on: date = day(-4, 11), reference }: Partial<Record<string, string>>,
      ) => {
        const { general } = books;

        const printer = await moved(db, books, general, day(-4, 10), -5000, {
          reason: "Printer",
          reference: reference ?? null,
        });

        return await moved(
          db,
          books,
          general,
          date,
          -700,
          correcting(printer, "Left out"),
        );
      };

      it.each<[string, string | undefined]>([
        ["in the statement", undefined],
        ["in the week after it", day(-3, 2)],
        ["long after it", day(-3, 20)],
      ])(
        "isn't offered for another payment of its first amount, with the correction %s",
        async (_name, date) => {
          await atDesk(async (books) => {
            await printerWith(books, { on: date });
            await imported(db, books, [
              bankRow(day(-4, 11), -5700, "PRINTER"),
              bankRow(day(-4, 12), -5000, "CATERER"),
            ]);
            await expect(offered(books, await working(books))).resolves.toEqual(
              [],
            );
          });
        },
      );

      it.each<[string, number, string[]]>([
        ["what it adds up to", -5700, []],
        ["another amount", -5800, ["PRINTER = Not cashed"]],
      ])(
        "is another candidate, as a whole, for a row of %s",
        async (_name, cents, pairs) => {
          await atDesk(async (books) => {
            await printerWith(books, {});
            await moved(db, books, books.general, day(-4, 13), cents, {
              reason: "Not cashed",
            });
            await imported(db, books, [bankRow(day(-4, 11), cents, "PRINTER")]);
            await expect(offered(books, await working(books))).resolves.toEqual(
              pairs,
            );
          });
        },
      );

      it.each<[string, number, string[]]>([
        ["is near one of them", 23, []],
        ["is near none of them", 24, ["PRINTER = Not cashed"]],
      ])(
        "stands as a whole beside each of its entries: the row %s",
        async (_name, date, pairs) => {
          await atDesk(async (books) => {
            await printerWith(books, { on: day(-4, 16) });
            await moved(db, books, books.general, day(-4, 25), -5700, {
              reason: "Not cashed",
            });
            await imported(db, books, [
              bankRow(day(-4, date), -5700, "PRINTER"),
            ]);
            await expect(offered(books, await working(books))).resolves.toEqual(
              pairs,
            );
          });
        },
      );

      it("counts as a whole where the correction is long after the statement", async () => {
        await atDesk(async (books) => {
          await printerWith(books, { on: day(-3, 20) });
          await moved(db, books, books.general, day(-4, 13), -5700, {
            reason: "Not cashed",
          });
          await imported(db, books, [bankRow(day(-4, 11), -5700, "PRINTER")]);
          await expect(offered(books, await working(books))).resolves.toEqual(
            [],
          );
        });
      });

      it("isn't one candidate more once a part of it is matched", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;
          const left = await printerWith(books, {});
          await moved(db, books, general, day(-4, 13), -5700, {
            reason: "Not cashed",
          });
          await imported(db, books, [
            bankRow(day(-4, 11), -700, "SEVEN"),
            bankRow(day(-4, 12), -5700, "FIFTY-SEVEN"),
          ]);
          const id = await working(books);
          await expect(offered(books, id)).resolves.toEqual([]);
          await expect(
            match(db, org, id, [
              together([await bankId(db, org, id, "SEVEN")], [{ entry: left }]),
            ]),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(offered(books, id)).resolves.toEqual([
            "FIFTY-SEVEN = Not cashed",
          ]);
        });
      });

      it("is still offered by its reference alone once its correction is matched", async () => {
        await atDesk(async (books) => {
          const { org, bank, general } = books;
          const left = await printerWith(books, { reference: "1001" });
          await moved(db, books, general, day(-4, 13), -5700, {
            reason: "Not cashed",
          });

          const seven = (cents: number) =>
            bankRow(day(-4, 11), cents, "SEVEN", { reference: "P1" });

          await imported(db, books, [
            seven(-700),
            bankRow(day(-4, 12), -5700, "FIFTY-SEVEN"),
            bankRow(day(-4, 12), -5000, "FIFTY"),
          ]);
          const id = await working(books);
          await match(db, org, id, [
            together([await bankId(db, org, id, "SEVEN")], [{ entry: left }]),
          ]);
          await expect(offered(books, id)).resolves.toEqual([
            "FIFTY-SEVEN = Not cashed",
          ]);
          await imported(db, books, [
            bankRow(day(-4, 12), -5000, "CHECK", { reference: "1001" }),
          ]);
          await expect(offered(books, id)).resolves.toEqual([
            "FIFTY-SEVEN = Not cashed",
            "CHECK = Printer",
          ]);
          await admitted(
            db,
            org,
            { account: bank, rows: [seven(-800)] },
            { p_accepts_changes: true },
          );
          await expect(offered(books, id)).resolves.toEqual([
            "CHECK = Printer",
          ]);
        });
      });

      it("is followed back through a correction that isn't on this statement", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;

          const printer = await moved(db, books, general, day(-4, 2), -5000, {
            reason: "Printer",
          });

          const late = await moved(
            db,
            books,
            general,
            day(-3, 20),
            -700,
            correcting(printer, "Left out"),
          );

          await moved(
            db,
            books,
            general,
            day(-4, 12),
            -300,
            correcting(late, "Left out too"),
          );
          await imported(db, books, [
            bankRow(day(-4, 3), -5000, "PRINTER"),
            bankRow(day(-4, 12), -300, "STRANGER"),
          ]);
          const id = await working(books);
          await match(db, org, id, [
            together(
              [await bankId(db, org, id, "PRINTER")],
              [{ entry: printer }],
            ),
          ]);
          await expect(offered(books, id)).resolves.toEqual([]);
        });
      });

      it("is settled as a whole by a row with its reference", async () => {
        await atDesk(async (books) => {
          const printer = await moved(
            db,
            books,
            books.general,
            day(-4, 10),
            -5000,
            { reason: "Printer", reference: "A" },
          );

          await moved(
            db,
            books,
            books.general,
            day(-4, 10),
            -700,
            correcting(printer, "Left out", { reference: "A" }),
          );
          await moved(db, books, books.general, day(-4, 13), -5700, {
            reason: "Not cashed",
          });
          await imported(db, books, [
            bankRow(day(-4, 11), -5700, "PRINTER", { reference: "A" }),
            bankRow(day(-4, 14), -5700, "CHECK"),
          ]);
          await expect(offered(books, await working(books))).resolves.toEqual([
            "CHECK = Not cashed",
          ]);
        });
      });

      it("isn't offered where the correction took it off this account", async () => {
        await atDesk(async (books) => {
          const { general } = books;

          const savings = (await accountsOf(db, books.org)).find(
            ({ account_id: id, account_role: accountRole }) =>
              accountRole === "bank" && id !== books.ledger.id,
          );

          const rent = await moved(db, books, general, day(-4, 10), -5000);
          await moved(
            db,
            {
              ...books,
              other: {
                id: readText(savings?.account_id),
                accountRole: "bank",
              },
            },
            general,
            day(-4, 11),
            5000,
            correcting(rent, "Paid from savings"),
          );
          await imported(db, books, [bankRow(day(-4, 12), -5000, "STRANGER")]);
          await expect(offered(books, await working(books))).resolves.toEqual(
            [],
          );
        });
      });

      it("is offered with its own reference", async () => {
        await atDesk(async (books) => {
          await printerWith(books, { reference: "1001" });
          await imported(db, books, [
            bankRow(day(-4, 11), -5000, "CHECK", { reference: "1001" }),
          ]);
          await expect(offered(books, await working(books))).resolves.toEqual([
            "CHECK = Printer",
          ]);
        });
      });

      it.each<[string, number, string[]]>([
        ["a part of it", 2000, ["PRINTER = Printer"]],
        ["all of it", 5000, []],
      ])(
        "is offered only where a correction moves part of it to another Fund: %s",
        async (_name, cents, pairs) => {
          await atDesk(async (books) => {
            const { org, ledger, other, general, relief } = books;

            const printer = await moved(
              db,
              books,
              general,
              day(-4, 10),
              -5000,
              {
                reason: "Printer",
              },
            );

            await posted(
              db,
              org,
              moving(books, general, day(-4, 11), 1, {
                ...correcting(printer, "It was Relief"),
                lines: [
                  line(ledger, general, "debit", cents),
                  line(other, general, "credit", cents),
                  line(ledger, relief, "credit", cents),
                  line(other, relief, "debit", cents),
                ],
              }),
            );
            await imported(db, books, [bankRow(day(-4, 12), -5000, "PRINTER")]);
            await expect(offered(books, await working(books))).resolves.toEqual(
              pairs,
            );
          });
        },
      );

      it.each<[string, string[], string[]]>([
        ["", [], ["PRINTER = Right amount"]],
        ["beside another payment", ["Other"], []],
      ])(
        "offers the right entry that corrects a reversal %s",
        async (_name, others, pairs) => {
          await atDesk(async (books) => {
            const { org, general } = books;
            const wrong = await moved(db, books, general, day(-4, 10), -5000);

            const back = await posted(
              db,
              org,
              reversing(wrong, { entry_date: day(-4, 10) }),
            );

            await moved(
              db,
              books,
              general,
              day(-4, 10),
              -5700,
              correcting(back, "Right amount"),
            );

            for (const reason of others) {
              await moved(db, books, general, day(-4, 12), -5700, { reason });
            }

            await imported(db, books, [bankRow(day(-4, 11), -5700, "PRINTER")]);
            await expect(offered(books, await working(books))).resolves.toEqual(
              pairs,
            );
          });
        },
      );

      describe("of which a part is matched", () => {
        const printerSeen = async (books: Desk, reason: string) => {
          const { org, bank, general } = books;

          const printer = await moved(db, books, general, day(-4, 20), -5000, {
            reason,
          });

          await imported(db, books, [bankRow(day(-4, 21), -5000, "PRINTER")]);

          const id = await begun(db, org, bank, {
            end_date: lastDay(-4),
            closing_balance: -5000,
          });

          await match(db, org, id, [
            together(
              [await bankId(db, org, id, "PRINTER")],
              [{ entry: printer }],
            ),
          ]);
          await expect(settle(db, org, id, "finish")).resolves.toMatchObject({
            outcome: "applied",
          });

          return printer;
        };

        const nextMonth = async ({ org, bank }: Desk) =>
          await begun(db, org, bank, {
            end_date: lastDay(-3),
            closing_balance: 0,
          });

        const righted = async (
          books: Desk,
          wrong: string,
          cents: number,
          reason: string,
        ) => {
          const back = await posted(
            db,
            books.org,
            reversing(wrong, { entry_date: day(-3, 5) }),
          );

          await moved(
            db,
            books,
            books.general,
            day(-3, 5),
            cents,
            correcting(back, reason),
          );
        };

        it.each<[string, string, string]>([
          ["Printer", "Printer, right account", "CATERER"],
          [
            "Rent for August",
            "Rent for August, right account",
            "RENT SEPTEMBER",
          ],
        ])(
          "isn't offered for another payment once what it puts right was matched: %s",
          async (wrong, right, stranger) => {
            await atDesk(async (books) => {
              const seen = await printerSeen(books, wrong);
              await righted(books, seen, -5000, right);
              await imported(db, books, [bankRow(day(-3, 6), -5000, stranger)]);
              await expect(
                offered(books, await nextMonth(books)),
              ).resolves.toEqual([]);
            });
          },
        );

        it.each<[string, number, string[]]>([
          ["what is left of it", -700, []],
          ["another amount", -800, ["PRINTER REST = Stamps"]],
        ])(
          "is another candidate, as a whole, for a row of %s",
          async (_name, cents, pairs) => {
            await atDesk(async (books) => {
              const seen = await printerSeen(books, "Printer");
              await righted(books, seen, -5700, "Printer, right amount");
              await moved(db, books, books.general, day(-3, 7), cents, {
                reason: "Stamps",
              });
              await imported(db, books, [
                bankRow(day(-3, 6), cents, "PRINTER REST"),
              ]);
              await expect(
                offered(books, await nextMonth(books)),
              ).resolves.toEqual(pairs);
            });
          },
        );

        it.each<[string, number, string[]]>([
          ["what is left of it", 5000, []],
          ["another amount", 5100, ["PRINTER REFUND = Gift"]],
        ])(
          "is another candidate for a row of %s, also where its last correction changes nothing here",
          async (_name, cents, pairs) => {
            await atDesk(async (books) => {
              const { org, general, other } = books;
              const seen = await printerSeen(books, "Printer");

              const some = await moved(
                db,
                books,
                general,
                day(-3, 5),
                2000,
                correcting(seen, "Paid back"),
              );

              const rest = await moved(
                db,
                books,
                general,
                day(-3, 5),
                3000,
                correcting(some, "Paid back too"),
              );

              await posted(
                db,
                org,
                moving(books, general, day(-3, 5), 1, {
                  ...correcting(rest, "Another expense"),
                  lines: [
                    line(other, general, "debit", 100),
                    line(other, general, "credit", 100),
                  ],
                }),
              );
              await moved(db, books, general, day(-3, 7), cents, {
                reason: "Gift",
              });
              await imported(db, books, [
                bankRow(day(-3, 6), cents, "PRINTER REFUND"),
              ]);
              await expect(
                offered(books, await nextMonth(books)),
              ).resolves.toEqual(pairs);
            });
          },
        );

        it("offers the right entry again once the wrong one and its reversal are matched with each other", async () => {
          await atDesk(async (books) => {
            const { org, general } = books;

            const wrong = await moved(db, books, general, day(-4, 10), -5000, {
              reason: "Printer",
            });

            const back = await posted(
              db,
              org,
              reversing(wrong, { entry_date: day(-4, 10) }),
            );

            await moved(
              db,
              books,
              general,
              day(-4, 10),
              -5700,
              correcting(back, "Right amount"),
            );
            await imported(db, books, [
              bankRow(day(-4, 11), -5000, "FIFTY"),
              bankRow(day(-4, 12), -5700, "PRINTER"),
            ]);
            const id = await working(books);
            await match(db, org, id, [
              together(
                [await bankId(db, org, id, "FIFTY")],
                [{ entry: wrong }],
              ),
            ]);
            await expect(offered(books, id)).resolves.toEqual([]);

            const [taken] = await listed(db, org, id, "matches");
            await match(
              db,
              org,
              id,
              [together([], [{ entry: wrong }, { entry: back }])],
              [readText(taken?.match_id)],
            );
            await expect(offered(books, id)).resolves.toEqual([
              "PRINTER = Right amount",
            ]);
          });
        });
      });

      it("adds nothing for the whole where one of its entries already stands for it", async () => {
        await atDesk(async (books) => {
          const { org, general } = books;
          const wrong = await moved(db, books, general, day(-4, 1), -5000);

          const back = await posted(
            db,
            org,
            reversing(wrong, { entry_date: day(-4, 1) }),
          );

          await moved(
            db,
            books,
            general,
            day(-4, 20),
            -5700,
            correcting(back, "Right amount"),
          );
          await moved(db, books, general, day(-4, 2), -5700, {
            reason: "Other",
          });
          await imported(db, books, [bankRow(day(-4, 3), -5700, "ROW")]);
          await expect(offered(books, await working(books))).resolves.toEqual([
            "ROW = Other",
          ]);
        });
      });
    });
  },
);
