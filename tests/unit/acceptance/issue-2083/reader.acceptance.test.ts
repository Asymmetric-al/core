import { afterEach, describe, expect, it } from "vitest";

import type {
  ImportTargetProfile,
  ImportText,
  ImportTextOptions,
} from "@asym/lib/import/text";

import { recordedReader } from "../issue-3649/in-parts";
import { comma, d17Profile, sourceOf, utf16, withBom } from "./fixtures";

const { proposeSeparator, readText, expectSameInParts } = recordedReader();

afterEach(expectSameInParts);

function read(
  content: string | Uint8Array,
  options: ImportTextOptions = comma,
  profile: ImportTargetProfile = d17Profile,
): ImportText {
  const result = readText(sourceOf(content), options, profile);

  if (!result.ok) {
    throw new Error(result.code);
  }

  return result.value;
}

const cells = (text: ImportText) => text.rows.map((row) => row.cells);

function refusal(
  content: string | Uint8Array,
  options: ImportTextOptions = comma,
  profile: ImportTargetProfile = d17Profile,
) {
  const result = readText(sourceOf(content), options, profile);

  return result.ok ? "accepted" : result.code;
}

describe("B1 encodings", () => {
  const content = "Name,Town\r\nZoë,Łódź\r\n";

  it.each([
    ["UTF-8 without a BOM", new TextEncoder().encode(content), "utf-8"],
    ["UTF-8 with a BOM", withBom(content), "utf-8"],
    ["UTF-16LE with a BOM", utf16(content, "le"), "utf-16le"],
    ["UTF-16BE with a BOM", utf16(content, "be"), "utf-16be"],
  ])("reads %s", (_name, bytes, encoding) => {
    const text = read(bytes);

    expect(text.encoding).toBe(encoding);
    expect(text.columns.map((column) => column.header)).toEqual([
      "Name",
      "Town",
    ]);
    expect(cells(text)).toEqual([["Zoë", "Łódź"]]);
  });

  const windows1252 = Uint8Array.from([
    0x4e, 0x0a, 0x5a, 0x6f, 0xeb, 0x20, 0x80, 0x93,
  ]);

  it("reads Windows-1252 only when it is chosen", () => {
    expect(refusal(windows1252)).toBe("encoding_unknown");

    const text = read(windows1252, { ...comma, encoding: "windows-1252" });

    expect(text.encoding).toBe("windows-1252");
    expect(cells(text)).toEqual([["Zoë €“"]]);
  });

  it.each([
    ["an invalid UTF-8 sequence", Uint8Array.from([0x4e, 0x0a, 0xc3, 0x28])],
    ["UTF-16 without a BOM", utf16("Name\nAda", "le").subarray(2)],
    ["UTF-16 with half a character", utf16("Name\nAda", "le").subarray(0, -1)],
    [
      "UTF-32",
      Uint8Array.from([0xff, 0xfe, 0, 0, 0x4e, 0, 0, 0, 0x0a, 0, 0, 0]),
    ],
  ])("refuses %s", (_name, bytes) => {
    expect(refusal(bytes)).toBe("encoding_unknown");
  });

  it.each([
    ["a byte that Windows-1252 does not define", Uint8Array.from([0x4e, 0x81])],
    ["a UTF-8 BOM", withBom("Name\nAda")],
    ["a UTF-16 BOM", utf16("Name\nAda", "le")],
  ])("refuses a Windows-1252 choice on %s", (_name, bytes) => {
    expect(refusal(bytes, { ...comma, encoding: "windows-1252" })).toBe(
      "encoding_unknown",
    );
  });
});

