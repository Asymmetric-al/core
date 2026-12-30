import { describe, expect, it } from "vitest";

import {
  codeOf,
  firstRowsOf,
  MAIN,
  oneCell,
  profileWith,
  read,
  row,
  rowsOf,
  sheetsOf,
  sheetXml,
  simpleRows,
  text,
  workbook,
} from "./harness";
import type { Fixture } from "./harness";

async function cellOf(cell: string, fixture: Fixture = {}) {
  const [found] = await rowsOf(oneCell(cell, fixture));

  return found && { value: found.cells[0], marks: found.marks };
}

const plain = (value: string) => ({ value, marks: [] });

const STRINGS =
  '<si><t>Zoë 𝒳</t></si><si><r><rPr><b/></rPr><t>Rich </t></r><r><t>text</t></r><rPh sb="0" eb="1"><t>kana</t></rPh><phoneticPr fontId="1"/></si><si/>';

const STYLES =
  '<numFmts count="4"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="[Red]0.00&quot; days&quot;"/><numFmt numFmtId="166" formatCode="[h]:mm"/><numFmt numFmtId="167" formatCode="General"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="167"/><xf numFmtId="22"/></cellXfs>';

const date = (stored: string, reading: string | null, partial = false) => ({
  value: reading ?? stored,
  marks: [{ kind: "date", column: 1, stored, read: reading !== null, partial }],
});

