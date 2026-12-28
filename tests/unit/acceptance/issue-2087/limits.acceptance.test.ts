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
  simpleRows,
  text,
  workbook,
} from "./harness";
import type { Fixture } from "./harness";

const LONG = 120_000;

const emptyCells = (rows: number, perRow: number, start = 1) =>
  Array.from(
    { length: rows },
    (_none, index) =>
      `<row r="${start + index}">${"<c/>".repeat(perRow)}</row>`,
  ).join("");

describe("#2087 A6 limits, at the limit and one above", () => {
  it(
    "counts 500,000 explicit cells across every sheet",
    async () => {
      const half = 250_000;

      const cells = (more: number) =>
        workbook({
          sheets: [
            {
              rows: `${row(1, text("A1", "H"))}${emptyCells((half - 500) / 500, 500, 2)}<row>${"<c/>".repeat(499)}</row>`,
            },
            {
              state: "hidden",
              rows: `${emptyCells(half / 500, 500)}<row>${"<c/>".repeat(more)}</row>`,
            },
          ],
        });

      await expect(codeOf(cells(0))).resolves.toBe("read");
      await expect(codeOf(cells(1))).resolves.toBe("slots_exceeded");
    },
    LONG,
  );

  it("allows ten candidate headers only while looking for the header row", async () => {
    const profile = profileWith({ maxRows: 1 });

    const lines = (count: number) =>
      workbook({
        sheets: [
          {
            rows: Array.from({ length: count }, (_, index) =>
              row(index + 1, text(`A${index + 1}`, "Name")),
            ).join(""),
          },
        ],
      });

    await expect(codeOf(lines(1), profile, { headerRow: 0 })).resolves.toBe(
      "read",
    );
    await expect(codeOf(lines(2), profile, { headerRow: 0 })).resolves.toBe(
      "rows_exceeded",
    );
    await expect(
      codeOf(lines(11), profile, { headerRow: 0, findingHeader: true }),
    ).resolves.toBe("read");
    await expect(
      codeOf(lines(12), profile, { headerRow: 0, findingHeader: true }),
    ).resolves.toBe("rows_exceeded");
    await expect(codeOf(lines(11), profile, { headerRow: 10 })).resolves.toBe(
      "read",
    );
    await expect(codeOf(lines(11), profile, { headerRow: 9 })).resolves.toBe(
      "rows_exceeded",
    );
  });

  it("counts two cells for a sheet with only its first and its last", async () => {
    const bytes = workbook({
      sheets: [
        {
          before: '<dimension ref="A1:B2"/>',
          rows:
            row(1, text("A1", "first")) +
            row(1_048_576, text("XFD1048576", "last")),
        },
      ],
    });

    const [last] = await rowsOf(bytes, profileWith({ maxSlots: 2 }));

    expect(last?.ordinal).toBe(1_048_576);
    expect(last?.cells).toHaveLength(16_384);
    expect(last?.cells.at(-1)).toBe("last");
    await expect(codeOf(bytes, profileWith({ maxSlots: 1 }))).resolves.toBe(
      "slots_exceeded",
    );
  });

  it("refuses a row and a column that a sheet cannot have", async () => {
    await expect(codeOf(oneCell(text("XFE2", "x")))).resolves.toBe(
      "columns_exceeded",
    );
    await expect(
      codeOf(oneCell(text("XFE2", "x")), profileWith({ maxColumns: 99_999 })),
    ).resolves.toBe("workbook_damaged");
    await expect(
      codeOf(workbook({ sheets: [{ rows: simpleRows + row(1_048_577) }] })),
    ).resolves.toBe("workbook_damaged");
  });

  it(
    "counts 10,000 rows below the header",
    async () => {
      const rows = (count: number) =>
        workbook({
          sheets: [
            {
              rows: Array.from({ length: count + 1 }, (_none, index) =>
                row(index + 1, text(`A${index + 1}`, "x")),
              ).join(""),
            },
          ],
        });

      await expect(codeOf(rows(10_000))).resolves.toBe("read");
      await expect(codeOf(rows(10_001))).resolves.toBe("rows_exceeded");
    },
    LONG,
  );

  const longest = "é".repeat(16_384);

  const longCells: [string, (value: string) => Uint8Array][] = [
    ["an inline string", (value) => oneCell(text("A2", value))],
    [
      "a shared string that no cell uses",
      (value) =>
        workbook({
          sheets: [{ rows: simpleRows }],
          strings: `<si><t>${value}</t></si>`,
        }),
    ],
    ["a formula", (value) => oneCell(`<c r="A2"><f>${value}</f><v>1</v></c>`)],
    [
      "a cell of another sheet",
      (value) =>
        workbook({
          sheets: [{ rows: simpleRows }, { rows: row(1, text("A1", value)) }],
        }),
    ],
    [
      "rich text in pieces",
      (value) =>
        oneCell(
          `<c r="A2" t="inlineStr"><is>${(value.match(/.{1,100}/gu) ?? []).map((piece) => `<r><t>${piece}</t></r>`).join("")}</is></c>`,
        ),
    ],
  ];

  it.each(longCells)("takes 32 KiB of UTF-8 in %s", async (_name, make) => {
    await expect(codeOf(make(longest))).resolves.toBe("read");
    await expect(codeOf(make(`${longest}x`))).resolves.toBe("cell_exceeded");
  });

  it("refuses a cell that never ends before it fills the memory", async () => {
    await expect(
      codeOf(oneCell(text("A2", "x".repeat(3_000_000)))),
    ).resolves.toBe("cell_exceeded");
    await expect(
      codeOf(oneCell(text("A2", "x<!-- -->".repeat(300_000)))),
    ).resolves.toBe("cell_exceeded");
  });

  it("limits one row, also when it repeats a shared string", async () => {
    const strings = `<si><t>${"x".repeat(1000)}</t></si>`;

    const cells = (count: number) =>
      oneCell('<c t="s"><v>0</v></c>'.repeat(count), { strings });

    const profile = profileWith({}, { maxRowBytes: 50_000 });

    await expect(codeOf(cells(50), profile)).resolves.toBe("read");
    await expect(codeOf(cells(51), profile)).resolves.toBe("row_exceeded");
  });

  it("limits what it holds: strings, styles, merged cells and lists", async () => {
    const strings = "<si><t>12345678</t></si>".repeat(1000);

    const cases: [Fixture, number][] = [
      [{ strings }, 16_000],
      [
        {
          styles: `<cellXfs>${'<xf numFmtId="0"/>'.repeat(1000)}</cellXfs>`,
        },
        16_000,
      ],
      [
        {
          sheets: [
            {
              rows: simpleRows,
              after: `<mergeCells>${Array.from({ length: 100 }, (_none, index) => `<mergeCell ref="A${index + 5}:B${index + 5}"/>`).join("")}</mergeCells>`,
            },
          ],
        },
        12_800,
      ],
      [
        {
          types: Array.from(
            { length: 100 },
            (_none, index) =>
              `<Default Extension="x${index}" ContentType="a/b"/>`,
          ).join(""),
        },
        12_800,
      ],
      [
        {
          relations: Array.from(
            { length: 100 },
            (_none, index) =>
              `<Relationship Id="x${index}" Type="t" Target="a"/>`,
          ).join(""),
        },
        12_800,
      ],
      [
        {
          styles: `<numFmts>${Array.from({ length: 100 }, (_none, index) => `<numFmt numFmtId="${index + 200}" formatCode="0"/>`).join("")}</numFmts>`,
        },
        12_800,
      ],
      [
        {
          styles: `<numFmts>${Array.from({ length: 100 }, (_none, index) => `<numFmt numFmtId="${index + 200}" formatCode="[>=10000]000000;[>0]00000;0"/>`).join("")}</numFmts>`,
        },
        51_200,
      ],
      [
        {
          sheets: [
            { rows: simpleRows },
            ...Array.from({ length: 100 }, () => ({ kind: "chartsheet" })),
          ],
        },
        40_000,
      ],
    ];

    for (const [fixture, least] of cases) {
      const bytes = workbook({ sheets: [{ rows: simpleRows }], ...fixture });

      await expect(codeOf(bytes)).resolves.toBe("read");
      await expect(
        codeOf(bytes, profileWith({}, { maxHeldBytes: least - 1 })),
      ).resolves.toBe("tables_exceeded");
      await expect(
        codeOf(bytes, profileWith({}, { maxHeldBytes: least + 10_000 })),
      ).resolves.toBe("read");
    }
  });

  it("limits the depth and the attributes of XML", async () => {
    const deep = (depth: number) =>
      workbook({
        sheets: [
          {
            rows: simpleRows,
            after: `${"<a>".repeat(depth - 1)}${"</a>".repeat(depth - 1)}`,
          },
        ],
      });

    const wide = (count: number) =>
      workbook({
        sheets: [
          {
            rows: simpleRows,
            after: `<a ${Array.from({ length: count }, (_none, index) => `b${index}="1"`).join(" ")}/>`,
          },
        ],
      });

    await expect(codeOf(deep(32))).resolves.toBe("read");
    await expect(codeOf(deep(33))).resolves.toBe("xml_unsafe");
    await expect(codeOf(wide(64))).resolves.toBe("read");
    await expect(codeOf(wide(65))).resolves.toBe("xml_unsafe");
  });

  it("refuses XML tag names above maxNameLength", async () => {
    const namedTag = (length: number) =>
      workbook({
        sheets: [{ rows: simpleRows, after: `<${"a".repeat(length)}/>` }],
      });

    const limit255 = profileWith({}, { maxNameLength: 255 });

    await expect(codeOf(namedTag(255), limit255)).resolves.toBe("read");
    await expect(codeOf(namedTag(256), limit255)).resolves.toBe("xml_unsafe");
    await expect(codeOf(namedTag(1024))).resolves.toBe("read");
    await expect(codeOf(namedTag(1025))).resolves.toBe("xml_unsafe");
    await expect(codeOf(namedTag(5000))).resolves.toBe("xml_unsafe");
  });

  it("holds no comment, name or attribute that never ends", async () => {
    for (const after of [
      `<!--${"x".repeat(3_000_000)}-->`,
      `<a b="${"x".repeat(3_000_000)}"/>`,
      `<${"x".repeat(3_000_000)}/>`,
    ]) {
      await expect(
        codeOf(workbook({ sheets: [{ rows: simpleRows, after }] })),
      ).resolves.toBe("xml_unsafe");
    }
  });

  it("refuses empty sheet names and sheet names above 255 characters in Unicode code points", async () => {
    const named = (name: string) =>
      workbook({ sheets: [{ name, rows: simpleRows }] });

    await expect(sheetsOf(named(""))).resolves.toEqual({
      ok: false,
      code: "workbook_damaged",
    });
    await expect(sheetsOf(named("A".repeat(255)))).resolves.toMatchObject({
      ok: true,
      value: { sheets: [{ name: "A".repeat(255) }] },
    });
    await expect(sheetsOf(named("A".repeat(256)))).resolves.toEqual({
      ok: false,
      code: "workbook_damaged",
    });
    await expect(sheetsOf(named("😀".repeat(255)))).resolves.toMatchObject({
      ok: true,
      value: { sheets: [{ name: "😀".repeat(255) }] },
    });
    await expect(sheetsOf(named("😀".repeat(256)))).resolves.toEqual({
      ok: false,
      code: "workbook_damaged",
    });
  });

  it("reads nothing without the limits of a profile", async () => {
    const { workbook: _limits, ...without } = profileWith();
    const bytes = workbook({ sheets: [{ rows: simpleRows }] });

    await Promise.all([
      expect(codeOf(bytes, without)).rejects.toThrow(TypeError),
      expect(sheetsOf(bytes, without)).rejects.toThrow(TypeError),
      expect(firstRowsOf(bytes, without)).rejects.toThrow(TypeError),
      expect(
        sheetsOf(bytes, profileWith({}, { maxMembers: 0 })),
      ).rejects.toThrow(TypeError),
    ]);
  });
});

