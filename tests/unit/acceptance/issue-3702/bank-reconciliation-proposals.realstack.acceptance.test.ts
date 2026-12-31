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
} from "../issue-2681/wp8a-rest2a-harness";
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
  settle,
  shown,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import {
  LENGTH,
  atDeskOn,
  offeredOn,
  on,
  proposedOn,
} from "./bank-reconciliation-proposals-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: what is proposed", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const atDesk = (run: (books: Desk) => Promise<void>) => atDeskOn(db, run);

  const offered = (books: Desk, id: string) => offeredOn(db, books, id);

  const proposed = (
    rows: ReturnType<typeof bankRow>[],
    lines: [
      date: number,
      cents: number,
      reference?: string | null,
      offset?: number,
    ][],
  ) => proposedOn(db, rows, lines);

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
});