describe("#2087 A8 what a cell means", () => {
  it.each([
    ["an inline string", text("A2", "  +44 0123  "), "  +44 0123  "],
    [
      "a rich inline string",
      '<c r="A2" t="inlineStr"><is><r><t>a</t></r><r><t>b</t></r></is></c>',
      "ab",
    ],
    ["leading zeros", text("A2", "00123"), "00123"],
    [
      "a line break, a separator and a quote",
      text("A2", 'a\nb,"c";d'),
      'a\nb,"c";d',
    ],
    ["a carriage return", text("A2", "a_x000D_b"), "a\rb"],
    ["an escape in small letters", text("A2", "a_x000d_b"), "a\rb"],
    ["an escaped escape", text("A2", "_x005F_x0041_"), "_x0041_"],
    ["half characters that make one", text("A2", "_xD83D__xDE00_"), "😀"],
    [
      "the five entities and numbers",
      text("A2", "&amp;&lt;&gt;&quot;&apos;&#65;&#x1F600;"),
      "&<>\"'A😀",
    ],
    [
      "CDATA",
      '<c r="A2" t="inlineStr"><is><t>a<![CDATA[<b>]]>c</t></is></c>',
      "a<b>c",
    ],
    [
      "a long number",
      '<c r="A2"><v>12345678901234567890.10</v></c>',
      "12345678901234567890.10",
    ],
    [
      "a number as the file has it",
      '<c r="A2"><v>1.23E+17</v></c>',
      "1.23E+17",
    ],
    ["true", '<c r="A2" t="b"><v>1</v></c>', "TRUE"],
    ["false", '<c r="A2" t="b"><v>0</v></c>', "FALSE"],
    ["a written date", '<c r="A2" t="d"><v>2024-01-31</v></c>', "2024-01-31"],
  ])("reads %s", async (_name, cell, value) => {
    await expect(cellOf(cell)).resolves.toEqual(plain(value));
  });

  it("reads shared strings, joins rich text and leaves phonetic text out", async () => {
    const shared = (index: number) => `<c r="A2" t="s"><v>${index}</v></c>`;
    const fixture = { strings: STRINGS };

    await expect(cellOf(shared(0), fixture)).resolves.toEqual(plain("Zoë 𝒳"));
    await expect(cellOf(shared(1), fixture)).resolves.toEqual(
      plain("Rich text"),
    );
    await expect(cellOf(shared(2), fixture)).resolves.toBeUndefined();
    await expect(codeOf(oneCell(shared(3), fixture))).resolves.toBe(
      "workbook_damaged",
    );
    await expect(codeOf(oneCell(shared(0)))).resolves.toBe("workbook_damaged");
  });

  const inline = (content: string) =>
    [
      oneCell(`<c r="A2" t="inlineStr"><is>${content}</is></c>`),
      oneCell('<c r="A2" t="s"><v>0</v></c>', {
        strings: `<si>${content}</si>`,
      }),
    ] as const;

  const runs = (...pieces: readonly string[]) =>
    pieces.map((piece) => `<r><t>${piece}</t></r>`).join("");

  it.each([
    ["an escape over two runs", runs("_x00", "41_"), "_x0041_"],
    ["an escape that would be a null", runs("_x00", "00_"), "_x0000_"],
    ["an escaped escape over two runs", runs("_x005F_x00", "41_"), "_x0041_"],
    ["a whole escape in each run", runs("a_x0041_", "_x0042_b"), "aABb"],
    ["half characters in two runs", runs("_xD83D_", "_xDE00_"), "😀"],
    ["an escape around CDATA", "<t>_x00<![CDATA[41_]]></t>", "A"],
    ["an escape around a comment", "<t>_x00<!--x-->41_</t>", "A"],
  ])("reads %s, inline and shared", async (_name, content, value) => {
    for (const bytes of inline(content)) {
      const [found] = await rowsOf(bytes);

      expect(found?.cells).toEqual([value]);
    }
  });

  it("reads an escape that lies across two blocks of XML", async () => {
    const block = 65_536;
    const values: (string | undefined)[] = [];

    for (const length of [block - 3, block * 2 - 3]) {
      const before = sheetXml({
        rows: `${row(1, text("A1", "H"))}${row(2, text("A2", "@"))}`,
      }).indexOf("@");

      const filler = " ".repeat(length - before);

      const [found] = await rowsOf(
        workbook({
          sheets: [
            {
              rows: `${row(1, text("A1", "H"))}${filler}${row(2, text("A2", "_x0041_"))}`,
            },
          ],
        }),
      );

      values.push(found?.cells[0]);
    }

    expect(values).toEqual(["A", "A"]);
  });

  it("keeps shared strings whole across the pages that hold them", async () => {
    const values = Array.from({ length: 40 }, (_none, index) =>
      `${index}é`.repeat(2000 + index),
    );

    const rows = values
      .map((_value, index) =>
        row(index + 2, `<c r="A${index + 2}" t="s"><v>${index}</v></c>`),
      )
      .join("");

    const found = await rowsOf(
      workbook({
        sheets: [{ rows: row(1, text("A1", "H")) + rows }],
        strings: values.map((value) => `<si><t>${value}</t></si>`).join(""),
      }),
    );

    expect(found.map(({ cells }) => cells[0])).toEqual(values);
  });

  const dated = (style: number, value: string) =>
    `<c r="A2" s="${style}"><v>${value}</v></c>`;

  it.each([
    [1, "45322", "2024-01-31"],
    [2, "45322", "2024-01-31"],
    [6, "45322.75", "2024-01-31T18:00:00"],
    [1, "1", "1900-01-01"],
    [1, "59", "1900-02-28"],
    [1, "60", null],
    [1, "61", "1900-03-01"],
    [1, "36585", "2000-02-29"],
    [1, "2958465", "9999-12-31"],
    [1, "2958466", null],
    [1, "0", null],
    [1, "-1", null],
    [4, "1.5", null],
  ])(
    "gives a date as ISO text and keeps its number, style %i, %s",
    async (style, value, reading) => {
      await expect(
        cellOf(dated(style, value), { styles: STYLES }),
      ).resolves.toEqual(date(value, reading, style === 4));
    },
  );

  it.each([
    ["0", "1904-01-01"],
    ["43860", "2024-01-31"],
    ["60", "1904-03-01"],
    ["-0.0000001", null],
  ])(
    "counts %s from 1904 when the workbook says so",
    async (value, reading) => {
      await expect(
        cellOf(dated(1, value), {
          styles: STYLES,
          properties: '<workbookPr date1904="1"/>',
        }),
      ).resolves.toEqual(date(value, reading));
    },
  );

  it("rounds a 1900 date near day 60 to its neighbour in time without losing it", async () => {
    await expect(
      cellOf(dated(1, "59.999999"), { styles: STYLES }),
    ).resolves.toEqual(date("59.999999", "1900-03-01"));
    await expect(cellOf(dated(1, "60"), { styles: STYLES })).resolves.toEqual(
      date("60", null),
    );
  });

  it.each([
    ["true", "2028-02-01"],
    ["false", "2024-01-31"],
  ])("reads the word date1904=%s", async (value, reading) => {
    await expect(
      cellOf(dated(1, "45322"), {
        styles: STYLES,
        properties: `<workbookPr date1904="${value}"/>`,
      }),
    ).resolves.toEqual(date("45322", reading));
  });

  it("rounds a time to the second", async () => {
    await expect(
      cellOf(dated(6, "45322.7499999999"), { styles: STYLES }),
    ).resolves.toEqual(date("45322.7499999999", "2024-01-31T18:00:00"));
  });

  it("takes the workbook's own code over the built-in one of the same number", async () => {
    const styles = (id: number, code: string) =>
      `<numFmts><numFmt numFmtId="${id}" formatCode="${code}"/></numFmts><cellXfs><xf numFmtId="${id}"/></cellXfs>`;

    await expect(
      cellOf(dated(0, "45322"), { styles: styles(14, "0.00") }),
    ).resolves.toEqual(plain("45322"));
    await expect(
      cellOf(dated(0, "45322"), { styles: styles(4, "yyyy-mm-dd") }),
    ).resolves.toEqual(date("45322", "2024-01-31"));
  });

  it("gives a cell without a style the first one", async () => {
    await expect(
      cellOf('<c r="A2"><v>45322</v></c>', {
        styles: '<cellXfs><xf numFmtId="14"/><xf numFmtId="0"/></cellXfs>',
      }),
    ).resolves.toEqual(date("45322", "2024-01-31"));
  });

  const shownAs = async (format: string, value = "45322") => {
    const code = format.replaceAll('"', "&quot;").replaceAll("<", "&lt;");

    const styles = format.startsWith("id ")
      ? `<cellXfs><xf numFmtId="${format.slice(3)}"/></cellXfs>`
      : `<numFmts><numFmt numFmtId="200" formatCode="${code}"/></numFmts><cellXfs><xf numFmtId="200"/></cellXfs>`;

    return await cellOf(dated(0, value), { styles });
  };

  it.each([
    "id 14",
    "id 15",
    "id 22",
    "id 30",
    "id 31",
    "id 71",
    "id 72",
    "id 77",
    "id 81",
    "m/d/yyyy;@",
    "yyyy-mm-dd;@",
    "[$-409]d-mmm-yy;@",
    "yyyy-mm-dd;;",
    "yyyy-mm-dd;d/m/yyyy",
    '[=0]"";m/d/yyyy',
    "[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy",
    "d/m/yy h:mm AM/PM",
    'ggge"年"m"月"d"日"',
    "yyyy-mm-dd hh:mm:ss",
    "h:mm d/m/yy",
  ])("gives a date that %s shows whole", async (format) => {
    await expect(shownAs(format)).resolves.toEqual(date("45322", "2024-01-31"));
  });

  it.each([
    "id 16",
    "id 17",
    "id 27",
    "id 29",
    "id 34",
    "id 36",
    "id 50",
    "id 58",
    "id 73",
    "id 74",
    "d-mmm",
    "mmm-yy",
    "yyyy",
    "mmmm",
    "dddd",
    "dddd, mmmm yyyy",
    "yyyy-dd hh:mm:ss",
    "m/d/yyyy;m/d",
    "hh:mm:ss;yyyy-mm-dd",
    "yyyy-mm-dd;hh:mm:ss",
    "[h]:mm;yyyy-mm-dd",
    "0;yyyy-mm-dd",
    "#,##0.00;yyyy-mm-dd",
    "General;yyyy-mm-dd",
  ])("says that %s leaves a part of the date out", async (format) => {
    await expect(shownAs(format)).resolves.toEqual(
      date("45322", "2024-01-31", true),
    );
  });

  it.each(["id 18", "id 45", "id 75", "id 80", "h:mm", "[mm]:ss", "mm:ss.0"])(
    "does not read %s as a date",
    async (format) => {
      await expect(shownAs(format, "0.75")).resolves.toEqual(
        date("0.75", null, true),
      );
    },
  );

  const shorter = (value: string, short: string) => ({
    value,
    marks: [{ kind: "precision", column: 1, short }],
  });

  it.each([
    ["19.989999999999998", "19.99"],
    ["4.0999999999999996", "4.1"],
    ["-1101.5999999999999", "-1101.6"],
    ["0.28999999999999998", "0.29"],
    ["1.0999999999999999E-2", "0.011"],
    ["2.9999999999999999E-7", "3e-7"],
  ])("gives %s as it is, with %s beside it", async (value, short) => {
    await expect(cellOf(`<c r="A2"><v>${value}</v></c>`)).resolves.toEqual(
      shorter(value, short),
    );
  });

  it.each([
    "19.99",
    "0.333333333333333",
    "0.33333333333333331",
    "1234567890123456",
    "12345678901234567890.10",
    "1000000000000000000",
    "19.9900000000000000",
    "0.000000000000000000123",
    "1234567890123456e400",
  ])("offers no shorter text for %s", async (value) => {
    await expect(cellOf(`<c r="A2"><v>${value}</v></c>`)).resolves.toEqual(
      plain(value),
    );
  });

  it.each([0, 3, 5])("marks no date for style %i", async (style) => {
    await expect(
      cellOf(dated(style, "45322"), { styles: STYLES }),
    ).resolves.toEqual(plain("45322"));
  });

  it("marks an error", async () => {
    await expect(cellOf('<c r="A2" t="e"><v>#N/A</v></c>')).resolves.toEqual({
      value: "#N/A",
      marks: [{ kind: "error", column: 1 }],
    });
  });

  it.each([
    ["an unknown type", '<c r="A2" t="x"><v>1</v></c>'],
    ["a number that is none", '<c r="A2"><v>12a</v></c>'],
    ["a boolean that is none", '<c r="A2" t="b"><v>2</v></c>'],
    ["two values", '<c r="A2"><v>1</v><v>2</v></c>'],
    ["a space around a number", '<c r="A2"><v>2 </v></c>'],
    ["an inline string of another type", '<c r="A2"><is><t>a</t></is></c>'],
    ["an element inside a value", '<c r="A2"><v>1<x>9</x>3</v></c>'],
    [
      "an element inside a text",
      '<c r="A2" t="inlineStr"><is><t>a<x/>b</t></is></c>',
    ],
    ["a cell of another row", '<c r="A3"><v>1</v></c>'],
    ["a cell twice", '<c r="A2"><v>1</v></c><c r="A2"><v>2</v></c>'],
    ["cells out of order", '<c r="B2"><v>1</v></c><c r="A2"><v>2</v></c>'],
    ["a place that is none", '<c r="2A"><v>1</v></c>'],
  ])("refuses %s", async (_name, cell) => {
    await expect(codeOf(oneCell(cell))).resolves.toBe("workbook_damaged");
  });

  it("refuses a style that the workbook does not have", async () => {
    await expect(
      codeOf(oneCell(dated(99, "1"), { styles: STYLES })),
    ).resolves.toBe("workbook_damaged");
  });

  it.each(["_x0000_", "_xD83D_"])(
    "refuses text that cannot be stored: %s",
    async (value) => {
      await expect(codeOf(oneCell(text("A2", value)))).resolves.toBe(
        "encoding_unknown",
      );
    },
  );
});

