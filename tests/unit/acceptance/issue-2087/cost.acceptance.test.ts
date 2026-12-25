import { afterEach, describe, expect, it, vi } from "vitest";

import { readWorkbookInParts } from "@asym/lib/import/xlsx";

import {
  codeOf,
  firstRowsOf,
  membersOf,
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

  it("drops a row of blanks before it is widened, and keeps the numbers of the others", async () => {
    const bytes = withSheet({
      rows: `${row(1, wide)}${blanks}${row(600, text("A600", "x"))}`,
    });

    const profile = profileWith({}, { maxFilledSlots: 20 });
    const rows = await rowsOf(bytes, profile);

    expect(rows.map(({ ordinal, cells }) => [ordinal, cells.length])).toEqual([
      [600, 10],
    ]);
    await expect(firstRowsOf(bytes, profile)).resolves.toMatchObject({
      ok: true,
      value: [{ ordinal: 1 }, { ordinal: 600 }],
    });
  });

  it("limits the cells that it adds so that a row is as wide as the header", async () => {
    const bytes = withSheet({
      rows: `${row(1, wide)}${row(2, text("A2", "x"))}${row(3, text("C3", "x"))}`,
    });

    await expect(
      codeOf(bytes, profileWith({}, { maxFilledSlots: 26 })),
    ).resolves.toBe("read");
    await expect(
      codeOf(bytes, profileWith({}, { maxFilledSlots: 25 })),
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
});
