import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { WorkbookWriteError, writeWorkbook } from "@asym/lib/xlsx";
import type { WorkbookPosition } from "@asym/lib/xlsx";

import { zipArchive } from "../../../../packages/lib/xlsx/zip";
import {
  FIRST_SHEET,
  LAST_ROW,
  LONGEST_CELL,
  MAIN,
  attributesOf,
  childNames,
  collect,
  collectUntilFailure,
  elements,
  inspect,
  inspectPackage,
  sheet,
  write,
} from "./harness";

const PLAIN = [
  "00123",
  "12345678901234567890",
  "1.23E+05",
  "2027-03-01",
  "03/04/2019",
  "02134",
  "TRUE",
  "'quoted",
  " leading and trailing ",
];

const TRIGGERS = [
  "-25.00",
  "+1 555 0100",
  "=SUM(A1:A2)",
  "@home",
  " =x",
  "\u00A0=x",
  "\tindented",
  "\rreturn",
  "\nfeed",
];

const failure = (code: string, position: WorkbookPosition) => ({
  name: "WorkbookWriteError",
  code,
  ...position,
});

async function* rowsOf(count: number, row: readonly string[] = []) {
  for (let index = 0; index < count; index += 1) {
    yield row;
  }
}

function watchedRows(count: number, row: readonly string[]) {
  const seen = { asked: 0, closed: 0 };

  async function* rows() {
    try {
      while (seen.asked < count) {
        seen.asked += 1;
        yield row;
      }
    } finally {
      seen.closed += 1;
    }
  }

  return { rows: rows(), seen };
}

describe("#2550 cells", () => {
  it.each(PLAIN)("writes %j as an unmarked text cell", async (value) => {
    const cells = (await write(sheet(["ID"], [[value]]))).cells();

    expect(cells.get("A2")).toEqual({
      type: "inlineStr",
      numberFormat: "49",
      quotePrefix: false,
      stored: value,
      value,
    });
  });

  it.each(TRIGGERS)(
    "marks %j with quotePrefix and adds nothing",
    async (value) => {
      const cells = (await write(sheet(["ID"], [[value]]))).cells();

      expect(cells.get("A2")).toEqual({
        type: "inlineStr",
        numberFormat: "49",
        quotePrefix: true,
        stored: value.replace("\r", "_x000D_"),
        value,
      });
    },
  );

  it("writes the header row the same way", async () => {
    const cells = (await write(sheet(["Postal code", "=Total", ""]))).cells();

    expect([...cells.keys()]).toEqual(["A1", "B1"]);
    expect(cells.get("A1")).toMatchObject({
      type: "inlineStr",
      numberFormat: "49",
      quotePrefix: false,
      value: "Postal code",
    });
    expect(cells.get("B1")).toMatchObject({
      type: "inlineStr",
      numberFormat: "49",
      quotePrefix: true,
      stored: "=Total",
    });
  });

  it("leaves blank values out, so they stay blank and keep the row numbers", async () => {
    const cells = (
      await write(sheet(["A", "B", "C"], [["", "b"], [], ["a", "", "c"]]))
    ).cells();

    expect([...cells.keys()]).toEqual(["A1", "B1", "C1", "B2", "A4", "C4"]);
  });

  it("names columns past Z and ZZ", async () => {
    const headers = Array.from({ length: 703 }, (_, index) => `H${index + 1}`);
    const cells = (await write(sheet(headers))).cells();

    expect(cells.get("Z1")?.value).toBe("H26");
    expect(cells.get("AA1")?.value).toBe("H27");
    expect(cells.get("ZZ1")?.value).toBe("H702");
    expect(cells.get("AAA1")?.value).toBe("H703");
  });
});