describe("#2087 A7 formulas", () => {
  const formula = (saved: string, value: string, content = "SUM(B2:C2)") => ({
    value: `=${content}`,
    marks: [{ kind: "formula", column: 1, saved, value }],
  });

  it.each([
    ["a saved number", '<c r="A2"><f>SUM(B2:C2)</f><v>7</v></c>', "7", "value"],
    [
      "a saved text",
      '<c r="A2" t="str"><f>SUM(B2:C2)</f><v>x_x000D_</v></c>',
      "x\r",
      "value",
    ],
    [
      "a saved error",
      '<c r="A2" t="e"><f>SUM(B2:C2)</f><v>#REF!</v></c>',
      "#REF!",
      "error",
    ],
    [
      "a saved text without characters",
      '<c r="A2" t="str"><f>SUM(B2:C2)</f><v></v></c>',
      "",
      "value",
    ],
    ["no saved value", '<c r="A2"><f>SUM(B2:C2)</f></c>', "", "missing"],
    [
      "an empty saved value",
      '<c r="A2"><f>SUM(B2:C2)</f><v/></c>',
      "",
      "missing",
    ],
  ])(
    "gives the formula itself, and %s only beside it",
    async (_name, cell, value, saved) => {
      await expect(cellOf(cell)).resolves.toEqual(formula(saved, value));
    },
  );

  const calculated = (column: number, value: string, saved = "value") => ({
    kind: "formula",
    column,
    saved,
    value,
  });

  it.each(["array", "dataTable"])(
    "marks every cell in the area of one formula, t=%s",
    async (type) => {
      const bytes = workbook({
        styles: STYLES,
        sheets: [
          {
            rows: [
              row(1, text("A1", "H")),
              row(
                2,
                `<c r="B2"><f t="${type}" ref="B2:C4">X*2</f><v>1</v></c>`,
                '<c r="C2"><v>2</v></c>',
                '<c r="D2"><v>3</v></c>',
              ),
              row(
                3,
                '<c r="A3"><v>4</v></c>',
                '<c r="B3" s="1"><v>45322</v></c>',
                '<c r="C3" t="e"><v>#N/A</v></c>',
              ),
              row(4, '<c r="B4"/>', text("C4", "t")),
              row(5, '<c r="B5"><v>5</v></c>'),
            ].join(""),
          },
        ],
      });

      const reading = await read(bytes);

      expect(reading).toMatchObject({
        text: { formulaCells: 6 },
        rows: [
          {
            cells: ["", "=X*2", "=", "3"],
            marks: [calculated(2, "1"), calculated(3, "2")],
          },
          {
            cells: ["4", "=", "="],
            marks: [
              calculated(2, "2024-01-31"),
              {
                kind: "date",
                column: 2,
                stored: "45322",
                read: true,
                partial: false,
              },
              calculated(3, "#N/A", "error"),
            ],
          },
          {
            cells: ["", "=", "="],
            marks: [calculated(2, "", "missing"), calculated(3, "t")],
          },
          { cells: ["", "5"], marks: [] },
        ],
      });
    },
  );

  it("marks the cells left of the formula that their area belongs to", async () => {
    const [found] = await rowsOf(
      oneCell(
        '<c r="A2"><v>0</v></c><c r="B2"><v>1</v></c><c r="C2"/><c r="D2"><f t="array" ref="B2:D3">X</f><v>3</v></c>',
      ),
    );

    expect(found?.cells).toEqual(["0", "=", "=", "=X"]);
    expect(found?.marks).toEqual([
      calculated(2, "1"),
      calculated(3, "", "missing"),
      calculated(4, "3"),
    ]);
  });

  it("marks every cell that shares a formula", async () => {
    const rows = await rowsOf(
      workbook({
        sheets: [
          {
            rows: `${row(1, text("A1", "H"))}<row><c><f t="shared" ref="A2:A3" si="0">B2*2</f><v>1</v></c></row><row><c><f t="shared" si="0"/><v>2</v></c></row>`,
          },
        ],
      }),
    );

    expect(rows.map(({ cells, marks }) => [cells, marks])).toEqual([
      [["=B2*2"], [calculated(1, "1")]],
      [["="], [calculated(1, "2")]],
    ]);
  });

  it.each([
    ["starts above its formula", "A1:A3"],
    ["ends below the last row", "A2:A1048577"],
    ["does not hold its formula", "B2:B3"],
    ["is no area", "x"],
    ["is not stated", ""],
  ])("refuses an area that %s", async (_name, area) => {
    await expect(
      codeOf(oneCell(`<c r="A2"><f t="array" ref="${area}">X</f><v>1</v></c>`)),
    ).resolves.toBe("workbook_damaged");
  });

  it("marks the digits of a saved value that its format changes", async () => {
    const found = await cellOf('<c r="A2" s="0"><f>A1</f><v>0.5</v></c>', {
      styles: '<cellXfs><xf numFmtId="9"/></cellXfs>',
    });

    expect(found?.marks).toEqual([
      calculated(1, "0.5"),
      { kind: "digits", column: 1 },
    ]);
  });

  it("refuses two areas of formulas that overlap", async () => {
    const second = (area: string) =>
      workbook({
        sheets: [
          {
            rows:
              row(1, text("A1", "H")) +
              row(2, '<c r="A2"><f t="array" ref="A2:B4">X</f><v>1</v></c>') +
              row(4, `<c r="C4"><f t="array" ref="${area}">X</f><v>1</v></c>`),
          },
        ],
      });

    await expect(codeOf(second("C4:D4"))).resolves.toBe("read");
    await expect(codeOf(second("B4:C4"))).resolves.toBe("workbook_damaged");
  });

  it("counts the formulas of the chosen sheet", async () => {
    const formulas = (count: number) =>
      row(1, text("A1", "Sum")) +
      Array.from({ length: count }, (_none, index) =>
        row(index + 2, `<c><f>B${index}</f><v>1</v></c><c><v>2</v></c>`),
      ).join("");

    const bytes = workbook({
      sheets: [{ rows: formulas(3) }, { rows: formulas(5) }],
    });

    await expect(read(bytes)).resolves.toMatchObject({
      text: { formulaCells: 3 },
    });
    await expect(
      read(bytes, profileWith(), { sheet: 2 }),
    ).resolves.toMatchObject({
      text: { formulaCells: 5 },
    });
    await expect(
      read(workbook({ sheets: [{ rows: simpleRows }] })),
    ).resolves.toMatchObject({
      text: { formulaCells: 0 },
    });
  });

  it("never drops a row or a column that holds only formulas without a value", async () => {
    const reading = await read(oneCell('<c r="A2"><f>B2</f></c>'));

    expect(reading).toMatchObject({
      code: "read",
      text: { rowCount: 1, columns: [{ ordinal: 1, empty: false }] },
    });
  });

  it("gives the saved value of a formula with a date style as a date", async () => {
    await expect(
      cellOf('<c r="A2" s="1"><f>TODAY()</f><v>45322</v></c>', {
        styles: STYLES,
      }),
    ).resolves.toEqual({
      value: "=TODAY()",
      marks: [
        calculated(1, "2024-01-31"),
        ...date("45322", "2024-01-31").marks,
      ],
    });
  });

  it("says that a calculated time is one that it does not read", async () => {
    await expect(
      cellOf('<c r="A2" s="4"><f>B2-A2</f><v>0.75</v></c>', { styles: STYLES }),
    ).resolves.toEqual({
      value: "=B2-A2",
      marks: [calculated(1, "0.75"), ...date("0.75", null, true).marks],
    });
  });

  it("does not mark a formula cell as a partial date or padded number", async () => {
    const partialStyles =
      '<numFmts count="2"><numFmt numFmtId="170" formatCode="mmm yyyy"/><numFmt numFmtId="171" formatCode="00000"/></numFmts><cellXfs><xf/><xf numFmtId="170"/><xf numFmtId="171"/></cellXfs>';

    const [found] = await rowsOf(
      oneCell(
        '<c r="A2" s="1"><f>TODAY()</f><v>45352</v></c><c r="B2" s="2"><v>+123</v></c>',
        { styles: partialStyles },
      ),
    );

    expect(found?.partialDates).toBeUndefined();
    expect(found?.paddedColumns).toEqual([2]);
  });

  it("keeps leading-zero padding on conditional formats with a text section and explicit plus signs", async () => {
    const styles =
      '<numFmts count="2"><numFmt numFmtId="170" formatCode="[&lt;=99999]00000;00000-0000;@"/><numFmt numFmtId="171" formatCode="00000"/></numFmts><cellXfs><xf/><xf numFmtId="170"/><xf numFmtId="171"/></cellXfs>';

    const [found] = await rowsOf(
      oneCell(
        '<c r="A2" s="1"><v>100000</v></c><c r="B2" s="2"><v>+1234</v></c><c r="C2" s="2"><v>+12345</v></c>',
        { styles },
      ),
    );

    expect(found?.paddedColumns).toEqual([1, 2]);
  });
});

