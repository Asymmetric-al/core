import { afterEach, describe, expect, it, vi } from "vitest";

import { readWorkbookInParts } from "@asym/lib/import/xlsx";

import {
  codeOf,
  firstRowsOf,
  MAIN,
  membersOf,
  OFFICE,
  oneCell,
  profileWith,
  row,
  rowsOf,
  sheetsOf,
  simpleRows,
  text,
  workbook,
} from "./harness";
import type { Fixture } from "./harness";
import { zip } from "./zip-fixture";

const styled = (formatCode: string) =>
  oneCell('<c r="A2" s="0"><v>5</v></c>', {
    styles: `<numFmts><numFmt numFmtId="200" formatCode="${formatCode}"/></numFmts><cellXfs><xf numFmtId="200"/></cellXfs>`,
  });

const withSheet = (fixture: NonNullable<Fixture["sheets"]>[number]) =>
  workbook({ sheets: [fixture] });

describe("#2087 the cost of a hostile file", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("limits the length of a number format", async () => {
    const profile = profileWith({}, { maxFormatLength: 255 });

    await expect(codeOf(styled("[".repeat(255)), profile)).resolves.toBe(
      "read",
    );
    await expect(codeOf(styled("[".repeat(256)), profile)).resolves.toBe(
      "xml_unsafe",
    );
  });

  it("does work for the prefixes that an element declares, not for those around it", async () => {
    const declarations = (from: number) =>
      Array.from(
        { length: 20 },
        (_none, index) => ` xmlns:p${from + index}="u"`,
      ).join("");

    const inner = 2000;

    const bytes = withSheet({
      rows: simpleRows,
      after: `<a${declarations(0)}><a${declarations(20)}>${'<b xmlns:q=""/>'.repeat(inner)}</a></a>`,
    });

    const set = vi.spyOn(Map.prototype, "set");
    const code = await codeOf(bytes, profileWith({}, { maxXmlPrefixes: 60 }));
    const { length: writes } = set.mock.calls;

    set.mockRestore();

    expect(code).toBe("read");
    expect(writes).toBeLessThan(inner * 5);
  });

  it("limits the prefixes in scope, and forgets those of a closed element", async () => {
    const nested = (count: number) =>
      withSheet({
        rows: simpleRows,
        after: `${'<a xmlns:x="u"/>'.repeat(50)}${Array.from({ length: count }, (_none, index) => `<a xmlns:p${index}="u">`).join("")}${"</a>".repeat(count)}`,
      });

    const profile = profileWith({}, { maxXmlPrefixes: 10 });

    await expect(codeOf(nested(9), profile)).resolves.toBe("read");
    await expect(codeOf(nested(10), profile)).resolves.toBe("xml_unsafe");
  });

  it("gives the outer meaning of a prefix back when an element closes", async () => {
    const bytes = withSheet({
      before: '<x xmlns="urn:other"><y xmlns="urn:third"/></x>',
      rows: simpleRows,
    });

    await expect(rowsOf(bytes)).resolves.toHaveLength(1);
  });

  const wide = `${text("A1", "N")}${text("J1", "L")}`;

  const blanks = Array.from({ length: 500 }, (_none, index) =>
    row(index + 2, text(`A${index + 2}`, " ")),
  ).join("");

  it("drops a row of blanks and keeps the numbers of the others", async () => {
    const bytes = withSheet({
      rows: `${row(1, wide)}${blanks}${row(600, text("A600", "x"))}`,
    });

    const profile = profileWith({}, { maxFilledSlots: 8 });
    const rows = await rowsOf(bytes, profile);

    expect(rows.map(({ ordinal, cells }) => [ordinal, cells])).toEqual([
      [600, ["x"]],
    ]);
    await expect(firstRowsOf(bytes, profile)).resolves.toMatchObject({
      ok: true,
      value: [{ ordinal: 1 }, { ordinal: 600 }],
    });
  });

  it("limits the empty cells that it adds before the last cell of a row", async () => {
    const bytes = withSheet({
      rows: `${row(1, wide)}${row(2, text("A2", "x"))}${row(3, text("C3", "x"))}`,
    });

    await expect(
      codeOf(bytes, profileWith({}, { maxFilledSlots: 10 })),
    ).resolves.toBe("read");
    await expect(
      codeOf(bytes, profileWith({}, { maxFilledSlots: 9 })),
    ).resolves.toBe("slots_exceeded");
  });

  it.each([
    ["stored", true],
    ["compressed", false],
  ])(
    "gives other work a turn while it reads a %s sheet",
    async (_name, stored) => {
      const blocks = 20;

      const xml = `<x>${"<a/>".repeat((blocks * 65_536) / 4)}</x>`;

      const bytes = zip(
        membersOf({ sheets: [{ rows: simpleRows, after: xml }] }).map(
          (member) => ({ ...member, stored }),
        ),
      );

      let reading = true;
      let turns = 0;
      let timer = false;

      const other = () => {
        turns += 1;

        if (reading) {
          setImmediate(other);
        }
      };

      setImmediate(other);
      setTimeout(() => {
        timer = reading;
      }, 0);

      const groups = readWorkbookInParts(
        { sourceRef: "ref", sourceDigest: "digest", bytes },
        { sheet: 1, headerRow: 1 },
        profileWith(),
      );

      for await (const group of groups) {
        expect(group.ok).toBe(true);
      }

      reading = false;

      expect(timer).toBe(true);
      expect(turns).toBeGreaterThanOrEqual(blocks);
    },
  );

  it("gives other work a turn while it checks a stored picture", async () => {
    const chunks = 24;

    const bytes = zip(
      [
        ...membersOf(),
        {
          path: "xl/media/large.bin",
          content: Buffer.alloc(chunks * 524_288),
        },
      ].map((member) => ({ ...member, stored: true })),
    );

    let reading = true;
    let turns = 0;

    const other = () => {
      turns += 1;

      if (reading) {
        setImmediate(other);
      }
    };

    setImmediate(other);

    const sheets = await sheetsOf(
      bytes,
      profileWith({}, { maxFileBytes: bytes.length }),
    );

    reading = false;

    expect(sheets.ok).toBe(true);
    expect(turns).toBeGreaterThan(chunks);
  });

  const areas = (count: number, area: (line: number) => string) =>
    Array.from({ length: count }, (_none, index) => area(index + 3)).join("");

  it("limits the merged areas", async () => {
    const merged = (count: number) =>
      withSheet({
        rows: `${simpleRows}${row(900, text("A900", "x"))}`,
        after: `<mergeCells>${areas(count, (line) => `<mergeCell ref="A${line}:XFD${line}"/>`)}</mergeCells>`,
      });

    const profile = profileWith({}, { maxMergedAreas: 500 });

    await expect(codeOf(merged(500), profile)).resolves.toBe("read");
    await expect(codeOf(merged(501), profile)).resolves.toBe("tables_exceeded");
  });

  it("limits the areas of calculated cells, over all sheets", async () => {
    const calculated = (count: number) =>
      areas(count, (line) =>
        row(
          line,
          `<c r="A${line}"><f t="array" ref="A${line}:B${line}">X</f><v>1</v></c>`,
        ),
      );

    const sheets = (count: number) =>
      workbook({
        sheets: [
          { rows: simpleRows + calculated(50) },
          { rows: calculated(count) },
        ],
      });

    const profile = profileWith({}, { maxFormulaAreas: 100 });

    await expect(codeOf(sheets(50), profile)).resolves.toBe("read");
    await expect(codeOf(sheets(51), profile)).resolves.toBe("tables_exceeded");
  });

  it("does not count an area of one cell", async () => {
    const bytes = withSheet({
      rows:
        simpleRows +
        areas(20, (line) =>
          row(line, `<c><f t="array" ref="A${line}">X</f><v>1</v></c>`),
        ),
    });

    await expect(
      codeOf(bytes, profileWith({}, { maxFormulaAreas: 1 })),
    ).resolves.toBe("read");
  });

  it("counts the text of blank rows, which it reads and drops", async () => {
    const bytes = workbook({
      strings: `<si><t>${" ".repeat(1000)}</t></si>`,
      sheets: [
        {
          rows:
            row(1, text("A1", "H")) +
            '<row><c t="s"><v>0</v></c></row>'.repeat(3),
        },
      ],
    });

    await expect(
      codeOf(bytes, profileWith({}, { maxTextBytes: 3001 })),
    ).resolves.toBe("read");
    await expect(
      codeOf(bytes, profileWith({}, { maxTextBytes: 3000 })),
    ).resolves.toBe("text_exceeded");
    await expect(
      firstRowsOf(bytes, profileWith({}, { maxTextBytes: 3000 })),
    ).resolves.toEqual({ ok: false, code: "text_exceeded" });
  });

  it("looks for a sheet's link among its own attributes, not among all prefixes", async () => {
    const count = 2000;

    const prefixes = Array.from(
      { length: 50 },
      (_none, index) => ` xmlns:p${index}="u"`,
    ).join("");

    const bytes = workbook({
      relations: `<Relationship Id="chart" Type="${OFFICE}/chartsheet" Target="c.xml"/>`,
      replaced: {
        "xl/workbook.xml": `<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"${prefixes}><sheets>${'<sheet name="S" r:id="chart"/>'.repeat(count)}</sheets></workbook>`,
      },
    });

    const steps = vi.spyOn(Object.getPrototypeOf(new Map().entries()), "next");
    const sheets = await sheetsOf(bytes);
    const { length: taken } = steps.mock.calls;

    steps.mockRestore();

    expect(sheets.ok).toBe(true);
    expect(taken).toBeLessThan(count * 5);
  });

  it("limits the length of an attribute's name and of a namespace", async () => {
    const profile = profileWith({}, { maxNameLength: 300 });

    const holding = (attribute: string) =>
      withSheet({ rows: simpleRows, after: `<a ${attribute}/>` });

    const long = (length: number) => "a".repeat(length);

    for (const [fits, exceeds] of [
      [`${long(300)}="x"`, `${long(301)}="x"`],
      [`xmlns:${long(294)}="u"`, `xmlns:${long(295)}="u"`],
      [`xmlns:q="${long(300)}"`, `xmlns:q="${long(301)}"`],
    ] as const) {
      await expect(codeOf(holding(fits), profile)).resolves.toBe("read");
      await expect(codeOf(holding(exceeds), profile)).resolves.toBe(
        "xml_unsafe",
      );
    }
  });

  it("limits all attributes of one element together", async () => {
    const holding = (length: number) =>
      withSheet({
        rows: simpleRows,
        after: `<a b="${"x".repeat(length)}" c="${"x".repeat(398)}"/>`,
      });

    const profile = profileWith({ maxCellBytes: 100 });

    await expect(codeOf(holding(400), profile)).resolves.toBe("read");
    await expect(codeOf(holding(401), profile)).resolves.toBe("xml_unsafe");
  });

  it("walks the fields of a local header once, however many entries name it", async () => {
    const entries = 4096;
    const field = Buffer.from([0x75, 0x70, 6, 0, 1, 0, 0, 0, 0, 0x61]);

    const bytes = zip([
      {
        path: "a",
        content: "",
        localExtra: Buffer.concat(Array.from({ length: 200 }, () => field)),
      },
    ]);

    const end = Buffer.from(bytes.subarray(-22));
    const start = end.readUInt32LE(16);
    const entry = bytes.subarray(start, -22);

    end.writeUInt16LE(entries, 8);
    end.writeUInt16LE(entries, 10);
    end.writeUInt32LE(entry.length * entries, 12);

    const shared = Buffer.concat([
      bytes.subarray(0, start),
      ...Array.from({ length: entries }, () => entry),
      end,
    ]);

    const reads = vi.spyOn(Buffer.prototype, "readUInt16LE");
    const code = await codeOf(shared);
    const { length: taken } = reads.mock.calls;

    reads.mockRestore();

    expect(code).toBe("archive_unsafe");
    expect(taken).toBeLessThan(entries * 30);
  });

  it("gives other work a turn after each group of rows", async () => {
    const rows = 60;

    const bytes = workbook({
      strings: `<si><t>${"x".repeat(32_768)}</t></si>`,
      sheets: [
        {
          rows:
            row(1, text("A1", "H")) +
            `<row>${'<c t="s"><v>0</v></c>'.repeat(8)}</row>`.repeat(rows),
        },
      ],
    });

    const groups = readWorkbookInParts(
      { sourceRef: "ref", sourceDigest: "digest", bytes },
      { sheet: 1, headerRow: 1 },
      profileWith(),
    );

    const turns: boolean[] = [];
    let turn = true;

    const other = () => {
      turn = true;
    };

    for await (const group of groups) {
      expect(group.ok).toBe(true);

      if (group.ok && group.value.kind === "rows") {
        turns.push(turn);
        turn = false;
        setImmediate(other);
      }
    }

    expect(turns.length).toBeGreaterThan(rows / 2);
    expect(turns).not.toContain(false);
  });

  it("takes the limit on all text before it makes the text", async () => {
    const size = 5000;

    const bytes = workbook({
      strings: `<si><t>${"x".repeat(size)}</t></si>`,
      sheets: [
        { rows: `${row(1, text("A1", "H"))}<row><c t="s"><v>0</v></c></row>` },
      ],
    });

    const made = vi.spyOn(Buffer.prototype, "toString");
    const code = await codeOf(bytes, profileWith({}, { maxTextBytes: size }));

    const lengths = made.mock.contexts.map((buffer) =>
      Buffer.isBuffer(buffer) ? buffer.length : 0,
    );

    made.mockRestore();

    expect(code).toBe("text_exceeded");
    expect(lengths).not.toContain(size);
  });

  it("counts a calculated cell without a formula of its own towards the row", async () => {
    const others = 20;
    const last = String.fromCodePoint(65 + others);

    const bytes = oneCell(
      `<c r="A2"><f t="array" ref="A2:${last}2">X</f><v>1</v></c>${"<c/>".repeat(others)}`,
    );

    const whole = "=X1".length + others;

    await expect(
      codeOf(bytes, profileWith({}, { maxRowBytes: whole })),
    ).resolves.toBe("read");
    await expect(
      codeOf(bytes, profileWith({}, { maxRowBytes: whole - 1 })),
    ).resolves.toBe("row_exceeded");
  });

  it("limits the length of a content type and of a path", async () => {
    const profile = profileWith({}, { maxNameLength: 300 });

    const typed = (length: number) =>
      workbook({
        types: `<Default Extension="q" ContentType="${"a".repeat(length)}"/>`,
      });

    const named = (length: number) =>
      workbook({
        types: `<Override PartName="/${"a".repeat(length)}" ContentType="a/b"/>`,
      });

    const stored = (length: number) =>
      workbook({ added: [{ path: "a".repeat(length), content: "x" }] });

    const related =
      (attribute: "Id" | "Type" | "Target") => (length: number) => {
        const values = { Id: "q", Type: "q", Target: "q" };

        values[attribute] = "a".repeat(length);

        return workbook({
          relations: `<Relationship Id="${values.Id}" Type="${values.Type}" Target="${values.Target}"/>`,
        });
      };

    for (const attribute of ["Id", "Type", "Target"] as const) {
      const make = related(attribute);

      await expect(sheetsOf(make(300), profile)).resolves.toMatchObject({
        ok: true,
      });
      await expect(sheetsOf(make(301), profile)).resolves.toEqual({
        ok: false,
        code: "xml_unsafe",
      });
    }

    for (const make of [typed, stored]) {
      await expect(sheetsOf(make(300), profile)).resolves.toMatchObject({
        ok: true,
      });
    }

    await expect(sheetsOf(named(299), profile)).resolves.toMatchObject({
      ok: true,
    });
    await expect(sheetsOf(typed(301), profile)).resolves.toEqual({
      ok: false,
      code: "xml_unsafe",
    });
    await expect(sheetsOf(named(300), profile)).resolves.toEqual({
      ok: false,
      code: "xml_unsafe",
    });
    await expect(sheetsOf(stored(301), profile)).resolves.toEqual({
      ok: false,
      code: "archive_unsafe",
    });
  });

  it("limits all the text that it gives, also when one shared string is repeated", async () => {
    const strings = `<si><t>${"x".repeat(1000)}</t></si>`;

    const repeated = (count: number, cell = '<c t="s"><v>0</v></c>') =>
      workbook({
        strings,
        sheets: [
          {
            rows: row(1, text("A1", "H")) + `<row>${cell}</row>`.repeat(count),
          },
        ],
      });

    const profile = profileWith({}, { maxTextBytes: 50_001 });

    await expect(codeOf(repeated(50), profile)).resolves.toBe("read");
    await expect(codeOf(repeated(51), profile)).resolves.toBe("text_exceeded");
    await expect(
      codeOf(repeated(51, '<c t="s"><f>A1</f><v>0</v></c>'), profile),
    ).resolves.toBe("text_exceeded");
  });

  it("counts the saved value of a formula towards the row and the cell", async () => {
    const cells = (count: number, length: number) =>
      oneCell(
        `<c t="str"><f>A1</f><v>${"x".repeat(length)}</v></c>`.repeat(count),
      );

    const profile = profileWith({}, { maxRowBytes: 5015 });
    const smaller = profileWith({}, { maxRowBytes: 5014 });

    await expect(codeOf(cells(5, 1000), profile)).resolves.toBe("read");
    await expect(codeOf(cells(5, 1000), smaller)).resolves.toBe("row_exceeded");
    await expect(codeOf(cells(1, 32_768))).resolves.toBe("read");
    await expect(codeOf(cells(1, 32_769))).resolves.toBe("cell_exceeded");
  });

  const longDate = `${"0".repeat(1000)}1`;

  it.each([
    [
      "the stored number of a date",
      `<c s="1"><v>${longDate}</v></c>`,
      longDate.length + "1900-01-01".length,
    ],
    [
      "the stored number of a calculated date",
      `<c s="1"><f>A1</f><v>${longDate}</v></c>`,
      longDate.length + "1900-01-01".length + "=A1".length,
    ],
    [
      "the stored number of a time",
      '<c s="2"><v>0.75</v></c>',
      "0.75".length * 2,
    ],
    [
      "the short text of a long number",
      "<c><v>19.989999999999998</v></c>",
      "19.989999999999998".length + "19.99".length,
    ],
  ])("counts %s towards the row and all text", async (_name, cell, size) => {
    const bytes = oneCell(cell, {
      styles:
        '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="20"/></cellXfs>',
    });

    const header = "Header".length;

    const codes = [
      { maxRowBytes: size },
      { maxRowBytes: size - 1 },
      { maxTextBytes: header + size },
      { maxTextBytes: header + size - 1 },
    ].map(async (limits) => await codeOf(bytes, profileWith({}, limits)));

    await expect(Promise.all(codes)).resolves.toEqual([
      "read",
      "row_exceeded",
      "read",
      "text_exceeded",
    ]);
  });
});
