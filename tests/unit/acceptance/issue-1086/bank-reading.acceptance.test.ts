import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { bankReadingSchema } from "../../../../packages/api/src/admin/accounting/bank-answer";
import type { BankReading } from "../../../../packages/api/src/admin/accounting/bank-answer";
import {
  readBankColumns,
  readBankDate,
  readBankStatement,
} from "../../../../packages/api/src/admin/accounting/bank-reading";

const TODAY = "2026-03-10";

const USD = { last4: "4821", currency: "usd" };

const fileOf = (bytes: Uint8Array) => ({
  bytes,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});

const golden = (name: string) =>
  fileOf(readFileSync(path.join(import.meta.dirname, "files", name)));

const typed = (...lines: string[]) =>
  fileOf(Buffer.from(lines.join("\r\n"), "utf-8"));

const SIGNED: BankReading = {
  layout: { separator: ",", headerRow: 1 },
  dateColumn: 2,
  dateOrder: "mdy",
  decimalMark: ".",
  amount: { kind: "signed", column: 4, moneyOut: "minus" },
  status: { kind: "all_posted" },
  descriptionColumn: 3,
  referenceColumn: null,
  accountColumn: null,
  currencyColumn: null,
};

const SHORT: BankReading = {
  ...SIGNED,
  dateColumn: 1,
  dateOrder: "ymd",
  amount: { kind: "signed", column: 2, moneyOut: "minus" },
  descriptionColumn: 3,
};

const linesOf = (read: ReturnType<typeof readBankStatement>) => {
  if (read.state !== "read") {
    throw new Error(`The file was not read: ${JSON.stringify(read)}`);
  }

  return read.rows.map(
    (row) =>
      `${row.row} ${row.date} ${row.direction} ${row.amount} ${row.status} ${row.description}`,
  );
};

const amountOf = (
  text: string,
  extra: Partial<BankReading> = {},
  currency = "usd",
) => {
  const read = readBankStatement(
    typed("Date;Amount;Text", `2026-03-02;"${text}";A`),
    {
      ...SHORT,
      layout: { separator: ";", headerRow: 1 },
      ...extra,
    },
    { last4: null, currency },
    TODAY,
  );

  if (read.state === "read") {
    const [row] = read.rows;

    return `${row?.direction} ${row?.amount}`;
  }

  return read.state === "problems" ? read.problems[0]?.code : read.problem;
};