describe("#2550 exact values", () => {
  it.each([
    ["4-byte characters", "\u{1F54A}\u{20BB7}", "\u{1F54A}\u{20BB7}"],
    ["a combining mark", "e\u0301 \u00E9", "e\u0301 \u00E9"],
    ["right-to-left text", "\u05E9\u05DC\u05D5\u05DD \u200F1", undefined],
    ["quotes", `"a" 'b'`, undefined],
    ["markup characters", "<b>&amp;</b> ]]>", undefined],
    ["a line feed and a tab", "a\nb\tc", undefined],
    ["spaces and line ends around", "  a \n ", undefined],
    ["a no-break space and a byte order mark", "\u00A0a\uFEFF", undefined],
    ["C1 controls", "a\u0085\u009F", undefined],
    ["carriage returns", "a\r\nb\rc", "a_x000D_\nb_x000D_c"],
    [
      "controls XML cannot hold",
      "\u0000\u0001\u000B\u001F\uFFFE\uFFFF",
      "_x0000__x0001__x000B__x001F__xFFFE__xFFFF_",
    ],
    ["an escape look-alike", "_x000D_", "_x005F_x000D_"],
    ["a lower-case look-alike", "_x00e9_", "_x005F_x00e9_"],
    ["an escaped escape", "_x005F_x000D_", "_x005F_x005F_x005F_x000D_"],
    ["chained look-alikes", "_x0041_x0042_", "_x005F_x0041_x005F_x0042_"],
    ["a look-alike closed by an escape", "_x0041\r", "_x005F_x0041_x000D_"],
    ["near look-alikes", "_x41_ _X0041_ _x0041 __", undefined],
  ])("keeps %s", async (_name, value, stored) => {
    const cells = (await write(sheet([value], [[value]]))).cells();

    expect(cells.get("A2")).toMatchObject({ stored: stored ?? value, value });
    expect(cells.get("A1")).toMatchObject({ stored: stored ?? value, value });
  });

  it.each(["a\uD83D", "\uDD4Ab", "\uDD4A\uD83D"])(
    "refuses a half character in %j",
    async (value) => {
      const { error } = await collectUntilFailure(
        writeWorkbook([sheet(["A", "B"], [["a"], ["a", value]])]),
      );

      expect(error).toMatchObject(
        failure("text_not_storable", { sheet: 1, row: 3, column: 2 }),
      );
    },
  );
});