describe("#2087 A4 safe XML", () => {
  const sheet = (xml: string | Uint8Array) => workbook({ sheets: [{ xml }] });

  const body = `<worksheet xmlns="${MAIN}"><sheetData>${simpleRows}</sheetData></worksheet>`;

  it.each([
    [
      "an external entity",
      `<!DOCTYPE a [<!ENTITY x SYSTEM "https://example.org/x">]>${body}`,
    ],
    [
      "entities in entities",
      `<!DOCTYPE a [<!ENTITY a "aaa"><!ENTITY b "&a;&a;&a;">]>${body}`,
    ],
    [
      "an external DTD",
      `<!DOCTYPE a SYSTEM "https://example.org/x.dtd">${body}`,
    ],
  ])("refuses %s", async (_name, xml) => {
    await expect(codeOf(sheet(xml))).resolves.toBe("xml_unsafe");
  });

  it.each(["x", "constructor", "toString", "__proto__", "nbsp"])(
    "knows no entity %s",
    async (name) => {
      await expect(codeOf(oneCell(text("A2", `&${name};`)))).resolves.toBe(
        "workbook_damaged",
      );
    },
  );

  it.each([
    ["an open element", body.replace("</worksheet>", "")],
    ["a second root", `${body}<a/>`],
    ["an attribute twice", body.replace("<row ", '<row a="1" a="2" ')],
    ["an unknown prefix", body.replace("<sheetData>", "<y:a/><sheetData>")],
    ["an empty part", ""],
    ["a character that XML does not have", body.replace("Ada", "\u0001")],
    ["a number for no character", body.replace("Ada", "&#0;")],
  ])("refuses %s", async (_name, xml) => {
    await expect(codeOf(sheet(xml))).resolves.toBe("workbook_damaged");
  });

  const declared = (encoding: string) =>
    `<?xml version="1.0" encoding="${encoding}"?>${body}`;

  const utf16 = (content: string) => Buffer.from(`\uFEFF${content}`, "utf16le");

  it.each([
    ["utf-8 in capitals", Buffer.from(declared("utf-8".toUpperCase()))],
    ["UTF-8 with a byte order mark", Buffer.from(`\uFEFF${declared("utf-8")}`)],
    ["UTF-16, low byte first", utf16(declared("UTF-16"))],
    ["UTF-16, high byte first", utf16(declared("UTF-16")).swap16()],
  ])("reads %s", async (_name, xml) => {
    await expect(rowsOf(sheet(xml))).resolves.toHaveLength(1);
  });

  it.each([
    ["another encoding", Buffer.from(declared("ISO-8859-1"))],
    ["UTF-8 that says UTF-16", Buffer.from(declared("UTF-16"))],
    ["UTF-16 that says UTF-8", utf16(declared("utf-8".toUpperCase()))],
    [
      "bytes that are not UTF-8",
      Buffer.concat([
        Buffer.from(body.slice(0, -20)),
        Buffer.from([0xff]),
        Buffer.from(body.slice(-20)),
      ]),
    ],
  ])("refuses %s", async (_name, xml) => {
    await expect(codeOf(sheet(xml))).resolves.toBe("encoding_unknown");
  });

  it("finds merged cells in UTF-16 too", async () => {
    for (const xml of [
      utf16(
        body.replace(
          "</worksheet>",
          '<mergeCells><mergeCell ref="A2:B2"/></mergeCells></worksheet>',
        ),
      ),
    ]) {
      for (const bytes of [Buffer.from(xml), Buffer.from(xml).swap16()]) {
        await expect(read(sheet(bytes))).resolves.toMatchObject({
          rows: [{ cells: ["Ada"] }],
        });
      }
    }
  });
});