describe("AL-1086: reading a bank statement file", () => {
  describe("files as banks make them", () => {
    it("reads signed amounts, quoted text and thousands marks", () => {
      const read = readBankStatement(
        golden("good-signed.csv"),
        SIGNED,
        USD,
        TODAY,
      );

      expect(linesOf(read)).toEqual([
        "2 2026-03-04 money_out 250 posted CARD FEE",
        "3 2026-03-03 money_in 5000 posted DEPOSIT, EXAMPLE DONOR",
        '4 2026-03-02 money_out 120000 posted RENT "MARCH"',
        "5 2026-03-02 money_out 900 posted PARKING",
        "6 2026-03-02 money_out 900 posted PARKING",
      ]);
      expect(read).toMatchObject({
        readBack: {
          rowCount: 5,
          pendingCount: 0,
          moneyInCount: 1,
          moneyInMinor: "5000",
          moneyOutCount: 4,
          moneyOutMinor: "122050",
        },
      });
    });

    it("turns every row round when the person says money out has no minus", () => {
      const read = readBankStatement(
        golden("good-signed.csv"),
        { ...SIGNED, amount: { kind: "signed", column: 4, moneyOut: "plus" } },
        USD,
        TODAY,
      );

      expect(read).toMatchObject({
        readBack: { moneyInMinor: "122050", moneyOutMinor: "5000" },
      });
    });

    it("reads a file without a row of column names from its first row", () => {
      const file = golden("good-no-header.csv");
      expect(readBankColumns(file, { headerRow: 0 })).toMatchObject({
        state: "read",
        file: {
          rowCount: 2,
          columns: [
            { column: 1, name: "", examples: ["03/02/2026", "03/03/2026"] },
            { column: 2 },
            { column: 3, words: ["*"] },
            { column: 5 },
          ],
        },
      });
      expect(
        linesOf(
          readBankStatement(
            file,
            {
              ...SIGNED,
              layout: { separator: ",", headerRow: 0 },
              dateColumn: 1,
              amount: { kind: "signed", column: 2, moneyOut: "minus" },
              descriptionColumn: 5,
            },
            USD,
            TODAY,
          ),
        ),
      ).toEqual([
        "1 2026-03-02 money_out 120000 posted RENT MARCH",
        "2 2026-03-03 money_in 5000 posted DEPOSIT EXAMPLE DONOR",
      ]);
    });

    it.each<
      [string, BankReading["layout"]["encoding"], (text: string) => Buffer]
    >([
      ["utf-8", undefined, (text) => Buffer.from(text, "utf-8")],
      ["windows-1252", "windows-1252", (text) => Buffer.from(text, "latin1")],
      [
        "utf-16le",
        undefined,
        (text) => Buffer.from(`\uFEFF${text}`, "utf16le"),
      ],
    ])(
      "reads two amount columns, decimal commas and semicolons in %s",
      (_, encoding, encode) => {
        const file = fileOf(
          encode(
            new TextDecoder().decode(golden("good-two-columns.csv").bytes),
          ),
        );

        const layout: BankReading["layout"] = {
          separator: ";",
          headerRow: 1,
          encoding,
        };

        expect(readBankColumns(file, layout)).toMatchObject({
          state: "read",
          file: { layout: { separator: ";" } },
        });
        expect(
          linesOf(
            readBankStatement(
              file,
              {
                ...SIGNED,
                layout,
                dateColumn: 1,
                dateOrder: "dmy",
                decimalMark: ",",
                amount: {
                  kind: "two_columns",
                  moneyInColumn: 4,
                  moneyOutColumn: 3,
                  moneyOut: "plus",
                },
                descriptionColumn: 2,
                accountColumn: 6,
                currencyColumn: 5,
              },
              { last4: "4821", currency: "eur" },
              TODAY,
            ),
          ),
        ).toEqual([
          "2 2026-03-02 money_out 120000 posted Miete März",
          "3 2026-03-03 money_in 5000 posted Spende Beispiel",
          "4 2026-03-04 money_out 250 posted Gebühr",
        ]);
      },
    );

    it("reads words for the direction and the status, and the bank's own reference", () => {
      const file = golden("good-words.csv");
      const columns = readBankColumns(file, {});
      expect(columns).toMatchObject({
        file: {
          columns: [
            { name: "Transaction ID" },
            { name: "Date" },
            { name: "Status", words: ["Pending", "Posted"] },
            { name: "Kind", words: ["Credit", "Debit"] },
            { name: "Amount" },
            { name: "Description" },
          ],
        },
      });

      const read = readBankStatement(
        file,
        {
          ...SHORT,
          dateColumn: 2,
          amount: {
            kind: "words",
            column: 5,
            wordsColumn: 4,
            moneyIn: ["credit"],
            moneyOut: ["Debit"],
          },
          status: {
            kind: "words",
            column: 3,
            posted: ["Posted"],
            pending: ["Pending"],
          },
          descriptionColumn: 6,
          referenceColumn: 1,
        },
        USD,
        TODAY,
      );

      expect(linesOf(read)).toEqual([
        "2 2026-03-02 money_out 4510 posted OFFICE STORE",
        "3 2026-03-03 money_out 1200 pending FUEL",
        "4 2026-03-03 money_in 2000 posted REFUND",
      ]);
      expect(read).toMatchObject({
        rows: [
          { reference: "T-1" },
          { reference: "T-2" },
          { reference: "T-3" },
        ],
        readBack: { pendingCount: 1 },
      });
    });

    describe("a blank cell where others hold a word", () => {
      const file = typed(
        "Date,Amount,Text,Status,Kind",
        "2026-03-02,5,GIFT,,",
        "2026-03-03,6,FUEL,Pending,Debit",
        "2026-03-04,7,SHOP, ,Debit",
      );

      const reading: BankReading = {
        ...SHORT,
        amount: {
          kind: "words",
          column: 2,
          wordsColumn: 5,
          moneyIn: [""],
          moneyOut: ["Debit"],
        },
        status: {
          kind: "words",
          column: 4,
          posted: [""],
          pending: ["Pending"],
        },
      };

      it("is one of the words found, after the others", () => {
        expect(readBankColumns(file, {})).toMatchObject({
          file: {
            columns: [
              {},
              {},
              {},
              { name: "Status", words: ["Pending", ""] },
              { name: "Kind", words: ["Debit", ""] },
            ],
          },
        });
      });

      it("means what the person says", () => {
        expect(bankReadingSchema.parse(reading)).toEqual(reading);
        expect(linesOf(readBankStatement(file, reading, USD, TODAY))).toEqual([
          "2 2026-03-02 money_in 500 posted GIFT",
          "3 2026-03-03 money_out 600 pending FUEL",
          "4 2026-03-04 money_out 700 posted SHOP",
        ]);
      });

      it("means nothing until the person says it", () => {
        const silent: BankReading = {
          ...reading,
          amount: { ...SHORT.amount },
          status: {
            kind: "words",
            column: 4,
            posted: [],
            pending: ["Pending"],
          },
        };

        expect(readBankStatement(file, silent, USD, TODAY)).toMatchObject({
          state: "problems",
          problems: [
            {
              code: "status_unknown",
              column: 4,
              rows: [
                [2, 2],
                [4, 4],
              ],
            },
          ],
        });
      });

      it("comes on top of eight different words", () => {
        const words = Array.from({ length: 8 }, (_, index) => `W${index}`);

        const rows = [...words, ""].map((word) => `2026-03-02,5,GIFT,${word}`);

        expect(
          readBankColumns(typed("Date,Amount,Text,Status", ...rows), {}),
        ).toMatchObject({
          file: { columns: [{}, {}, {}, { words: [...words, ""] }] },
        });
        expect(
          bankReadingSchema.safeParse({
            ...reading,
            status: {
              kind: "words",
              column: 4,
              posted: [...words, ""],
              pending: [],
            },
          }).success,
        ).toBe(true);
      });
    });

    it("asks once about a word written in small and in capital letters", () => {
      expect(
        readBankColumns(
          typed(
            "Date,Amount,Text,Kind",
            "2026-03-02,5,GIFT,Debit",
            "2026-03-03,6,FUEL,DEBIT",
            "2026-03-04,7,SHOP,Credit",
          ),
          {},
        ),
      ).toMatchObject({
        file: { columns: [{}, {}, {}, { words: ["Credit", "Debit"] }] },
      });
    });

    it("takes dashes for no amount in two columns, and nowhere else", () => {
      const file = typed(
        "Date,In,Text,Out",
        "2026-03-02,5,GIFT,-",
        "2026-03-03,--,SHOP,7",
        "2026-03-04,\u2013,FEE,8",
      );

      const reading: BankReading = {
        ...SHORT,
        amount: {
          kind: "two_columns",
          moneyInColumn: 2,
          moneyOutColumn: 4,
          moneyOut: "plus",
        },
      };

      expect(linesOf(readBankStatement(file, reading, USD, TODAY))).toEqual([
        "2 2026-03-02 money_in 500 posted GIFT",
        "3 2026-03-03 money_out 700 posted SHOP",
        "4 2026-03-04 money_out 800 posted FEE",
      ]);

      expect(
        readBankStatement(
          typed("Date,In,Text,Out", "2026-03-02,-,GIFT,-"),
          reading,
          USD,
          TODAY,
        ),
      ).toMatchObject({ problems: [{ code: "amount_missing" }] });
      expect(amountOf("-")).toBe("amount_unreadable");
    });
  });

  describe("telling rows apart", () => {
    const digests = (...lines: string[]) => {
      const read = readBankStatement(
        typed("Date,Amount,Text,Balance", ...lines),
        SHORT,
        USD,
        TODAY,
      );

      if (read.state !== "read") {
        throw new Error("The file was not read");
      }

      return read.rows.map(({ sha256, place }) => ({ sha256, place }));
    };

    it("numbers equal rows, and finds the same row in a longer file", () => {
      const [first, second, other] = digests(
        "2026-03-02,-9,PARKING,1",
        "2026-03-02,-9,PARKING,1",
        "2026-03-03,-9,PARKING,1",
      );

      expect(second).toEqual({ ...first, place: 2 });
      expect(other?.sha256).not.toBe(first?.sha256);
      expect(
        digests("2026-03-01,5,GIFT,10", "2026-03-02,-9,PARKING,1").at(1),
      ).toEqual(first);
    });

    it("tells rows apart by a column that is not used", () => {
      const [first, second] = digests(
        "2026-03-02,-9,PARKING,10",
        "2026-03-02,-9,PARKING,1",
      );

      expect(second?.sha256).not.toBe(first?.sha256);
      expect(second?.place).toBe(1);
    });
  });

  describe("rows above the first row that is read", () => {
    const TWO_COLUMNS: BankReading = {
      ...SHORT,
      amount: {
        kind: "two_columns",
        moneyInColumn: 2,
        moneyOutColumn: 4,
        moneyOut: "plus",
      },
    };

    const withHeaderRow = (
      headerRow: number,
      lines: string[],
      reading: BankReading = SHORT,
    ) =>
      readBankStatement(
        typed(...lines),
        { ...reading, layout: { separator: ",", headerRow } },
        USD,
        TODAY,
      );

    const skipped = (...rows: [number, number][]) => ({
      state: "problems",
      problems: [{ code: "row_skipped", column: 1, rows }],
    });

    it("refuses to take a transaction for the row of column names", () => {
      const lines = ["2026-03-02,-9,PARKING", "2026-03-03,5,GIFT"];

      expect(withHeaderRow(1, lines)).toEqual(skipped([1, 1]));
      expect(linesOf(withHeaderRow(0, lines))).toHaveLength(2);
    });

    it("names every transaction above the chosen row", () => {
      expect(
        withHeaderRow(3, [
          "2026-03-02,-9,PARKING",
          "2026-03-02,-8,PARKING",
          "2026-03-03,5,GIFT",
          "2026-03-04,6,GIFT",
        ]),
      ).toEqual(skipped([1, 3]));
    });

    it.each<[string, string]>([
      ["money in", "2026-03-02,5,GIFT,"],
      ["money out", "2026-03-02,,RENT,7"],
    ])("finds a transaction with %s in its own column", (_, first) => {
      expect(
        withHeaderRow(1, [first, "2026-03-03,5,GIFT,"], TWO_COLUMNS),
      ).toEqual(skipped([1, 1]));
    });

    it("reads a file with a title block above its column names", () => {
      expect(
        linesOf(
          withHeaderRow(5, [
            "Example Bank",
            "Account,4821,Main checking",
            "2026-03-01,to,2026-03-31",
            "",
            "Date,Amount,Text",
            "2026-03-02,-9,PARKING",
          ]),
        ),
      ).toEqual(["6 2026-03-02 money_out 900 posted PARKING"]);
    });
  });

  describe("rows that move no money", () => {
    it("leaves them out, and says how many and which", () => {
      const read = readBankStatement(
        typed(
          "Date,Amount,Text",
          "2026-03-02,0.00,FEE WAIVED",
          "2026-03-02,-9,PARKING",
          "2026-03-03,0.00,FEE WAIVED",
          "2026-03-03,-0.00,FEE WAIVED",
        ),
        SHORT,
        USD,
        TODAY,
      );

      expect(linesOf(read)).toEqual([
        "3 2026-03-02 money_out 900 posted PARKING",
      ]);
      expect(read).toMatchObject({
        leftOut: [2, 4, 5],
        readBack: {
          rowCount: 1,
          leftOutCount: 3,
          leftOutRanges: [
            [2, 2],
            [4, 5],
          ],
        },
      });
    });

    it("leaves out zeros in both columns, and still wants a date and an amount", () => {
      const read = (...lines: string[]) =>
        readBankStatement(
          typed("Date,In,Text,Out", "2026-03-02,5,GIFT,", ...lines),
          {
            ...SHORT,
            amount: {
              kind: "two_columns",
              moneyInColumn: 2,
              moneyOutColumn: 4,
              moneyOut: "plus",
            },
          },
          USD,
          TODAY,
        );

      expect(
        read("2026-03-02,0.00,A,0.00", "2026-03-02,,A,0.00"),
      ).toMatchObject({ state: "read", leftOut: [3, 4] });
      expect(read(",0.00,A,")).toMatchObject({
        problems: [{ code: "date_missing", rows: [[3, 3]] }],
      });
      expect(read("2026-03-02,,A,")).toMatchObject({
        problems: [{ code: "amount_missing", rows: [[3, 3]] }],
      });
    });

    it("doesn't count their references as repeated", () => {
      expect(
        readBankStatement(
          typed(
            "Date,Amount,Text,Reference",
            "2026-03-02,-9,PARKING,T-1",
            "2026-03-02,0.00,FEE WAIVED,T-1",
          ),
          { ...SHORT, referenceColumn: 4 },
          USD,
          TODAY,
        ).state,
      ).toBe("read");
    });
  });

  describe("a file that is not right", () => {
    it("names every problem with its rows and its column, and never a value", () => {
      const read = readBankStatement(
        golden("bad-rows.csv"),
        {
          ...SIGNED,
          amount: {
            kind: "two_columns",
            moneyInColumn: 4,
            moneyOutColumn: 5,
            moneyOut: "plus",
          },
          status: {
            kind: "words",
            column: 3,
            posted: ["posted"],
            pending: ["pending"],
          },
          descriptionColumn: 6,
          referenceColumn: 1,
          accountColumn: 7,
          currencyColumn: 8,
        },
        USD,
        TODAY,
      );

      expect(read).toEqual({
        state: "problems",
        problems: [
          { code: "date_missing", column: 2, rows: [[3, 3]] },
          { code: "date_unreadable", column: 2, rows: [[4, 5]] },
          { code: "date_in_future", column: 2, rows: [[6, 6]] },
          { code: "amount_missing", column: 4, rows: [[7, 7]] },
          {
            code: "amount_unreadable",
            column: 5,
            rows: [
              [8, 8],
              [12, 12],
            ],
          },
          { code: "amount_twice", column: 5, rows: [[10, 10]] },
          { code: "sign_unexpected", column: 4, rows: [[11, 11]] },
          { code: "status_unknown", column: 3, rows: [[13, 13]] },
          { code: "account_differs", column: 7, rows: [[14, 14]] },
          { code: "currency_differs", column: 8, rows: [[15, 15]] },
          { code: "reference_repeated", column: 1, rows: [[16, 17]] },
          { code: "formula_cell", column: 6, rows: [[18, 18]] },
          { code: "extra_cell", column: 9, rows: [[19, 19]] },
          { code: "malformed_quote", column: 6, rows: [[20, 20]] },
          { code: "amount_too_large", column: 5, rows: [[21, 21]] },
        ],
      });
    });

    it.each<[string, string[], Partial<BankReading["layout"]>, string]>([
      ["no rows", ["Date,Amount,Text"], {}, "no_rows"],
      [
        "a header row that is not there",
        ["a,b,c", "1,2,3"],
        { headerRow: 9 },
        "columns_unresolved",
      ],
      [
        "fewer columns than chosen",
        ["Date,Amount", "2026-03-02,1"],
        {},
        "columns_unresolved",
      ],
      [
        "a cell that never ends",
        ["Date,Amount,Text", `2026-03-02,1,${"a".repeat(9000)}`],
        {},
        "cell_exceeded",
      ],
      [
        "too many columns",
        ["Date,Amount,Text", ",".repeat(121)],
        {},
        "columns_exceeded",
      ],
    ])("refuses a file with %s", (_, lines, layout, problem) => {
      expect(
        readBankStatement(
          typed(...lines),
          { ...SHORT, layout: { ...SHORT.layout, ...layout } },
          USD,
          TODAY,
        ),
      ).toEqual({ state: "unreadable", problem });
    });

    it("holds headerless bank statements strictly to 50,000 rows", () => {
      const line = "2026-03-02,10.00,Gift\n";
      const atLimit = typed(line.repeat(50_000).trimEnd());
      const overLimit = typed(line.repeat(50_001).trimEnd());

      expect(
        readBankColumns(atLimit, { separator: ",", headerRow: 0 }),
      ).toMatchObject({
        state: "read",
        file: { rowCount: 50_000 },
      });
      expect(
        readBankColumns(overLimit, { separator: ",", headerRow: 0 }),
      ).toEqual({
        state: "unreadable",
        problem: "rows_exceeded",
      });
    });

    it("refuses one row more than the limit, and reads the limit", () => {
      const file = (rows: number) =>
        typed(
          "Date,Amount,Text",
          ...Array.from({ length: rows }, (_, row) => `2026-03-02,1,${row}`),
        );

      expect(readBankStatement(file(50_001), SHORT, USD, TODAY)).toEqual({
        state: "unreadable",
        problem: "rows_exceeded",
      });
      expect(readBankStatement(file(50_000), SHORT, USD, TODAY)).toMatchObject({
        state: "read",
        readBack: { rowCount: 50_000 },
      });
      expect(readBankColumns(file(50_000), {})).toMatchObject({
        state: "read",
        file: { rowCount: 50_000 },
      });
    });

    it("finds a row that an unquoted comma made wider, also when every row ends in a comma", () => {
      const rows = (...lines: string[]) =>
        readBankStatement(
          typed("Date,Amount,Text", ...lines),
          SHORT,
          USD,
          TODAY,
        );

      const wider = {
        state: "problems",
        problems: [{ code: "extra_cell", column: 4, rows: [[2, 2]] }],
      };

      expect(
        linesOf(rows("2026-03-02,-2.50,FEE,", "2026-03-03,-1.00,FEE,")),
      ).toHaveLength(2);
      expect(rows("2026-03-02,-2,50,", "2026-03-03,-1.00,FEE")).toEqual(wider);
      expect(rows("2026-03-02,-2,50,FEE", "2026-03-03,-1.00,FEE")).toEqual(
        wider,
      );
      expect(rows("2026-03-02,-2,50,FEE,", "2026-03-03,-1.00,FEE,")).toEqual(
        wider,
      );
    });

    it("asks what stands between the columns when the file does not say", () => {
      expect(readBankColumns(typed("one", "two"), {})).toEqual({
        state: "unreadable",
        problem: "separator_unknown",
      });
    });

    it("refuses bytes that are not text in the chosen letters", () => {
      expect(
        readBankColumns(fileOf(Uint8Array.from([0xff, 0xc3, 0x28])), {}),
      ).toEqual({ state: "unreadable", problem: "encoding_unknown" });
    });

    it.each<[string, string | null, string[], number[]]>([
      ["one masked number", null, ["xx1111", "", "xx1111"], []],
      ["one number written in two ways", null, ["1000-1111", "1000 1111"], []],
      ["one name", null, ["Checking", "CHECKING"], []],
      [
        "one name, with the last digits",
        "4821",
        ["Main 4821", "main-4821"],
        [],
      ],
      ["other last digits", null, ["xx1111", "xx2222"], [3]],
      ["equal last digits", null, ["10001111", "20001111", "10001111"], [3]],
      [
        "the account's last digits twice",
        "4821",
        ["10004821", "20004821"],
        [3],
      ],
      ["another account first", "4821", ["10001111", "10004821"], [2]],
      ["names without a number", null, ["Checking", "Savings"], [3]],
      ["a name for a known number", "4821", ["Checking"], [2]],
    ])(
      "wants one bank account in a file: %s",
      (_case, last4, accounts, rows) => {
        const read = readBankStatement(
          typed(
            "Date,Amount,Text,Account",
            ...accounts.map((account) => `2026-03-02,1,A,${account}`),
          ),
          { ...SHORT, accountColumn: 4 },
          { last4, currency: "usd" },
          TODAY,
        );

        expect(read.state === "problems" ? read.problems : []).toEqual(
          rows.map((row) => ({
            code: "account_differs",
            column: 4,
            rows: [[row, row]],
          })),
        );
        expect(read.state).toBe(rows.length === 0 ? "read" : "problems");
      },
    );
  });

  describe("choices that cannot be", () => {
    it.each<[string, BankReading]>([
      ["one column for two things", { ...SIGNED, referenceColumn: 3 }],
      [
        "one word for both directions",
        {
          ...SIGNED,
          amount: {
            kind: "words",
            column: 4,
            wordsColumn: 1,
            moneyIn: ["Credit"],
            moneyOut: ["credit "],
          },
        },
      ],
    ])("refuses %s", (_, reading) => {
      expect(bankReadingSchema.safeParse(reading).success).toBe(false);
      expect(bankReadingSchema.safeParse(SIGNED).success).toBe(true);
    });
  });

  it.each<[string, string]>([
    ["45.10", "money_in 4510"],
    ["-45.10", "money_out 4510"],
    ["\u221245.1", "money_out 4510"],
    ["45.10-", "money_out 4510"],
    ["(45.10)", "money_out 4510"],
    ["-$45.10", "money_out 4510"],
    ["$-45.10", "money_out 4510"],
    ["+45", "money_in 4500"],
    ["USD 1,234,567.89", "money_in 123456789"],
    ["1 234.50", "money_in 123450"],
    ["1\u00A0234.50", "money_in 123450"],
    ["1'234.50", "money_in 123450"],
    ["45.100", "amount_unreadable"],
    ["45.1000", "money_in 4510"],
    ["0045.10", "money_in 4510"],
    ["-(45.10)", "amount_unreadable"],
    ["--45", "amount_unreadable"],
    ["(-45)", "amount_unreadable"],
    ["12,34.50", "amount_unreadable"],
    ["1,23", "amount_unreadable"],
    ["45.105", "amount_unreadable"],
    ["45.", "amount_unreadable"],
    [".45", "amount_unreadable"],
    ["€45", "amount_unreadable"],
    ["4e5", "amount_unreadable"],
    ["45 CR", "amount_unreadable"],
    ["0.00", "no_money_moved"],
    ["1.500", "amount_unreadable"],
    ["12.5000", "money_in 1250"],
    ["1000000000000.00", "amount_too_large"],
    ["999999999999.99", "money_in 99999999999999"],
  ])("reads the amount %s as %s", (text, expected) => {
    expect(amountOf(text)).toBe(expected);
  });

  it("follows the decimal mark and the currency that were chosen", () => {
    expect(amountOf("1.234,50", { decimalMark: "," })).toBe("money_in 123450");
    expect(amountOf("1.234", { decimalMark: "," })).toBe("money_in 123400");
    expect(amountOf("1.234")).toBe("amount_unreadable");
    expect(amountOf("1,234", {}, "jpy")).toBe("money_in 1234");
    expect(amountOf("12.5", {}, "jpy")).toBe("amount_unreadable");
    expect(amountOf("1.234", {}, "kwd")).toBe("money_in 1234");
  });

  it.each<[string, string, BankReading["decimalMark"], string]>([
    ["1,000", "jpy", ",", "amount_unreadable"],
    ["1,500", "usd", ",", "amount_unreadable"],
    ["1.500", "eur", ".", "amount_unreadable"],
    ["1.000", "jpy", ".", "amount_unreadable"],
    ["1000.00", "jpy", ".", "money_in 1000"],
    ["1,500", "usd", ".", "money_in 150000"],
    ["1.500", "eur", ",", "money_in 150000"],
    ["1.500", "kwd", ".", "money_in 1500"],
  ])(
    "never takes the thousands of %s in %s for a fraction after '%s'",
    (text, currency, decimalMark, expected) => {
      expect(amountOf(text, { decimalMark }, currency)).toBe(expected);
    },
  );

  it.each<[string, BankReading["dateOrder"], string | null]>([
    ["2026-03-02", "ymd", "2026-03-02"],
    ["2026/3/2", "ymd", "2026-03-02"],
    ["20260302", "ymd", "2026-03-02"],
    ["2026-03-02 14:05:09", "ymd", "2026-03-02"],
    ["2026-03-02T14:05", "ymd", "2026-03-02"],
    ["2026-03-02T23:30:00Z", "ymd", null],
    ["2026-03-02T23:30:00+05:00", "ymd", null],
    ["03/02/2026", "mdy", "2026-03-02"],
    ["3/2/26", "mdy", "2026-03-02"],
    ["Mar 2, 2026", "mdy", "2026-03-02"],
    ["03/02/2026", "dmy", "2026-02-03"],
    ["02.03.2026", "dmy", "2026-03-02"],
    ["02-Mar-2026", "dmy", "2026-03-02"],
    ["29/02/2024", "dmy", "2024-02-29"],
    ["29/02/2026", "dmy", null],
    ["13/02/2026", "mdy", null],
    ["2026-03-02", "mdy", null],
    ["03/02/2026", "ymd", null],
    ["0/3/2026", "dmy", null],
    ["45000", "ymd", null],
    ["02 Foo 2026", "dmy", null],
  ])("reads the date %s in the order %s as %s", (text, order, expected) => {
    expect(readBankDate(text, order)).toBe(expected);
  });
});