describe("#2087 digits that a person sees otherwise", () => {
  const formattedRow = async (format: string, value: string) => {
    const code = format
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("<", "&lt;");

    const styles = format.startsWith("id ")
      ? `<cellXfs><xf numFmtId="${format.slice(3)}"/></cellXfs>`
      : `<numFmts><numFmt numFmtId="200" formatCode="${code}"/></numFmts><cellXfs><xf numFmtId="200"/></cellXfs>`;

    const [found] = await rowsOf(
      oneCell(`<c r="A2" s="0"><v>${value}</v></c>`, { styles }),
    );

    expect(found?.cells).toEqual([value]);

    return found;
  };

  const formatted = async (format: string, value: string) =>
    (await formattedRow(format, value))?.marks;

  it.each([
    ["[<=99999]00000;00000-0000", "1234", [1]],
    ["[<=99999]00000;00000-0000", "12345", []],
    ["[<=99999]00000;00000-0000", "99999", []],
    ["[<=99999]00000;00000-0000", "100000", [1]],
    ["[<=99999]00000;00000-0000", "123456789", []],
    ["[<10000]00000;0", "1234", [1]],
    ["[Red][>=10000]000000;[Blue][>0]00000;0;@", "5", [1]],
    ["[Red][>=10000]000000;[Blue][>0]00000;0;@", "0", []],
    ["[=0]000;0", "0", [1]],
    ["[<>0]000;0", "0", []],
    ["[<>0]000;0", "2", [1]],
    ['"[<5];"00000;0', "1234", [1]],
    ["[Red][>0]00000;[Blue]00000", "0", [1]],
    ["[>9999]00000;0", "1234", []],
    ["[>9999]00000", "1234", []],
    ["[>1.5]00000;0", "1", []],
    ["[>1.5]00000;00000", "1", [1]],
    ["[>=10000]0;[>1.5]00000;00000", "1234", [1]],
    ["[>=10000]0;[>1.5]00000;00000", "12345", []],
    ["[>=10000]0;[>1.5]00000;0", "1234", []],
    ["[>1.5]00000;[>=10000]0;00000", "1234", [1]],
    ["[>1.5]00000;[<10000]00000;0", "1234", [1]],
    ["[>1.5]0;[<10000]00000;00000", "1234", []],
    ["[>1.5]00000;[>=10000]00000", "1234", []],
    ["[>9999]00000;[<10]000", "1234", []],
    ["[<10]000%;0", "2", []],
  ] as const)(
    "reports only definite padding for %s on %s",
    async (format, value, expected) => {
      const found = await formattedRow(format, value);

      expect(found?.paddedColumns ?? []).toEqual(expected);
    },
  );

  it.each([
    ["00000", "2134"],
    ["00000", "-2134"],
    ["00.00", "5"],
    ["000-00-0000", "123456789"],
    ["[<=9999999]###-####;(###) ###-####", "5551234"],
    ['0"."00', "555"],
    ["0\\-000", "1234"],
    ["0%", "0.5"],
    ["0.00%", "0.5"],
    ["# ?/?", "0.5"],
    ["# ?/2", "0.5"],
    ["# ??/16", "0.5"],
    ["0\\,00", "500"],
    ["id 9", "0.07"],
    ["id 10", "0.5"],
    ["id 12", "0.5"],
    ["id 13", "0.5"],
  ])("marks %s on %s", async (format, value) => {
    await expect(formatted(format, value)).resolves.toEqual([
      { kind: "digits", column: 1 },
    ]);
  });

  it.each([
    ["00000", "12345"],
    ["0", "5"],
    ["0.00", "5"],
    ["#,##0.00", "1234.5"],
    ['"$"#,##0.00', "1234.5"],
    ["[$€-407] #,##0.00;[Red]-[$€-407] #,##0.00", "-1234.5"],
    ["#\\ ##0.00", "1234.5"],
    ["[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0", "500"],
    ['_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)', "1234.5"],
    ['0" kg"', "5"],
    ["0.00E+00", "12345"],
    ["General;[Red]-General", "5"],
    ["@", "5"],
    ['0"100%"', "5"],
    ["id 4", "5"],
    ["id 44", "5"],
    ["id 11", "5"],
  ])("does not mark %s on %s", async (format, value) => {
    await expect(formatted(format, value)).resolves.toEqual([]);
  });
});

