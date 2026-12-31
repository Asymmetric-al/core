import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@asym/database/types";
import {
  array,
  boolean,
  constantFrom,
  integer,
  record,
  sample,
} from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  admitted,
  bankRow,
  callBank,
  withdrawing,
} from "../issue-1086/bank-evidence-harness";
import type { BankRow } from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { line, posted, reversing } from "./accounting-entries-harness";
import { certainPairs } from "./bank-proposals-oracle";
import type { BankFact, BookFact } from "./bank-proposals-oracle";
import {
  FIRST,
  bankId,
  begun,
  day,
  desk,
  imported,
  itemId,
  lastDay,
  listed,
  match,
  moved,
  moving,
  plainDesk,
  settle,
  shown,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { accountsOf, asGuard } from "./chart-of-accounts-harness";
import { rowsIn } from "./openings-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const MS_A_DAY = 86_400_000;

const numberOf = (date: string) => Date.parse(`${date}T00:00:00Z`) / MS_A_DAY;

const dateOf = (number: number) =>
  new Date(number * MS_A_DAY).toISOString().slice(0, 10);

const dayBefore = numberOf(lastDay(-4));

const LENGTH = numberOf(lastDay(-3)) - dayBefore;

const on = (date: number) => dateOf(dayBefore + date);

describe.skipIf(!ADMIN_URL)("AL-3702: what is proposed", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const atDesk = async (run: (books: Desk) => Promise<void>) => {
    await inTx(db, async () => {
      await run(await plainDesk(db));
    });
  };

  const offered = async ({ org }: Desk, id: string) =>
    rowsIn(readRow((await shown(db, org, id)).proposals).shown).map(
      (one) => `${readText(one.bank_text)} = ${readText(one.book_text)}`,
    );

  const proposed = async (
    rows: ReturnType<typeof bankRow>[],
    lines: [
      date: number,
      cents: number,
      reference?: string | null,
      offset?: number,
    ][],
  ) => {
    let pairs: string[] = [];
    await atDesk(async (books) => {
      const { org, bank, general } = books;

      for (const [date, cents, reference = null, offset = -4] of lines) {
        await moved(db, books, general, day(offset, date), cents, {
          reference,
          reason: `Line ${reference ?? date}`,
        });
      }

      await imported(db, books, rows);

      const id = await begun(db, org, bank, {
        end_date: lastDay(-4),
        closing_balance: 0,
      });

      pairs = rowsIn(readRow((await shown(db, org, id)).proposals).shown).map(
        (one) => `${readText(one.bank_text)} = ${readText(one.book_text)}`,
      );
    });

    return pairs;
  };

  it("offers the only candidate of the same amount within seven days, on each side", async () => {
    await expect(
      proposed(
        [
          bankRow(day(-4, 12), 500, "near"),
          bankRow(day(-4, 20), 700, "far"),
          bankRow(day(-4, 10), 900, "either"),
          bankRow(day(-4, 10), 1100, "first"),
          bankRow(day(-4, 11), 1100, "second"),
          bankRow(day(-4, 10), -1300, "out"),
        ],
        [
          [5, 500],
          [12, 700],
          [9, 900],
          [11, 900],
          [10, 1100],
          [10, 1300],
        ],
      ),
    ).resolves.toEqual(["near = Line 5"]);
  });

  it("takes an equal reference first, and what is left after it", async () => {
    await expect(
      proposed(
        [
          bankRow(day(-4, 10), 500, "named", { reference: "A" }),
          bankRow(day(-4, 11), 500, "plain"),
        ],
        [
          [9, 500, "A"],
          [10, 500, "B"],
        ],
      ),
    ).resolves.toEqual(["named = Line A", "plain = Line B"]);
  });

  it("offers nothing where an equal reference stands twice", async () => {
    await expect(
      proposed(
        [bankRow(day(-4, 10), 500, "named", { reference: "A" })],
        [
          [9, 500, "A"],
          [10, 500, "A"],
        ],
      ),
    ).resolves.toEqual([]);
  });

  const bankOnTheLastDay = bankRow(lastDay(-4), 100, "Last day");

  it.each<
    [
      string,
      ReturnType<typeof bankRow>[],
      Parameters<typeof proposed>[1],
      string[],
    ]
  >([
    [
      "a line of the books in the week after the statement",
      [bankOnTheLastDay],
      [
        [27, 100],
        [1, 100, null, -3],
      ],
      [],
    ],
    [
      "no line of the books later than that week",
      [bankOnTheLastDay],
      [
        [27, 100],
        [8, 100, null, -3],
      ],
      ["Last day = Line 27"],
    ],
    [
      "a posted bank row in the week after the statement",
      [
        bankRow(lastDay(-4), -100, "Last day"),
        bankRow(day(-3, 1), -100, "Next day"),
      ],
      [[27, -100]],
      [],
    ],
    [
      "a pending bank row in the week after the statement",
      [
        bankRow(lastDay(-4), -100, "Last day"),
        bankRow(day(-3, 1), -100, "Next day", { status: "pending" }),
      ],
      [[27, -100]],
      [],
    ],
    [
      "a pending bank row within the statement",
      [
        bankRow(day(-4, 12), -100, "Posted"),
        bankRow(day(-4, 13), -100, "Pending", { status: "pending" }),
      ],
      [[11, -100]],
      [],
    ],
    [
      "a pending bank row in the week before the statement",
      [
        bankRow(day(-4, 3), -100, "Posted"),
        bankRow(day(-5, 28), -100, "Pending", { status: "pending" }),
      ],
      [[2, -100]],
      [],
    ],
    [
      "no posted bank row from before the books opened",
      [
        bankRow(day(-4, 3), -100, "Posted"),
        bankRow(day(-5, 28), -100, "Before"),
      ],
      [[2, -100]],
      ["Posted = Line 2"],
    ],
    [
      "an equal reference in the week after the statement, which takes the bank row",
      [bankRow(lastDay(-4), 100, "Last day", { reference: "A" })],
      [
        [27, 100],
        [1, 100, "A", -3],
      ],
      [],
    ],
    [
      "a pending bank row with one line near it",
      [bankRow(day(-4, 12), -100, "Pending", { status: "pending" })],
      [[11, -100]],
      [],
    ],
    [
      "a bank row of the week after the statement with one line near it",
      [bankRow(day(-3, 1), -100, "Next day")],
      [[27, -100]],
      [],
    ],
    [
      "a line of the week after the statement with one bank row near it",
      [bankOnTheLastDay],
      [[1, 100, null, -3]],
      [],
    ],
    [
      "a line that only a pending bank row with its reference would take",
      [
        bankRow(day(-4, 10), -5000, "Pending", {
          reference: "INV 7",
          status: "pending",
        }),
        bankRow(day(-4, 11), -5000, "Posted", { reference: "TX 99" }),
      ],
      [
        [10, -5000, "INV 7"],
        [12, -5000],
      ],
      [],
    ],
    [
      "a line that only a pending bank row after the statement would take",
      [
        bankRow(day(-3, 1), -5000, "Pending", {
          reference: "INV 7",
          status: "pending",
        }),
        bankRow(lastDay(-4), -5000, "Posted", { reference: "TX 99" }),
      ],
      [
        [28, -5000, "INV 7"],
        [27, -5000],
      ],
      [],
    ],
  ])("counts %s, and never offers it", async (_name, rows, lines, pairs) => {
    await expect(proposed(rows, lines)).resolves.toEqual(pairs);
  });

  it("counts what an unfinished earlier statement leaves open, and nothing that is matched", async () => {
    await atDesk(async (books) => {
      const { org, bank, general } = books;
      const entry = await moved(db, books, general, lastDay(-4), 100);

      const mine = await moved(db, books, general, day(-3, 2), 100, {
        reason: "Mine",
      });

      await imported(db, books, [
        bankRow(lastDay(-4), 100, "Earlier"),
        bankRow(day(-3, 3), 100, "Later"),
      ]);

      const first = await begun(db, org, bank, {
        end_date: lastDay(-4),
        closing_balance: 100,
      });

      const pairsOf = async (id: string) =>
        readRow((await shown(db, org, id)).proposals).shown;

      await expect(pairsOf(first)).resolves.toEqual([]);
      await match(db, org, first, [
        together([await bankId(db, org, first, "Earlier")], [{ entry }]),
      ]);
      await settle(db, org, first, "finish");

      const next = await begun(db, org, bank, {
        end_date: lastDay(-3),
        closing_balance: 200,
      });

      await expect(pairsOf(next)).resolves.toMatchObject([
        { bank_text: "Later", book_text: "Mine" },
      ]);
      await settle(db, org, first, "reopen");
      const [matched] = await listed(db, org, first, "matches");
      await match(db, org, first, [], [readText(matched?.match_id)]);
      await expect(pairsOf(next)).resolves.toEqual([]);
      await match(db, org, next, [
        together([await bankId(db, org, next, "Later")], [{ entry: mine }]),
      ]);
      await expect(pairsOf(first)).resolves.toMatchObject([
        { bank_text: "Earlier" },
      ]);
    });
  });

  it("says whether a pending row is near enough to hold a proposal back", async () => {
    for (const [date, status, isNear] of [
      [day(-5, 1), "pending", true],
      [day(-4, 12), "pending", true],
      [day(-3, 7), "pending", true],
      [day(-3, 8), "pending", false],
      [day(-3, 1), "posted", false],
    ] as const) {
      await atDesk(async (books) => {
        const { org, bank } = books;
        await imported(db, books, [bankRow(date, -100, "Row", { status })]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-4),
          closing_balance: 0,
        });

        await expect(shown(db, org, id)).resolves.toMatchObject({
          proposals: { pending_near: isNear },
        });
      });
    }
  });

  const matched = async (
    { org }: Desk,
    id: string,
    rows: string[],
    entry: string,
  ) => {
    const ids: string[] = [];

    for (const text of rows) {
      ids.push(await bankId(db, org, id, text));
    }

    await expect(
      match(db, org, id, [together(ids, [{ entry }])]),
    ).resolves.toMatchObject({ outcome: "applied" });
  };

  describe("a second statement", () => {
    type Listed = [date: number, cents: number, reference?: string | null];

    const statement = async (books: Desk) => {
      const { org, bank } = books;

      const first = await begun(db, org, bank, {
        end_date: on(0),
        closing_balance: 0,
      });

      await expect(settle(db, org, first, "finish")).resolves.toMatchObject({
        outcome: "applied",
      });

      return {
        first,
        id: await begun(db, org, bank, {
          end_date: on(LENGTH),
          closing_balance: 0,
        }),
      };
    };

    const pairsOf = async (rows: Listed[], lines: Listed[]) => {
      const pairs: string[] = [];
      await atDesk(async (books) => {
        for (const [
          index,
          [date, cents, reference = null],
        ] of lines.entries()) {
          await moved(db, books, books.general, on(date), cents, {
            reference,
            reason: `line ${index + 1}`,
          });
        }

        const { id } = await statement(books);
        await imported(
          db,
          books,
          rows.map(([date, cents, reference = null], index) =>
            bankRow(on(date), cents, `row ${index + 1}`, { reference }),
          ),
        );
        pairs.push(...(await offered(books, id)));
      });

      return pairs;
    };

    it.each<[string, Listed[], Listed[], string[]]>([
      ["7 days before", [[10, -50]], [[3, -50]], ["row 1 = line 1"]],
      ["8 days before", [[10, -50]], [[2, -50]], []],
      ["7 days after", [[10, 50]], [[17, 50]], ["row 1 = line 1"]],
      ["8 days after", [[10, 50]], [[18, 50]], []],
      [
        "7 days before, same reference",
        [[10, 50, "A"]],
        [[3, 50, "A"]],
        ["row 1 = line 1"],
      ],
      ["8 days before, same reference", [[10, 50, "A"]], [[2, 50, "A"]], []],
      [
        "7 days after, same reference",
        [[10, -50, "A"]],
        [[17, -50, "A"]],
        ["row 1 = line 1"],
      ],
      ["8 days after, same reference", [[10, -50, "A"]], [[18, -50, "A"]], []],
      ["the cent apart", [[10, -50]], [[10, -51]], []],
      ["the other sign", [[10, -50]], [[10, 50]], []],
    ])("keeps to seven days: a line %s", async (_name, rows, lines, pairs) => {
      await expect(pairsOf(rows, lines)).resolves.toEqual(pairs);
    });

    const LAST = LENGTH;

    it.each<[string, Listed[], Listed[], string[]]>([
      [
        "a bank row 14 days before the first day",
        [
          [1, -50],
          [-13, -50],
        ],
        [[-6, -50]],
        [],
      ],
      [
        "no bank row 15 days before the first day",
        [
          [1, -50],
          [-14, -50],
        ],
        [[-6, -50]],
        ["row 1 = line 1"],
      ],
      ...[6, 7].flatMap((after): [string, Listed[], Listed[], string[]][] => [
        [
          `a bank row ${after} days after the last day`,
          [
            [LAST, -50],
            [LAST + after, -50],
          ],
          [[LAST, -50]],
          [],
        ],
        [
          `a line ${after} days after the last day`,
          [[LAST, 50]],
          [
            [LAST, 50],
            [LAST + after, 50],
          ],
          [],
        ],
      ]),
      [
        "no bank row 8 days after the last day",
        [
          [LAST, -50],
          [LAST + 8, -50],
        ],
        [[LAST, -50]],
        ["row 1 = line 1"],
      ],
      [
        "no line 8 days after the last day",
        [[LAST, 50]],
        [
          [LAST, 50],
          [LAST + 8, 50],
        ],
        ["row 1 = line 1"],
      ],
    ])("counts %s", async (_name, rows, lines, pairs) => {
      await expect(pairsOf(rows, lines)).resolves.toEqual(pairs);
    });

    it.each<[string, Listed[], Listed[]]>([
      [
        "a line with the number of the row, 8 days away",
        [[18, -50, "1001"]],
        [
          [10, -50, "1001"],
          [16, -50],
        ],
      ],
      [
        "a line with the number of the row, long ago",
        [[25, -50, "1001"]],
        [
          [-20, -50, "1001"],
          [24, -50],
        ],
      ],
      [
        "a line with the number of the row, in the week after the statement",
        [[LAST - 2, -50, "1001"]],
        [
          [LAST + 6, -50, "1001"],
          [LAST - 3, -50],
        ],
      ],
      [
        "a bank row with the number of the line, 12 days away",
        [
          [10, -50],
          [22, -50, "1001"],
        ],
        [[10, -50, "1001"]],
      ],
      [
        "a bank row with the number of the line, long before the statement",
        [
          [5, -50],
          [-20, -50, "1001"],
        ],
        [[5, -50, "1001"]],
      ],
      [
        "a bank row with the number of the line, long after the statement",
        [
          [5, -50],
          [LAST + 20, -50, "1001"],
        ],
        [[5, -50, "1001"]],
      ],
      [
        "a line with the number of the row in another spelling",
        [[18, -50, "0001001"]],
        [
          [10, -50, "1001"],
          [16, -50],
        ],
      ],
    ])("holds a pair back for %s", async (_name, rows, lines) => {
      await expect(pairsOf(rows, lines)).resolves.toEqual([]);
    });

    it("isn't held back by the same number with another amount", async () => {
      await expect(
        pairsOf(
          [[18, -50, "1001"]],
          [
            [10, -51, "1001"],
            [16, -50],
          ],
        ),
      ).resolves.toEqual(["row 1 = line 2"]);
    });

    it("counts an open bank row of an earlier statement that isn't finished", async () => {
      await atDesk(async (books) => {
        const { org, general } = books;
        await moved(db, books, general, on(2), -50, { reason: "Mine" });
        const { first, id } = await statement(books);
        await settle(db, org, first, "reopen");
        await imported(db, books, [bankRow(on(3), -50, "Row")]);
        await expect(offered(books, id)).resolves.toEqual(["Row = Mine"]);
        await imported(db, books, [bankRow(on(0), -50, "Earlier")]);
        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });

    it("counts the line again whose bank row left a finished statement", async () => {
      await atDesk(async (books) => {
        const { org, bank, general } = books;

        const printer = await moved(db, books, general, on(-1), -50, {
          reason: "Printer",
          reference: "1001",
        });

        await moved(db, books, general, on(3), -50, { reason: "Caterer" });

        const row = (date: number) =>
          bankRow(on(date), -50, "Check", { reference: "1001" });

        await imported(db, books, [row(0)]);

        const first = await begun(db, org, bank, {
          end_date: on(0),
          closing_balance: -50,
        });

        await matched(books, first, ["Check"], printer);
        await expect(settle(db, org, first, "finish")).resolves.toMatchObject({
          outcome: "applied",
        });

        const id = await begun(db, org, bank, {
          end_date: on(LENGTH),
          closing_balance: -100,
        });

        await expect(offered(books, id)).resolves.toEqual([]);
        await changedTo(books, [row(1)]);
        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });
  });

  const changedTo = async ({ org, bank }: Desk, rows: BankRow[]) => {
    await admitted(
      db,
      org,
      { account: bank, rows },
      { p_accepts_changes: true },
    );
  };

  describe("a match whose bank row no longer counts", () => {
    const lines = async (books: Desk) => {
      const { general } = books;

      const printer = await moved(db, books, general, day(-4, 10), -5000, {
        reason: "Printer",
        reference: "1001",
      });

      await moved(db, books, general, day(-4, 12), -5000, {
        reason: "Caterer",
      });

      return printer;
    };

    const check = (text: string, reference: string | null) =>
      bankRow(day(-4, 11), -5000, text, { reference });

    const working = async ({ org, bank }: Desk) =>
      await begun(db, org, bank, { end_date: lastDay(-4), closing_balance: 0 });

    it("counts its line again when the bank words the row anew", async () => {
      await atDesk(async (books) => {
        const printer = await lines(books);
        await imported(db, books, [check("Check", "1001")]);
        const id = await working(books);
        await expect(offered(books, id)).resolves.toEqual(["Check = Printer"]);
        await matched(books, id, ["Check"], printer);
        await changedTo(books, [check("Check paid", "1001")]);
        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });

    it("counts its line again when a statement with references replaces it", async () => {
      await atDesk(async (books) => {
        const { org, bank } = books;
        const printer = await lines(books);
        const statement = await imported(db, books, [check("Check", null)]);
        const id = await working(books);
        await matched(books, id, ["Check"], printer);
        await admitted(
          db,
          org,
          {
            account: bank,
            rows: [check("Check", "1001")],
            replaces: statement,
          },
          { p_accepts_changes: true },
        );
        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });

    it("counts its line again when the statement is withdrawn and imported again", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const printer = await lines(books);
        const rows = [check("Check", "1001")];
        const statement = await imported(db, books, rows);
        const id = await working(books);
        await matched(books, id, ["Check"], printer);
        await callBank(
          db,
          org.finance,
          "withdraw_bank_statement",
          withdrawing(org, statement),
        );
        await imported(db, books, rows);
        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });

    it("counts all it holds again when only one of its bank rows no longer counts", async () => {
      await atDesk(async (books) => {
        const { general } = books;

        const both = await moved(db, books, general, day(-4, 10), -100, {
          reason: "Both",
        });

        await moved(db, books, general, day(-4, 11), -100, { reason: "Hall" });
        await moved(db, books, general, day(-4, 11), -70, { reason: "Food" });

        const rows = (first: string) => [
          bankRow(day(-4, 10), -30, first, { reference: "P1" }),
          bankRow(day(-4, 10), -70, "Second part", { reference: "P2" }),
          bankRow(day(-4, 12), -100, "Hall hire", { reference: "P3" }),
          bankRow(day(-4, 12), -70, "Food bill", { reference: "P4" }),
        ];

        await imported(db, books, rows("First part"));
        const id = await working(books);
        await expect(offered(books, id)).resolves.toEqual([]);
        await matched(books, id, ["First part", "Second part"], both);
        await expect(
          offered(books, id).then((pairs) => pairs.toSorted()),
        ).resolves.toEqual(["Food bill = Food", "Hall hire = Hall"]);
        await changedTo(books, rows("First part, reworded"));
        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });

    it("doesn't offer the bank row that it still holds", async () => {
      await atDesk(async (books) => {
        const { general } = books;

        const both = await moved(db, books, general, day(-4, 10), -100, {
          reason: "Both",
        });

        await moved(db, books, general, day(-4, 11), -70, { reason: "Food" });

        const rows = (first: string) => [
          bankRow(day(-4, 10), -30, first, { reference: "P1" }),
          bankRow(day(-4, 10), -70, "Second part", { reference: "P2" }),
        ];

        await imported(db, books, rows("First part"));
        const id = await working(books);
        await expect(offered(books, id)).resolves.toEqual([
          "Second part = Food",
        ]);
        await matched(books, id, ["First part", "Second part"], both);
        await changedTo(books, rows("First part, reworded"));
        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });

    it("counts an open item of the opening again", async () => {
      await inTx(db, async () => {
        const books = await desk(db);
        const { org, bank, general } = books;
        await moved(db, books, general, day(-3, 2), -30_000, {
          reason: "Rent",
        });

        const row = (text: string) =>
          bankRow(day(-3, 1), -30_000, text, { reference: "P1" });

        await imported(db, books, [row("Check")]);

        const id = await begun(db, org, bank, {
          ...FIRST,
          opening_list: [
            { date: day(-4, 25), reference: "Check 501", amount: -30_000 },
          ],
        });

        await expect(
          match(db, org, id, [
            together(
              [await bankId(db, org, id, "Check")],
              [{ item: await itemId(db, org, id, "Check 501") }],
            ),
          ]),
        ).resolves.toMatchObject({ outcome: "applied" });
        await changedTo(books, [row("Check paid")]);
        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });

    it("neither counts nor offers a bank row that was replaced", async () => {
      await atDesk(async (books) => {
        const { general } = books;
        await moved(db, books, general, day(-4, 10), -100, { reason: "Hall" });
        await moved(db, books, general, day(-4, 20), -300, { reason: "Food" });

        const row = (date: number, cents: number, text: string) =>
          bankRow(day(-4, date), cents, text, { reference: text });

        await imported(db, books, [
          row(11, -100, "Hall hire"),
          row(12, -100, "Typing error"),
          row(20, -300, "Food bill"),
        ]);
        const id = await working(books);
        await expect(offered(books, id)).resolves.toEqual(["Food bill = Food"]);
        await changedTo(books, [
          row(12, -200, "Typing error"),
          row(20, -400, "Food bill"),
        ]);
        await expect(offered(books, id)).resolves.toEqual(["Hall hire = Hall"]);
      });
    });
  });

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
      ["one of its lines, which has the reference of another row", 37, "A", []],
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
      ["is offered with its own number", "1001", -50, false, ["Row = Voided"]],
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
          await imported(db, books, [bankRow(day(-4, date), -5700, "PRINTER")]);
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
        await expect(offered(books, await working(books))).resolves.toEqual([]);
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
        await expect(offered(books, id)).resolves.toEqual(["CHECK = Printer"]);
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
        await expect(offered(books, await working(books))).resolves.toEqual([]);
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

          const printer = await moved(db, books, general, day(-4, 10), -5000, {
            reason: "Printer",
          });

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
        ["Rent for August", "Rent for August, right account", "RENT SEPTEMBER"],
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
            together([await bankId(db, org, id, "FIFTY")], [{ entry: wrong }]),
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
        await expect(offered(books, await working(books))).resolves.toEqual([]);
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
        await moved(db, books, general, day(-4, 11), 9700, { reason: "Other" });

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
        await expect(offered(books, id)).resolves.toEqual(["CHECK = Caterer"]);
        await rowsChanged(books, [first(-4000)]);
        await expect(offered(books, id)).resolves.toEqual([]);
      });
    });

    it("counts a line of the week after a reopened statement that a match of the next one holds, once its bank row is lost", async () => {
      await atDesk(async (books) => {
        const { org, bank, general } = books;
        await moved(db, books, general, lastDay(-4), -5000, { reason: "Mine" });

        const later = await moved(db, books, general, day(-3, 3), -5000, {
          reason: "Later",
        });

        const first = await working(books);
        await expect(settle(db, org, first, "finish")).resolves.toMatchObject({
          outcome: "applied",
        });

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
        await expect(settle(db, org, first, "reopen")).resolves.toMatchObject({
          outcome: "applied",
        });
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

        const { shown: pairs } = readRow((await shown(db, org, id)).proposals);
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

  describe("any two statements", () => {
    const EDGES = [-15, -14, -8, -7, -6, -3, -1, 0, 0, 1, 3, 6, 7, 8] as const;

    const at = constantFrom(...EDGES);

    const recipe = record({
      pivot: constantFrom("first", "middle", "last"),
      isMoneyIn: boolean(),
      rows: array(
        record({
          at,
          spelling: integer({ min: 0, max: 7 }),
          isPending: integer({ min: 0, max: 3 }).map((n) => n === 0),
          fate: constantFrom("stands", "stands", "reworded", "withdrawn"),
          at2: at,
        }),
        { minLength: 1, maxLength: 4 },
      ),
      lines: array(
        record({
          at,
          spelling: integer({ min: 0, max: 7 }),
          kind: constantFrom(
            "single",
            "single",
            "single",
            "item",
            "part",
            "whole",
            "moved",
            "reversed",
            "righted",
            "corrected",
            "short",
            "three",
          ),
          after: integer({ min: 0, max: 12 }),
          repeats: boolean(),
        }),
        { minLength: 1, maxLength: 4 },
      ),
      matches: array(
        record({
          row: integer({ min: 0, max: 3 }),
          line: integer({ min: 0, max: 3 }),
          withSmall: boolean(),
          isUndone: boolean(),
        }),
        { maxLength: 2 },
      ),
    });

    const recipesOf = (seed: number, numRuns: number) =>
      sample(recipe, { seed, numRuns });

    type Recipe = ReturnType<typeof recipesOf>[number];

    type Row = BankFact & { id: string; replaces: Row | null };

    type Line = BookFact & {
      id: string;
      ordinal: number;
      isItem: boolean;
      corrects: string | null;
      correction: "reversal" | "adjustment" | null;
      depth: number;
    };

    type Days = {
      opening: number;
      middle: number;
      last: number;
      hasSecond: boolean;
    };

    const spellings = (index: number) => {
      const number = 10_000 + index * 2;

      return [
        null,
        null,
        `INV ${number}`,
        `inv ${number}`,
        `${number}`,
        `00${number}`,
        `${number} `,
        `${number + 1}`,
      ];
    };

    function sceneOf(
      { pivot, isMoneyIn, rows, lines, matches }: Recipe,
      index: number,
      days: Days,
      asked: { first: number; last: number },
    ) {
      const sign = isMoneyIn ? 1 : -1;
      const cents = sign * (index + 1) * 1000;
      const small = sign * 9;
      const known = spellings(index);

      const from = {
        first: asked.first,
        middle: asked.first + 12,
        last: asked.last,
      }[pivot];

      const bank: Row[] = [];
      const books: Line[] = [];
      const taken = new Set<string>();
      const groups = new Map<string, "first" | "second">();

      const once = (reference: string | null) => {
        if (reference === null || taken.has(reference)) {
          return null;
        }

        taken.add(reference);

        return reference;
      };

      const addRow = (facts: Partial<Row>) => {
        const row: Row = {
          name: `row ${index}.${bank.length}`,
          id: randomUUID(),
          day: from,
          cents,
          reference: null,
          isPending: false,
          stands: true,
          match: null,
          replaces: null,
          ...facts,
        };

        bank.push(row);

        return row;
      };

      const addLine = (facts: Partial<Line>) => {
        const id = randomUUID();

        const added: Line = {
          name: `line ${index}.${books.length}`,
          id,
          entry: facts.id ?? id,
          day: from,
          cents,
          reference: null,
          chain: facts.chain ?? facts.id ?? id,
          match: null,
          ordinal: 1,
          isItem: false,
          corrects: null,
          correction: null,
          depth: 0,
          ...facts,
        };

        books.push(added);

        return added;
      };

      for (const { at: away, spelling, isPending } of rows) {
        addRow({
          day: from + away,
          reference: once(known[spelling] ?? null),
          isPending,
        });
      }

      for (const { at: away, spelling, kind, after, repeats } of lines) {
        const isItem = kind === "item";

        const facts = {
          day: isItem
            ? Math.min(from + away, days.opening - 1)
            : Math.max(from + away, days.opening),
          reference: known[spelling] ?? (isItem ? "Item" : null),
          isItem,
        };

        const isWhole = kind === "whole" || kind === "short";

        const one = addLine(
          isWhole ? { ...facts, cents: cents - small } : facts,
        );

        const correct = (
          last: Line,
          correction: "reversal" | "adjustment",
          changed: number,
        ) =>
          addLine({
            day: facts.day + after,
            reference: repeats ? facts.reference : null,
            cents: changed,
            chain: one.chain,
            corrects: last.id,
            correction,
            depth: last.depth + 1,
          });

        const second = { part: small, whole: small, moved: -cents }[
          kind === "part" || kind === "whole" || kind === "moved"
            ? kind
            : "part"
        ];

        if (kind === "part" || kind === "whole" || kind === "moved") {
          addLine({ ...facts, id: one.id, ordinal: 2, cents: second });
        }

        if (kind === "three") {
          for (const [n, more] of [small, -cents - small].entries()) {
            addLine({ ...facts, id: one.id, ordinal: 2 + n, cents: more });
          }
        }

        if (kind === "reversed") {
          correct(one, "reversal", -cents);
        }

        if (kind === "righted") {
          correct(correct(one, "reversal", -cents), "adjustment", cents);
        }

        if (kind === "corrected" || kind === "short") {
          correct(one, "adjustment", small);
        }
      }

      for (const { row: r, line: l, withSmall, isUndone } of matches) {
        const row = bank[r];
        const mate = books[l];

        const until = row && row.day <= days.middle ? days.middle : days.last;

        const statement = until === days.middle ? "first" : "second";

        if (
          !row ||
          !mate ||
          isUndone ||
          row.isPending ||
          row.day < days.opening ||
          row.day > days.last ||
          (statement === "second" && !days.hasSecond) ||
          mate.day > until ||
          mate.cents !== cents ||
          row.match !== null ||
          mate.match !== null
        ) {
          continue;
        }

        const group = randomUUID();
        groups.set(group, statement);
        row.match = group;
        mate.match = group;

        if (withSmall) {
          addRow({ day: row.day, cents: small, match: group });
          addLine({
            day: Math.max(mate.day, days.opening),
            cents: small,
            match: group,
          });
        }
      }

      const before = [...bank];

      for (const [r, row] of before.entries()) {
        const { fate, at2, spelling } = rows[r] ?? {
          fate: r % 2 === 0 ? ("reworded" as const) : ("stands" as const),
          at2: 0,
          spelling: 0,
        };

        if (fate !== "stands") {
          row.stands = false;
        }

        if (fate === "reworded") {
          addRow({
            day: row.match === null ? from + at2 : row.day,
            cents: row.cents,
            reference: row.reference ?? once(known[(spelling + 3) % 8] ?? null),
            isPending: row.isPending && at2 > 0,
            replaces: row,
          });
        }
      }

      return { bank, books, groups };
    }

    type Scene = ReturnType<typeof sceneOf>;

    const plant = async (
      table: string,
      template: string,
      patches: JsonObject[],
    ) => {
      await db.query(
        `INSERT INTO private.${table}
         SELECT (jsonb_populate_record(t, one.patch)).*
           FROM private.${table} AS t,
                jsonb_array_elements($1::jsonb) WITH ORDINALITY AS one(patch, n)
          WHERE ${template}
          ORDER BY one.n`,
        [JSON.stringify(patches)],
      );
    };

    let planted = 1000;

    const sha = (text: string) =>
      createHash("sha256").update(text).digest("hex");

    const plantBank = async (rows: Row[]) => {
      await plant(
        "bank_evidence_observations",
        "t.description = 'template'",
        rows.map((row) => {
          planted += 1;

          return {
            observation_id: row.id,
            bank_date: dateOf(row.day),
            direction: row.cents > 0 ? "money_in" : "money_out",
            amount_minor: Math.abs(row.cents),
            booking_status: row.isPending ? "pending" : "posted",
            description: row.name,
            bank_reference: row.reference,
            row_number: planted,
            row_sha256: sha(row.id),
            supersedes_observation_id: row.replaces?.id ?? null,
          };
        }),
      );
    };

    const plantWithdrawals = async (rows: Row[]) => {
      await plant(
        "bank_evidence_observations",
        "t.observation_id = (one.patch ->> 'supersedes_observation_id')::uuid",
        rows.map((row) => ({
          observation_id: randomUUID(),
          standing: "withdrawn",
          supersedes_observation_id: row.id,
        })),
      );
    };

    const plantBooks = async (lines: Line[], first: string) => {
      const entries = lines.filter(
        ({ isItem, ordinal }) => !isItem && ordinal === 1,
      );

      const content = JSON.stringify({
        format: "native_entry.v1",
        lines: [{}, {}, {}],
      });

      for (const some of [0, 1, 2].map((wave) =>
        entries.filter(({ depth }) => depth === wave),
      )) {
        await plant(
          "accounting_entries",
          "t.reason = 'template'",
          some.map((one) => ({
            id: one.id,
            entry_date: dateOf(one.day),
            amount: Math.abs(one.cents),
            reason: one.name,
            reference: one.reference?.trim() ?? null,
            correction: one.correction,
            corrects_entry_id: one.corrects,
            content,
            content_sha256: sha(content),
            content_seal: null,
            command_id: randomUUID(),
          })),
        );
      }

      await plant(
        "accounting_entry_lines",
        `t.ordinal = 1 AND t.entry_id =
           (SELECT e.id FROM private.accounting_entries AS e WHERE e.reason = 'template')`,
        lines.flatMap((one) =>
          one.isItem
            ? []
            : [
                {
                  entry_id: one.entry,
                  ordinal: one.ordinal,
                  debit_amount: one.cents > 0 ? one.cents : null,
                  credit_amount: one.cents < 0 ? -one.cents : null,
                },
              ],
        ),
      );
      await db.query(
        `INSERT INTO private.bank_reconciliation_open_items
           (tenant_id, id, reconciliation_id, item_date, reference, amount)
         SELECT r.tenant_id, i.id, r.id, i.day, i.reference, i.cents
           FROM private.bank_reconciliations AS r,
                jsonb_to_recordset($2::jsonb)
                  AS i(id uuid, day date, reference text, cents bigint)
          WHERE r.id = $1`,
        [
          first,
          JSON.stringify(
            lines.flatMap((one) =>
              one.isItem
                ? [
                    {
                      id: one.id,
                      day: dateOf(one.day),
                      reference: one.reference?.trim(),
                      cents: one.cents,
                    },
                  ]
                : [],
            ),
          ),
        ],
      );
    };

    const plantMatches = async (
      id: string,
      statement: "first" | "second",
      scenes: Scene[],
    ) => {
      const members = scenes.flatMap(({ bank, books, groups }) => {
        const isHere = ({ match: group }: { match: string | null }) =>
          group !== null && groups.get(group) === statement;

        return [
          ...bank
            .filter(isHere)
            .map((row) => ({ group: row.match, row: row.id })),
          ...books
            .filter(isHere)
            .map((one) =>
              one.isItem
                ? { group: one.match, item: one.id }
                : { group: one.match, entry: one.entry, ordinal: one.ordinal },
            ),
        ];
      });

      await db.query(
        `INSERT INTO private.bank_reconciliation_members
           (tenant_id, reconciliation_id, group_id, place, observation_id, entry_id, ordinal,
            open_item_id)
         SELECT r.tenant_id, r.id, m."group", m.n, m."row", m.entry, m.ordinal, m.item
           FROM private.bank_reconciliations AS r,
                ROWS FROM (jsonb_to_recordset($2::jsonb)
                  AS ("group" uuid, "row" uuid, entry uuid, ordinal int, item uuid))
                  WITH ORDINALITY AS m("group", "row", entry, ordinal, item, n)
          WHERE r.id = $1`,
        [id, JSON.stringify(members)],
      );
    };

    const turn = async (id: string, state: "finished" | "working") => {
      await db.query(
        `UPDATE private.bank_reconciliations
            SET state = $2, revision = revision + 1 WHERE id = $1`,
        [id, state],
      );
    };

    const askedOf = async ({ org }: Desk, id: string) => {
      const { rows } = await asGuard(
        db,
        org.tenant,
        async () =>
          await db.query<{ pair: string }>(
            `SELECT o.description || ' = ' || COALESCE(e.reason, i.id::text) AS pair
               FROM private.bank_reconciliation_proposals($1, $2) AS p
               JOIN private.bank_evidence_observations AS o
                 ON o.tenant_id = $1 AND o.observation_id = p.observation_id
               LEFT JOIN private.accounting_entries AS e
                 ON e.tenant_id = $1 AND e.id = p.entry_id
               LEFT JOIN private.bank_reconciliation_open_items AS i
                 ON i.tenant_id = $1 AND i.id = p.open_item_id`,
            [org.tenant, id],
          ),
      );

      return rows.map(({ pair }) => pair);
    };

    const opening = numberOf(day(-4, 1));

    it.each(
      ([3702, 1086, 20_270_357] as const).flatMap((seed) =>
        (["in progress", "finished", "reopened"] as const).map(
          (first) => [seed, first] as const,
        ),
      ),
    )(
      "offers exactly what trying everything else leaves (seed %i, the first one %s)",
      async (seed, first) => {
        await inTx(db, async () => {
          const books = await plainDesk(db);
          const { org, bank, general } = books;

          await moved(db, books, general, dateOf(opening), 77, {
            reason: "template",
          });
          await imported(db, books, [
            bankRow(dateOf(opening - 90), 77, "template"),
          ]);

          const days = {
            opening,
            middle: dayBefore,
            last: dayBefore + LENGTH,
            hasSecond: first !== "in progress",
          };

          const statements = {
            first: { opening, first: opening, last: days.middle },
            second: { opening, first: days.middle + 1, last: days.last },
          };

          const asked = {
            "in progress": ["first"] as const,
            finished: ["second"] as const,
            reopened: ["first", "second"] as const,
          }[first];

          const scenes = recipesOf(seed, 160).map((one, index) =>
            sceneOf(
              one,
              index,
              days,
              statements[asked[index % asked.length] ?? "first"],
            ),
          );

          const allRows = scenes.flatMap((scene) => scene.bank);
          const allLines = scenes.flatMap((scene) => scene.books);

          const ids = {
            first: await begun(db, org, bank, {
              end_date: dateOf(days.middle),
              closing_balance: 0,
            }),
            second: "",
          };

          await role(db, null);
          await plantBank(allRows.filter(({ replaces }) => !replaces));
          await plantBooks(allLines, ids.first);
          await plantMatches(ids.first, "first", scenes);

          if (days.hasSecond) {
            await turn(ids.first, "finished");
            ids.second = await begun(db, org, bank, {
              end_date: dateOf(days.last),
              closing_balance: 0,
            });
            await role(db, null);
            await plantMatches(ids.second, "second", scenes);
          }

          await plantBank(allRows.filter(({ replaces }) => replaces));

          const replaced = new Set(allRows.map(({ replaces }) => replaces));

          await plantWithdrawals(
            allRows.filter((row) => !row.stands && !replaced.has(row)),
          );

          if (first === "reopened") {
            await turn(ids.first, "working");
          }

          const nameOf = new Map(allLines.map(({ id, name }) => [id, name]));
          let total = 0;

          for (const one of asked) {
            const pairs = (await askedOf(books, ids[one])).map((pair) => {
              const [row = "", other = ""] = pair.split(" = ");

              return `${row} = ${nameOf.get(other) ?? other}`;
            });

            total += pairs.length;

            const wrong = scenes.flatMap((scene) => {
              const names = new Set(scene.bank.map(({ name }) => name));

              const found = pairs
                .filter((pair) => names.has(pair.split(" = ")[0] ?? ""))
                .toSorted();

              const expected = certainPairs(
                scene.bank,
                scene.books,
                statements[one],
              ).toSorted();

              return isDeepStrictEqual(found, expected)
                ? []
                : [{ statement: one, scene, found, expected }];
            });

            expect(wrong).toEqual([]);
          }

          expect(total).toBeGreaterThan(5);
        });
      },
      60_000,
    );
  });
});