describe("#2550 columns", () => {
  it.each([
    ["an empty template", []],
    ["a filled sheet", [["1", "2", "3"]]],
  ])("gives every column of %s the text format", async (_name, rows) => {
    const workbook = await write({
      name: "People",
      columns: [
        { header: "ID" },
        { header: "Date", width: 12.5 },
        { header: "" },
      ],
      rows,
    });

    const formats = [
      ...elements(workbook.part("xl/styles.xml"), "cellXfs"),
    ].flatMap((list) =>
      [...list.children].map((format) => attributesOf(format)),
    );

    const columns = elements(workbook.part(FIRST_SHEET), "col").map((column) =>
      attributesOf(column),
    );

    expect(columns).toMatchObject([
      { min: "1", max: "1" },
      { min: "2", max: "2", width: "12.5", customWidth: "1" },
      { min: "3", max: "3" },
    ]);

    for (const column of columns) {
      expect(formats[Number(column.style)]).toMatchObject({
        numFmtId: "49",
        applyNumberFormat: "1",
      });
    }

    for (const row of elements(workbook.part(FIRST_SHEET), "row")) {
      expect(Object.keys(attributesOf(row))).toEqual(["r"]);
    }
  });

  it.each([0, -1, 256, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses the width %d",
    (width) => {
      expect(() =>
        writeWorkbook([
          { name: "A", columns: [{ header: "a", width }], rows: [] },
        ]),
      ).toThrow(TypeError);
    },
  );
});

describe("#2550 limits", () => {
  it("writes the longest cell whole and refuses one character more", async () => {
    const longest = `${"\u{1F54A}".repeat(16_383)}=`;

    expect(longest).toHaveLength(LONGEST_CELL);
    expect(
      (await write(sheet(["A"], [[longest]]))).cells().get("A2")?.value,
    ).toBe(longest);

    const { bytes, error } = await collectUntilFailure(
      writeWorkbook([
        sheet(["A"]),
        sheet(
          ["A", "B"],
          [
            ["a", "b"],
            ["a", `${longest}x`],
          ],
          "Second",
        ),
      ]),
    );

    expect(error).toBeInstanceOf(WorkbookWriteError);
    expect(error).toMatchObject(
      failure("cell_too_long", { sheet: 2, row: 3, column: 2 }),
    );
    expect(String(error)).not.toContain("=x");
    expect(() => inspectPackage(bytes)).toThrow("No end of central directory");
  });

  it("refuses a header that is too long before any byte", () => {
    expect(() =>
      writeWorkbook([sheet(["a", "b".repeat(LONGEST_CELL + 1)])]),
    ).toThrow(
      expect.objectContaining(
        failure("cell_too_long", { sheet: 1, row: 1, column: 2 }),
      ),
    );
  });

  it("writes the last row of a sheet and refuses the row after it", async () => {
    async function* full() {
      yield* rowsOf(LAST_ROW - 2);
      yield ["last"];
    }

    const cells = (await write(sheet(["A"], full()))).cells();

    expect(cells.get(`A${LAST_ROW}`)?.value).toBe("last");

    const { bytes, error } = await collectUntilFailure(
      writeWorkbook([sheet(["A"], rowsOf(LAST_ROW))]),
    );

    expect(error).toMatchObject(
      failure("rows_exceeded", { sheet: 1, row: LAST_ROW + 1 }),
    );
    expect(() => inspectPackage(bytes)).toThrow("No end of central directory");
  });

  it("writes 16,384 columns and refuses one more", async () => {
    const headers = Array.from({ length: 16_384 }, () => "h");

    expect((await write(sheet(headers))).cells().has("XFD1")).toBe(true);
    expect(() => writeWorkbook([sheet([...headers, "h"])])).toThrow(
      expect.objectContaining(failure("columns_exceeded", { sheet: 1 })),
    );
  });

  it("refuses a row that is wider than the header row", async () => {
    const { error } = await collectUntilFailure(
      writeWorkbook([sheet(["A"], [["a", "b"]])]),
    );

    expect(error).toMatchObject(
      failure("columns_exceeded", { sheet: 1, row: 2 }),
    );
  });

  it.each([
    "",
    " ",
    "a".repeat(32),
    "a/b",
    String.raw`a\b`,
    "a?",
    "a*",
    "a:b",
    "[a",
    "a]",
    "'a",
    "a'",
    "History",
    "history",
    "a\nb",
    "a\uD83D",
    "a\uFFFE",
  ])("refuses the sheet name %j", (name) => {
    expect(() => writeWorkbook([sheet(["A"]), sheet(["A"], [], name)])).toThrow(
      expect.objectContaining(failure("sheet_name_refused", { sheet: 2 })),
    );
  });

  it("refuses two sheets with one name, whatever the case", () => {
    expect(() =>
      writeWorkbook([sheet(["A"], [], "People"), sheet(["A"], [], "PEOPLE")]),
    ).toThrow(
      expect.objectContaining(failure("sheet_name_repeated", { sheet: 2 })),
    );
  });

  it("refuses a workbook without sheets and a sheet without columns", () => {
    expect(() => writeWorkbook([])).toThrow(TypeError);
    expect(() => writeWorkbook([sheet([])])).toThrow(TypeError);
  });

  it("refuses to pass the size the ZIP format can state", async () => {
    const entries = () => [{ path: "a", chunks: ["a".repeat(500)] }];
    const whole = await collect(zipArchive(entries()));

    await expect(collect(zipArchive(entries(), 500))).resolves.toEqual(whole);

    const packed = await collectUntilFailure(zipArchive(entries(), 499));

    expect(packed.error).toMatchObject(failure("workbook_too_large", {}));
    expect(() => inspectPackage(packed.bytes)).toThrow(
      "No end of central directory",
    );

    const many = () =>
      Array.from({ length: 9 }, (_, index) => ({
        path: String(index),
        chunks: ["a"],
      }));

    const size = (await collect(zipArchive(many()))).length;

    await expect(collect(zipArchive(many(), size))).resolves.toHaveLength(size);

    const total = await collectUntilFailure(zipArchive(many(), size - 1));

    expect(total.error).toMatchObject(failure("workbook_too_large", {}));
    expect(() => inspectPackage(total.bytes)).toThrow(
      "No end of central directory",
    );
  });
});

describe("#2550 number of parts", () => {
  const parts = (length: number) =>
    zipArchive(Array.from({ length }, () => ({ path: "a", chunks: ["a"] })));

  it("refuses more parts than plain ZIP can count, before any byte", async () => {
    const allowed = parts(65_534);

    await expect(allowed.next()).resolves.toMatchObject({ done: false });
    await allowed.return();

    const refused = await collectUntilFailure(parts(65_535));

    expect(refused.error).toMatchObject(failure("workbook_too_large", {}));
    expect(refused.bytes).toHaveLength(0);
  });
});

describe("#2550 streaming", () => {
  const row = ["00123", "Synthetic person", "2027-03-01"];

  it("asks for rows only when the reader takes bytes, and holds no more later on", async () => {
    const { rows, seen } = watchedRows(100_000, row);
    const reader = writeWorkbook([sheet(["A", "B", "C"], rows)]).getReader();
    const askedPerRead: number[] = [];
    let before = 0;

    for (
      let read = await reader.read();
      !read.done;
      read = await reader.read()
    ) {
      askedPerRead.push(seen.asked - before);
      before = seen.asked;
    }

    const busy = askedPerRead.filter((asked) => asked > 0);

    expect(seen).toEqual({ asked: 100_000, closed: 1 });
    expect(busy.length).toBeGreaterThan(50);
    expect(Math.max(...busy)).toBeLessThan(2000);
    expect(Math.max(...busy.slice(-10))).toBeLessThanOrEqual(
      Math.max(...busy.slice(0, 10)),
    );
  });

  it("sends long rows in pieces, the header row too, and stores them whole", async () => {
    const values = Array.from({ length: 60 }, (_, index) =>
      createHash("shake256", { outputLength: 16_000 })
        .update(String(index))
        .digest("hex"),
    );

    const sizes: number[] = [];
    const parts: Uint8Array[] = [];

    for await (const part of writeWorkbook([
      sheet(values, [values.toReversed()]),
    ])) {
      sizes.push(part.length);
      parts.push(part);
    }

    const cells = inspect(Buffer.concat(parts)).cells();

    expect(Math.max(...sizes)).toBeLessThan(200_000);
    expect([...cells.values()].map(({ value }) => value)).toEqual([
      ...values,
      ...values.toReversed(),
    ]);
  });

  it("asks for nothing while nobody reads", async () => {
    const { rows, seen } = watchedRows(100_000, row);
    const reader = writeWorkbook([sheet(["A", "B", "C"], rows)]).getReader();

    const idle = () =>
      new Promise((resolve) => {
        setTimeout(resolve, 50);
      });

    await idle();
    expect(seen.asked).toBe(0);

    while (seen.asked === 0) {
      await reader.read();
    }

    const { asked } = seen;

    await idle();
    expect(seen.asked).toBe(asked);
    await reader.cancel();
  });

  it("ends the source when the reader stops", async () => {
    const { rows, seen } = watchedRows(100_000, row);
    const reader = writeWorkbook([sheet(["A", "B", "C"], rows)]).getReader();

    while (seen.asked === 0) {
      await reader.read();
    }

    const { asked } = seen;

    await reader.cancel();
    expect(seen).toEqual({ asked, closed: 1 });
  });

  it("asks a slow source for no further row after the reader stopped", async () => {
    const waiting = Promise.withResolvers<undefined>();
    const asked = Promise.withResolvers<undefined>();
    const seen = { rows: 0, closed: false };

    async function* rows() {
      try {
        asked.resolve(undefined);
        await waiting.promise;

        for (;;) {
          seen.rows += 1;
          yield row;
        }
      } finally {
        seen.closed = true;
      }
    }

    const reader = writeWorkbook([sheet(["A", "B", "C"], rows())]).getReader();

    const reading = (async () => {
      for (let read = await reader.read(); !read.done;) {
        read = await reader.read();
      }
    })();

    await asked.promise;

    const cancelled = reader.cancel();

    waiting.resolve(undefined);
    await Promise.all([cancelled, reading]);
    expect(seen).toEqual({ rows: 1, closed: true });
  });

  it("passes the source's own error on and never finishes the file", async () => {
    const lost = new Error("The rows stopped");

    async function* rows() {
      yield* rowsOf(5000, row);
      throw lost;
    }

    const { bytes, error } = await collectUntilFailure(
      writeWorkbook([sheet(["A", "B", "C"], rows())]),
    );

    expect(error).toBe(lost);
    expect(bytes.length).toBeGreaterThan(0);
    expect(() => inspectPackage(bytes)).toThrow("No end of central directory");
  });

  it("closes the source when a value is refused", async () => {
    const { rows, seen } = watchedRows(10, ["a".repeat(LONGEST_CELL + 1)]);

    await collectUntilFailure(writeWorkbook([sheet(["A"], rows)]));
    expect(seen).toEqual({ asked: 1, closed: 1 });
  });

  it("can be the body of a response", async () => {
    const response = new Response(writeWorkbook([sheet(["A"], [["00123"]])]));

    const workbook = inspect(Buffer.from(await response.arrayBuffer()));

    expect(workbook.cells().get("A2")?.value).toBe("00123");
  });
});

describe("#2550 package", () => {
  const REL =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

  const both = () =>
    write(
      sheet(["ID"], [["1"]], `A & "B" <_x0041_>`),
      sheet(["ID"], rowsOf(2, ["2"]), "Second"),
    );

  it("holds only the parts of a plain workbook, with a fixed time", async () => {
    const { entries } = await both();

    expect(entries.map(({ path }) => path)).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "docProps/core.xml",
      "docProps/app.xml",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);
    expect(new Set(entries.map(({ stamp }) => stamp))).toEqual(
      new Set([0x00_21_00_00]),
    );
  });

  it("names each part once, with a macro-free type", async () => {
    const { part } = await both();
    const types = part("[Content_Types].xml");

    const SHEET_ML =
      "application/vnd.openxmlformats-officedocument.spreadsheetml";

    expect(
      elements(types, "Override").map((override) => [
        override.getAttribute("PartName"),
        override.getAttribute("ContentType"),
      ]),
    ).toEqual([
      [
        "/docProps/core.xml",
        "application/vnd.openxmlformats-package.core-properties+xml",
      ],
      [
        "/docProps/app.xml",
        "application/vnd.openxmlformats-officedocument.extended-properties+xml",
      ],
      ["/xl/workbook.xml", `${SHEET_ML}.sheet.main+xml`],
      ["/xl/styles.xml", `${SHEET_ML}.styles+xml`],
      ["/xl/worksheets/sheet1.xml", `${SHEET_ML}.worksheet+xml`],
      ["/xl/worksheets/sheet2.xml", `${SHEET_ML}.worksheet+xml`],
    ]);
    expect(
      elements(types, "Default").map((byDefault) => attributesOf(byDefault)),
    ).toEqual([
      {
        Extension: "rels",
        ContentType: "application/vnd.openxmlformats-package.relationships+xml",
      },
    ]);
  });

  it("relates the parts and nothing outside the package", async () => {
    const { part } = await both();

    const relations = (path: string) =>
      elements(part(path), "Relationship").map((relation) =>
        attributesOf(relation),
      );

    expect(relations("_rels/.rels")).toEqual([
      { Id: "rId1", Type: `${REL}/officeDocument`, Target: "xl/workbook.xml" },
      {
        Id: "rId2",
        Type: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
        Target: "docProps/core.xml",
      },
      {
        Id: "rId3",
        Type: `${REL}/extended-properties`,
        Target: "docProps/app.xml",
      },
    ]);
    expect(relations("xl/_rels/workbook.xml.rels")).toEqual([
      { Id: "rId1", Type: `${REL}/worksheet`, Target: "worksheets/sheet1.xml" },
      { Id: "rId2", Type: `${REL}/worksheet`, Target: "worksheets/sheet2.xml" },
      { Id: "rId3", Type: `${REL}/styles`, Target: "styles.xml" },
    ]);
  });

  it("orders the elements as ECMA-376 does, with no formula or link", async () => {
    const { part, cells } = await both();
    const workbook = part("xl/workbook.xml");
    const worksheet = part(FIRST_SHEET);

    expect(workbook.namespaceURI).toBe(MAIN);
    expect(childNames(workbook)).toEqual(["bookViews", "sheets"]);
    expect(
      elements(workbook, "sheet").map((item) => attributesOf(item)),
    ).toEqual([
      { name: `A & "B" <_x005F_x0041_>`, sheetId: "1", "r:id": "rId1" },
      { name: "Second", sheetId: "2", "r:id": "rId2" },
    ]);
    expect(worksheet.namespaceURI).toBe(MAIN);
    expect(childNames(worksheet)).toEqual(["sheetViews", "cols", "sheetData"]);
    expect(
      new Set(
        [...worksheet.querySelectorAll("*")].map((item) => item.localName),
      ),
    ).toEqual(
      new Set([
        "sheetViews",
        "sheetView",
        "cols",
        "col",
        "sheetData",
        "row",
        "c",
        "is",
        "t",
      ]),
    );
    expect(childNames(part("xl/styles.xml"))).toEqual([
      "fonts",
      "fills",
      "borders",
      "cellStyleXfs",
      "cellXfs",
      "cellStyles",
    ]);
    expect(cells("xl/worksheets/sheet2.xml").get("A3")?.value).toBe("2");
  });

  it("has the one window that Excel needs to print, with the first sheet open", async () => {
    const { part } = await both();

    const views = (path: string, name: string) =>
      elements(part(path), name).map((view) => attributesOf(view));

    expect(views("xl/workbook.xml", "workbookView")).toEqual([{}]);
    expect(views(FIRST_SHEET, "sheetView")).toEqual([
      { tabSelected: "1", workbookViewId: "0" },
    ]);
    expect(views("xl/worksheets/sheet2.xml", "sheetView")).toEqual([
      { workbookViewId: "0" },
    ]);
  });

  it("tells the program to keep the blanks around every text", async () => {
    const { part } = await write(sheet([" ID "], [[" =x"], ["  a \n "]]));

    expect(
      elements(part(FIRST_SHEET), "t").map((text) => attributesOf(text)),
    ).toEqual(Array.from({ length: 3 }, () => ({ "xml:space": "preserve" })));
  });

  it("states no person, company, title or date in its properties", async () => {
    const { part } = await both();

    for (const path of ["docProps/core.xml", "docProps/app.xml"]) {
      expect(part(path).children).toHaveLength(0);
      expect(part(path).textContent).toBe("");
    }
  });

  it("gives equal bytes for equal input", async () => {
    const first = await both();
    const second = await both();

    expect(first.bytes.equals(second.bytes)).toBe(true);
  });
});