describe("#2087 rows and columns", () => {
  it("keeps the row and the column of every cell, with or without a reference", async () => {
    const rows = await rowsOf(
      workbook({
        sheets: [
          {
            rows: `${row(3, text("A3", "a"), text("D3", "d"))}<row/><row><c/><c t="inlineStr"><is><t>b</t></is></c></row>${row(9, text("C9", "c"))}`,
          },
        ],
      }),
      profileWith(),
      { headerRow: 3 },
    );

    expect(rows).toEqual([
      { ordinal: 5, cells: ["", "b"], malformedColumns: [], marks: [] },
      { ordinal: 9, cells: ["", "", "c"], malformedColumns: [], marks: [] },
    ]);
  });

  it("gives the columns, the rows and the sheet at the end, as a text file does", async () => {
    const bytes = workbook({
      sheets: [
        {
          name: "People",
          rows:
            row(1, text("A1", "Title")) +
            row(4, text("A4", "Name"), text("B4", "Email")) +
            row(5, text("A5", "Ada")) +
            row(6, text("A6", " ")),
        },
      ],
    });

    const profile = profileWith();

    await expect(read(bytes, profile, { headerRow: 4 })).resolves.toMatchObject(
      {
        rows: [{ ordinal: 5, cells: ["Ada"] }],
        text: {
          parserVersion: "xlsx-1",
          format: "xlsx",
          sheet: { ordinal: 1, name: "People" },
          sourceRef: "ref",
          sourceDigest: "digest",
          headerRow: 4,
          target: profile,
          columns: [
            { ordinal: 1, header: "Name", empty: false },
            { ordinal: 2, header: "Email", empty: true },
          ],
          rowCount: 1,
        },
      },
    );
    await expect(codeOf(bytes, profile, { headerRow: 3 })).resolves.toBe(
      "columns_unresolved",
    );
    await expect(codeOf(bytes, profile, { headerRow: 6 })).resolves.toBe(
      "columns_unresolved",
    );
    await expect(codeOf(bytes, profile, { headerRow: 9 })).resolves.toBe(
      "columns_unresolved",
    );
  });

  it("keeps only the first value of merged cells", async () => {
    const merged = (ranges: string) =>
      workbook({
        sheets: [
          {
            rows:
              row(1, text("A1", "H1"), text("B1", "H2"), text("C1", "H3")) +
              row(2, text("A2", "a"), text("B2", "hidden"), text("C2", "c")) +
              row(
                3,
                text("A3", "hidden"),
                text("B3", "hidden"),
                text("C3", "d"),
              ),
            after: `<mergeCells>${ranges}</mergeCells>`,
          },
        ],
      });

    const rows = await rowsOf(merged('<mergeCell ref="A2:B3"/>'));

    expect(rows.map(({ cells }) => cells)).toEqual([
      ["a", "", "c"],
      ["", "", "d"],
    ]);
    await expect(
      codeOf(merged('<mergeCell ref="A2:B3"/><mergeCell ref="B3:C3"/>')),
    ).resolves.toBe("workbook_damaged");
  });

  it("keeps merged areas beside and below each other apart", async () => {
    const line = (at: number) =>
      row(
        at,
        ...["A", "B", "C", "D"].map((name) => text(`${name}${at}`, name)),
      );

    const rows = await rowsOf(
      workbook({
        sheets: [
          {
            rows: [1, 2, 3, 4, 5].map((at) => line(at)).join(""),
            after:
              '<mergeCells><mergeCell ref="B4:D4"/><mergeCell ref="C2:D3"/><mergeCell ref="A2:A4"/></mergeCells>',
          },
        ],
      }),
    );

    expect(rows.map(({ cells }) => cells)).toEqual([
      ["A", "B", "C"],
      ["", "B"],
      ["", "B"],
      ["A", "B", "C", "D"],
    ]);
  });

  it("refuses a second table in one sheet", async () => {
    await expect(
      codeOf(
        workbook({
          sheets: [
            {
              rows: simpleRows,
              after: `<sheetData>${row(3, text("A3", "second"))}</sheetData>`,
            },
          ],
        }),
      ),
    ).resolves.toBe("workbook_damaged");
  });

  it("finds merged cells when every mention lies across two chunks", async () => {
    const chunk = 524_288;
    let xml = `<worksheet xmlns="${MAIN}"><sheetData>${row(1, text("A1", "H"))}${row(2, text("A2", "x"), text("B2", "hidden"))}</sheetData>`;

    for (const [index, tag] of [
      "<mergeCells>",
      '<mergeCell ref="A2:B2"/>',
      "</mergeCells>",
    ].entries()) {
      const start = chunk * (index + 1) - 5 - (tag.startsWith("</") ? 1 : 0);

      const comments = "<!--x-->".repeat(Math.floor((start - xml.length) / 8));

      xml += comments;
      xml += " ".repeat(start - xml.length) + tag;
    }

    const [found] = await rowsOf(
      workbook({ sheets: [{ xml: `${xml}</worksheet>` }] }),
    );

    expect(found?.cells).toEqual(["x"]);
  });

  it("finds merged cells wherever the word lies in the sheet", async () => {
    const filled = (length: number) =>
      "<a/>".repeat(Math.floor(length / 4)) + " ".repeat(length % 4);

    const block = 524_288;

    for (let before = block - 14; before < block + 2; before += 1) {
      const rows =
        row(1, text("A1", "H")) + row(2, text("A2", "a"), text("B2", "hidden"));

      const start = sheetXml({ rows }).indexOf("</worksheet>");

      const [found] = await rowsOf(
        workbook({
          sheets: [
            {
              rows,
              after: `${filled(before - start)}<mergeCells><mergeCell ref="A2:B2"/></mergeCells>`,
            },
          ],
        }),
      );

      expect(found?.cells, `after ${before} characters`).toEqual(["a"]);
    }
  });

  it("does not look at cells outside the table of the sheet", async () => {
    const bytes = workbook({
      sheets: [
        {
          rows: simpleRows,
          after: `<extLst><c r="A1"/><x:row xmlns:x="urn:other"><x:c/></x:row><sheetData><row r="1"><c r="A1"/></row></sheetData></extLst>`,
        },
      ],
    });

    await expect(
      rowsOf(bytes, profileWith({ maxSlots: 4 })),
    ).resolves.toHaveLength(1);
  });

  it("reads names with a prefix, and only from the right namespace", async () => {
    const sheet = (namespace: string) =>
      workbook({
        sheets: [
          {
            xml: `<x:worksheet xmlns:x="${namespace}"><x:sheetData><x:row><x:c><x:v>1</x:v></x:c></x:row><x:row><x:c><x:v>2</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
          },
        ],
      });

    await expect(rowsOf(sheet(MAIN))).resolves.toMatchObject([
      { cells: ["2"] },
    ]);
    await expect(codeOf(sheet("urn:other"))).resolves.toBe("workbook_damaged");
  });
});

describe("#2087 sheets", () => {
  const several = workbook({
    sheets: [
      { name: "People &amp; gifts", rows: simpleRows },
      { name: "Chart", kind: "chartsheet", xml: "<not a sheet" },
      {
        name: "Old",
        state: "hidden",
        rows: row(1, text("A1", "h")) + row(2, text("A2", "old")),
      },
      { name: "Secret", state: "veryHidden" },
    ],
  });

  it("lists them before one is chosen", async () => {
    await expect(sheetsOf(several)).resolves.toEqual({
      ok: true,
      value: {
        sheets: [
          {
            ordinal: 1,
            name: "People & gifts",
            visibility: "visible",
            selectable: true,
          },
          {
            ordinal: 2,
            name: "Chart",
            visibility: "visible",
            selectable: false,
          },
          { ordinal: 3, name: "Old", visibility: "hidden", selectable: true },
          {
            ordinal: 4,
            name: "Secret",
            visibility: "very_hidden",
            selectable: true,
          },
        ],
        ignored: [],
      },
    });
  });

  it("reads the chosen sheet only", async () => {
    const [found] = await rowsOf(several, profileWith(), { sheet: 3 });

    expect(found?.cells).toEqual(["old"]);
  });

  it.each([0, 2, 5])("refuses sheet %i", async (sheet) => {
    await expect(codeOf(several, profileWith(), { sheet })).resolves.toBe(
      "sheet_unknown",
    );
    await expect(firstRowsOf(several, profileWith(), sheet)).resolves.toEqual({
      ok: false,
      code: "sheet_unknown",
    });
  });

  it("gives the first ten rows that hold something", async () => {
    const rows = Array.from({ length: 30 }, (_none, index) =>
      row(index + 1, text(`A${index + 1}`, index % 2 === 0 ? " " : `${index}`)),
    ).join("");

    const first = await firstRowsOf(workbook({ sheets: [{ rows }] }));

    expect(first.ok && first.value.map(({ ordinal }) => ordinal)).toEqual([
      2, 4, 6, 8, 10, 12, 14, 16, 18, 20,
    ]);
  });
});

describe("#2087 A5 what is left alone", () => {
  it("names what it ignores and still reads the rows", async () => {
    const type = (path: string, contentType: string) =>
      `<Override PartName="/${path}" ContentType="${contentType}"/>`;

    const sheet = "application/vnd.openxmlformats-officedocument.spreadsheetml";

    const parts = [
      ["xl/externalLinks/externalLink1.xml", `${sheet}.externalLink+xml`],
      ["xl/connections.xml", `${sheet}.connections+xml`],
      ["xl/queryTables/queryTable1.xml", `${sheet}.queryTable+xml`],
      ["xl/pivotTables/pivotTable1.xml", `${sheet}.pivotTable+xml`],
      ["xl/embeddings/book.xlsx", `${sheet}.sheet`],
      ["xl/activeX/activeX1.xml", "application/vnd.ms-office.activeX+xml"],
      ["xl/media/image1.png", "image/png"],
    ] as const;

    const bytes = workbook({
      sheets: [
        {
          rows: `${row(1, text("A1", "H"))}${row(2, '<c r="A2" t="str"><f>HYPERLINK("https://example.org")</f><v>x</v></c>')}`,
        },
      ],
      types: parts
        .map(([path, contentType]) => type(path, contentType))
        .join(""),
      relations:
        '<Relationship Id="out" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath" Target="https://example.org/book.xlsx" TargetMode="External"/>',
      added: parts.map(([path]) => ({ path, content: "<!DOCTYPE broken" })),
    });

    await expect(sheetsOf(bytes)).resolves.toMatchObject({
      value: {
        ignored: [
          "active_x",
          "connections",
          "embedded_objects",
          "external_links",
          "pictures",
          "pivot_tables",
          "query_tables",
        ],
      },
    });
    await expect(rowsOf(bytes)).resolves.toHaveLength(1);
  });
});
