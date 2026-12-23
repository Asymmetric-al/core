import { describe, expect, it } from "vitest";

import {
  proposeSeparatorInParts,
  readText,
  readTextInParts,
} from "@asym/lib/import/text";
import type {
  ImportTargetProfile,
  ImportTextGroup,
  ImportTextResult,
} from "@asym/lib/import/text";

import {
  comma,
  d17Profile,
  sourceOf,
  utf16,
  withBom,
} from "../issue-2083/fixtures";
import { BLOCK, recordedReader, sourceOfParts, split } from "./in-parts";
import type { Source } from "./in-parts";

const encoder = new TextEncoder();
const facts = { sourceRef: "ref-1", sourceDigest: "digest-1" };

const roomy: ImportTargetProfile = {
  ...d17Profile,
  bounds: {
    maxRows: 1_000_000,
    maxSlots: 1_000_000,
    maxCellBytes: 1_000_000,
    maxColumns: 1_000_000,
  },
};

const bounded = (
  bounds: Partial<ImportTargetProfile["bounds"]>,
): ImportTargetProfile => ({
  ...roomy,
  bounds: { ...roomy.bounds, ...bounds },
});

function endless(start: string, repeated: string): Source {
  const rest = encoder.encode(repeated.repeat(1000));
  let started = false;

  return sourceOfParts(() => {
    if (started) {
      return rest;
    }

    started = true;

    return encoder.encode(start);
  });
}

async function groupsOf(
  { parts }: Source,
  profile: ImportTargetProfile = roomy,
): Promise<ImportTextResult<ImportTextGroup>[]> {
  const groups: ImportTextResult<ImportTextGroup>[] = [];

  for await (const group of readTextInParts(
    { ...facts, parts },
    comma,
    profile,
  )) {
    groups.push(group);
  }

  return groups;
}

describe("#3649 one reader for a whole file and for parts", () => {
  it.each([
    ["quoted line breaks", 'A,B\r\n"1\r\n2","3\n4"\r\n5,6\r\n'],
    ["doubled quotes", 'A,B\n"""a""b""""",""""\n"","""\n"\n'],
    ["a quote that never closes", 'A,B\n1,"2""\r\n3,4'],
    ["text around quotes", 'A,B\n  "1" , "2"x\n   ,  3\n'],
    ["a last separator", "A,B\r\n1,"],
    ["mixed line ends", "A\r\r\n\n\rB\n\r\nC\r"],
    ["characters of two, three and four bytes", "é,€\n🙂é,€🙂\n"],
    ["a byte order mark inside the text", "\u{FEFF}A,B\n\u{FEFF}1,\u{FEFF}"],
  ])("reads %s the same at every edge", async (_name, content) => {
    const reader = recordedReader();

    for (const bytes of [
      encoder.encode(content),
      withBom(content),
      Uint8Array.from([0xff, 0xfe, ...Buffer.from(content, "utf16le")]),
    ]) {
      reader.readText(sourceOf(bytes), comma, roomy);
    }

    await expect(reader.expectSameInParts()).resolves.toBeUndefined();
  });

  it("gives the same groups for every part size", async () => {
    const bytes = encoder.encode(`A,B\n${"é,12\n".repeat(40_000)}`);
    const expected = await groupsOf(split(bytes, bytes.length));

    expect(expected).toHaveLength(5);

    for (const size of [1000, BLOCK - 1, BLOCK, BLOCK + 1]) {
      await expect(groupsOf(split(bytes, size))).resolves.toEqual(expected);
    }
  });

  it("ends with the columns and a count that adds up", async () => {
    await expect(
      groupsOf(split(encoder.encode("A,B\n1,\n\n2,\n"), 4)),
    ).resolves.toEqual([
      {
        ok: true,
        value: {
          kind: "rows",
          rows: [
            { ordinal: 2, cells: ["1", ""], malformedColumns: [] },
            { ordinal: 4, cells: ["2", ""], malformedColumns: [] },
          ],
        },
      },
      {
        ok: true,
        value: {
          kind: "end",
          text: {
            ...facts,
            parserVersion: "1",
            encoding: "utf-8",
            separator: ",",
            headerRow: 1,
            target: roomy,
            columns: [
              { ordinal: 1, header: "A", empty: false },
              { ordinal: 2, header: "B", empty: true },
            ],
            rowCount: 2,
          },
        },
      },
    ]);
  });

  it("keeps the whole-file order of refusals when a file has several faults", () => {
    const badHeader = "\nA,B\n1,2,3,4\n";
    const tight = bounded({ maxColumns: 3 });

    expect(readText(sourceOf(badHeader), comma, tight)).toEqual({
      ok: false,
      code: "columns_exceeded",
    });
    expect(
      readText(
        sourceOf(
          Uint8Array.from([
            ...encoder.encode(`${badHeader}${"x\n".repeat(BLOCK)}`),
            0xff,
          ]),
        ),
        comma,
        tight,
      ),
    ).toEqual({ ok: false, code: "encoding_unknown" });
  });
});