describe("B1 records", () => {
  it("keeps quoted separators, quoted newlines and doubled quotes", () => {
    expect(
      cells(
        read(
          'Name,Note\r\n"Smith, Ada","line 1\r\nline 2"\r\n"The ""A"" team",""\r\n',
        ),
      ),
    ).toEqual([
      ["Smith, Ada", "line 1\r\nline 2"],
      ['The "A" team', ""],
    ]);
  });

  it.each([
    ["CRLF", "\r\n"],
    ["LF", "\n"],
    ["CR", "\r"],
  ])("reads %s line ends", (_name, end) => {
    expect(cells(read(["A,B", "1,2", "3,4"].join(end)))).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it.each([
    ["comma", ",", "A,B\n1;x,2\t"],
    ["semicolon", ";", "A;B\n1,x;2\t"],
    ["tab", "\t", "A\tB\n1,x\t2;"],
  ] as const)(
    "splits on the confirmed %s only",
    (_name, separator, content) => {
      const [row] = cells(read(content, { separator, headerRow: 1 }));

      expect(row).toHaveLength(2);
    },
  );

  it("keeps repeated and blank headers as separate columns", () => {
    expect(read("Email,,Email\na,b,\n").columns).toEqual([
      { ordinal: 1, header: "Email", empty: false },
      { ordinal: 2, header: "", empty: false },
      { ordinal: 3, header: "Email", empty: true },
    ]);
  });

  it("keeps ragged rows as they are and skips blank rows without renumbering", () => {
    const text = read("A,B\n1\n\n1,2,3\n , \n4,5\n\n");

    expect(text.rows.map(({ ordinal, cells: row }) => [ordinal, row])).toEqual([
      [2, ["1"]],
      [4, ["1", "2", "3"]],
      [6, ["4", "5"]],
    ]);
  });

  it("starts the data below the confirmed header row", () => {
    const text = read("Donor list\n\nName,Email\nAda,a@x.org\n", {
      separator: ",",
      headerRow: 3,
    });

    expect(text.headerRow).toBe(3);
    expect(text.columns.map((column) => column.header)).toEqual([
      "Name",
      "Email",
    ]);
    expect(text.rows).toHaveLength(1);
  });

  it.each([
    ["is past the end", "A,B\n1,2\n", 9],
    ["is a blank line", "\nA,B\n1,2\n", 1],
    ["has only blank cells", ", ,\nA,B,C\n1,2,3\n", 1],
    ["has a space before a quote", 'A, "B"\n1,2\n', 1],
    ["has a quote that never closes", 'A,"B\n1,2\n', 1],
    ["is an empty file", "", 1],
  ])("resolves no columns when the header row %s", (_name, content, row) => {
    expect(refusal(content, { separator: ",", headerRow: row })).toBe(
      "columns_unresolved",
    );
  });
});

describe("B1 bounds come from the profile", () => {
  const lines = (count: number, line: string) =>
    Array.from({ length: count }, () => line).join("\n");

  it("accepts 10,000 rows and refuses 10,001, not counting the header or blank rows", () => {
    expect(read(`A\n\n${lines(10_000, "x")}\n\n`).rows).toHaveLength(10_000);
    expect(refusal(`A\n${lines(10_001, "x")}`)).toBe("rows_exceeded");
  });

  it("accepts 500,000 slots and refuses 500,001, counting explicit empty slots", () => {
    const row = `x${",".repeat(49)}`;

    expect(read(lines(10_000, row)).rows).toHaveLength(9999);
    expect(refusal(`${lines(10_000, row)},`)).toBe("slots_exceeded");
    expect(refusal(`${lines(10_000, row)}\n,`)).toBe("slots_exceeded");
  });

  it.each([
    ["one-byte", "x".repeat(32_768)],
    ["two-byte", "é".repeat(16_384)],
    ["four-byte", "🙂".repeat(8192)],
    ["quoted", `"${'""'.repeat(32_768)}"`],
  ])(
    "accepts a %s cell of 32,768 bytes and refuses one byte more",
    (_n, cell) => {
      expect(read(`A\n${cell}`).rows).toHaveLength(1);

      const over = cell.startsWith('"') ? `${cell.slice(0, -1)}x"` : `${cell}x`;

      expect(refusal(`A\n${over}`)).toBe("cell_exceeded");
    },
  );

  it("accepts 16,384 columns and refuses 16,385, in the header and in a row", () => {
    const widest = ",".repeat(16_383);

    expect(read(`A${widest}\nx`).columns).toHaveLength(16_384);
    expect(refusal(`A${widest},\nx`)).toBe("columns_exceeded");
    expect(refusal(`A\nx${widest},`)).toBe("columns_exceeded");
  });

  it("takes other limits from another profile", () => {
    const small: ImportTargetProfile = {
      ...d17Profile,
      id: "fixture-small",
      bounds: { maxRows: 1, maxSlots: 4, maxCellBytes: 3, maxColumns: 2 },
    };

    expect(refusal("A,B\n1,2", comma, small)).toBe("accepted");
    expect(refusal("A\n1\n2", comma, small)).toBe("rows_exceeded");
    expect(refusal("A,B\n1,2\n,", comma, small)).toBe("slots_exceeded");
    expect(refusal("A\nabcd", comma, small)).toBe("cell_exceeded");
    expect(refusal("A,B,C", comma, small)).toBe("columns_exceeded");
  });

  it("holds readText without a header row strictly to maxRows", () => {
    const small = {
      ...d17Profile,
      bounds: { ...d17Profile.bounds, maxRows: 2 },
    };

    expect(
      readText(sourceOf("a,1\nb,2\n"), { separator: ",", headerRow: 0 }, small),
    ).toMatchObject({
      ok: true,
      value: { rows: [{ ordinal: 1 }, { ordinal: 2 }] },
    });
    expect(
      readText(
        sourceOf("a,1\nb,2\nc,3\n"),
        { separator: ",", headerRow: 0 },
        small,
      ),
    ).toEqual({ ok: false, code: "rows_exceeded" });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses to run with a limit of %s",
    (maxRows) => {
      expect(() =>
        readText(sourceOf("A\n1"), comma, {
          ...d17Profile,
          bounds: { ...d17Profile.bounds, maxRows },
        }),
      ).toThrow(TypeError);
    },
  );
});

describe("B1 separator proposal", () => {
  const propose = (content: string | Uint8Array) =>
    proposeSeparator(sourceOf(content), { fileType: "csv" });

  it.each([
    [",", "Name,Note\nAda,a;b\nBo,c\n"],
    [";", "Name;Amount\nAda;1,50\nBo;2,75\nCy;3\n"],
    ["\t", "Name\tNote\nAda\tx, y\nBo\tz\n"],
  ])("proposes %j", (separator, content) => {
    expect(propose(content)).toEqual({ ok: true, value: separator });
  });

  it.each([
    ["one column", "Name\nAda\n"],
    ["two equally good separators", "A,B;C\n1,2;3\n"],
    ["an empty file", ""],
  ])("asks when the file has %s", (_name, content) => {
    expect(propose(content)).toEqual({ ok: true, value: null });
  });

  it("always asks for a TXT file", () => {
    expect(
      proposeSeparator(sourceOf("A,B\n1,2\n"), { fileType: "txt" }),
    ).toEqual({ ok: true, value: null });
  });

  it("looks at the first 64 KiB only, even when that splits a character", () => {
    const head = `A,B\n${"é,1\n".repeat(13_107)}`;

    expect(new TextEncoder().encode(head)).toHaveLength(65_539);
    expect(propose(`${head}${"a;b;c;d\n".repeat(50_000)}`)).toEqual({
      ok: true,
      value: ",",
    });
    expect(propose(`N,O\n${"x".repeat(65_531)}é,2\n`).ok).toBe(true);
  });

  it("reports an unknown encoding", () => {
    expect(propose(Uint8Array.from([0xc3, 0x28]))).toEqual({
      ok: false,
      code: "encoding_unknown",
    });
  });
});