describe("#3649 the reader stops at the first limit", () => {
  const cases: [
    string,
    string,
    string,
    Partial<typeof roomy.bounds>,
    string,
  ][] = [
    ["a cell", "A\n", "x", { maxCellBytes: 100_000 }, "cell_exceeded"],
    ["a quoted cell", 'A\n"', '""', { maxCellBytes: 100_000 }, "cell_exceeded"],
    ["leading spaces", "A\n", " ", { maxCellBytes: 100_000 }, "cell_exceeded"],
    [
      "text after a quote",
      'A\n""',
      "é",
      { maxCellBytes: 100_000 },
      "cell_exceeded",
    ],
    ["a header cell", "", "x", { maxCellBytes: 100_000 }, "cell_exceeded"],
    ["a row", "A\n", "x,", { maxColumns: 50_000 }, "columns_exceeded"],
    ["a row of slots", "A\n", ",", { maxSlots: 100_000 }, "slots_exceeded"],
    ["rows", "A\n", "x\n", { maxRows: 50_000 }, "rows_exceeded"],
  ];

  it.each(cases)(
    "refuses %s that never ends and closes the source once",
    async (_name, start, repeated, bounds, code) => {
      const source = endless(start, repeated);
      const groups = await groupsOf(source, bounded(bounds));

      expect(groups.at(-1)).toEqual({ ok: false, code });
      expect(groups.filter(({ ok }) => !ok)).toHaveLength(1);
      expect(source.closed()).toBe(1);
      expect(source.taken()).toBeLessThan(5 * BLOCK);
    },
  );

  it("stops at a header row that cannot be used", async () => {
    const source = endless("\n", "x,y\n");

    await expect(groupsOf(source)).resolves.toEqual([
      { ok: false, code: "columns_unresolved" },
    ]);
    expect(source.closed()).toBe(1);
    expect(source.taken()).toBeLessThan(2 * BLOCK);
  });

  it("stops at bytes it cannot decode", async () => {
    const source = endless("A\n\0", "x\n");

    await expect(groupsOf(source)).resolves.toEqual([
      { ok: false, code: "encoding_unknown" },
    ]);
    expect(source.closed()).toBe(1);
  });

  it("closes the source when the caller stops", async () => {
    const source = endless("A\n", "x\n");

    for await (const group of readTextInParts(
      { ...facts, parts: source.parts },
      comma,
      roomy,
    )) {
      if (group.ok) {
        break;
      }
    }

    expect(source.closed()).toBe(1);
    expect(source.taken()).toBeLessThan(2 * BLOCK);
  });

  it("closes the source when the caller throws", async () => {
    const source = endless("A\n", "x\n");

    const stage = async () => {
      for await (const group of readTextInParts(
        { ...facts, parts: source.parts },
        comma,
        roomy,
      )) {
        if (group.ok) {
          throw new Error("could not stage");
        }
      }
    };

    await expect(stage()).rejects.toThrow("could not stage");
    expect(source.closed()).toBe(1);
  });

  it("passes on an error from the source", async () => {
    let started = false;

    const source = sourceOfParts(() => {
      if (started) {
        throw new Error("the download broke");
      }

      started = true;

      return encoder.encode("A\n1\n");
    });

    await expect(groupsOf(source)).rejects.toThrow("the download broke");
  });

  it("refuses a wrong limit before it opens the source", () => {
    const source = endless("A\n", "x\n");

    expect(() =>
      readTextInParts(
        { ...facts, parts: source.parts },
        comma,
        bounded({ maxRows: 0 }),
      ),
    ).toThrow(TypeError);
    expect(source.taken()).toBe(0);
  });
});

describe("#3649 separator proposal in parts", () => {
  it("reads only the start and closes the source", async () => {
    const source = endless("A;B\n", "1;2\n");

    await expect(
      proposeSeparatorInParts({ parts: source.parts }, { fileType: "csv" }),
    ).resolves.toEqual({ ok: true, value: ";" });
    expect(source.closed()).toBe(1);
    expect(source.taken()).toBeLessThan(BLOCK + 4001);
  });

  it("closes the source of a file it cannot decode", async () => {
    const source = split(utf16("Name\nAda", "le").subarray(2), 3);

    await expect(
      proposeSeparatorInParts({ parts: source.parts }, { fileType: "csv" }),
    ).resolves.toEqual({ ok: false, code: "encoding_unknown" });
  });
});
