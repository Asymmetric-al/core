import { describe, expect, it } from "vitest";

import { importProfiles } from "@asym/lib/import/profiles";
import { readFirstRows, readText } from "@asym/lib/import/text";
import type { ImportTargetProfile } from "@asym/lib/import/text";

import { comma, d17Profile, sourceOf } from "../issue-2083/fixtures";
import { collect, PART_SIZES, sourceOfParts } from "../issue-3649/in-parts";
import { utf16 } from "./files";

const encoder = new TextEncoder();

const upTo = (maxRowBytes: number): ImportTargetProfile => ({
  ...d17Profile,
  bounds: { ...d17Profile.bounds, maxRowBytes },
});

const once = (bytes: Uint8Array) => {
  const parts = [bytes];

  return () => parts.shift();
};

const staff: ImportTargetProfile = {
  ...importProfiles.current("staff-import"),
  fields: [],
};

const REFUSED = { ok: false, code: "row_exceeded" };

describe("#2558 the limit of one row", () => {
  it.each([
    ["the header row", "abcde,fghij\n1,2\n"],
    ["a data row", "a,b\n12345,67890\n"],
    ["a row above the header", "abcde,fghij\nName,Email\n1,2\n", 2],
    ["the last row without a line end", "a,b\n12345,67890"],
    ["a quoted cell with a line break", 'a,b\n12345,"67\n90"\n'],
    ["characters of two bytes", "a,b\nééé,éé\n"],
    ["characters of four bytes", "a,b\n😀,😀12\n"],
  ])(
    "accepts %s of exactly the limit and refuses one byte more",
    async (_name, content, headerRow = 1) => {
      const options = { ...comma, headerRow };

      expect(readText(sourceOf(content), options, upTo(10))).toMatchObject({
        ok: true,
      });
      expect(readText(sourceOf(content), options, upTo(9))).toEqual(REFUSED);

      for (const size of PART_SIZES) {
        await expect(
          collect(sourceOf(content), options, upTo(9), size),
        ).resolves.toEqual(REFUSED);
      }
    },
  );

  it("counts each row for itself", () => {
    expect(
      readText(sourceOf("aaaa,bbbb\ncccc,dddd\neeee,ffff\n"), comma, upTo(8)),
    ).toMatchObject({ ok: true });
  });

  it("holds the header row's reading to the same limit", async () => {
    const read = async (limit: number) =>
      await readFirstRows(
        { parts: sourceOfParts(once(encoder.encode("abcde,fghij\n"))).parts },
        { separator: "," },
        upTo(limit),
      );

    await expect(read(10)).resolves.toMatchObject({ ok: true });
    await expect(read(9)).resolves.toEqual(REFUSED);
  });

  it("reads on until ten rows are there, and closes the file then", async () => {
    const row = encoder.encode(`${"x".repeat(9000)},y\n`);
    const source = sourceOfParts(() => new Uint8Array(row));

    const read = await readFirstRows(
      { parts: source.parts },
      { separator: "," },
      staff,
    );

    expect(read).toMatchObject({ ok: true });
    expect(read.ok ? read.value.map(({ ordinal }) => ordinal) : []).toEqual(
      Array.from({ length: 10 }, (_value, index) => index + 1),
    );
    expect(source.taken()).toBeLessThan(200_000);
    expect(source.closed()).toBe(1);
  });

  it.each([
    [
      "a header of 5,003 columns",
      ["Heading of a column,".repeat(5002), "Last\n1,2\n"],
      5003,
    ],
    [
      "one row of just under the limit",
      [
        "x".repeat(90_000),
        `,${"y".repeat(90_000)}`.repeat(10),
        `,${"z".repeat(1_048_576 - 990_000)}`,
      ],
      12,
    ],
  ])("gives %s, not an empty file", async (_name, content, columns) => {
    const bytes = encoder.encode(content.join(""));

    const read = await readFirstRows(
      { parts: sourceOfParts(once(bytes)).parts },
      { separator: "," },
      staff,
    );

    expect(read.ok ? read.value[0]?.cells : []).toHaveLength(columns);
  });

  it.each([
    ["a very wide header", "", 2],
    ["a title above a very wide header", "Export of 1 May\n", 3],
  ])("reads %s in UTF-16 as it does in UTF-8", async (_name, title, count) => {
    const header = Array.from({ length: 16_000 }, () => "x".repeat(40)).join(
      ",",
    );

    const content = `${title}${header}\nAna,Reyes\n`;

    for (const bytes of [encoder.encode(content), utf16(content, "le")]) {
      const source = sourceOfParts(once(bytes));

      const read = await readFirstRows(
        { parts: source.parts },
        { separator: "," },
        staff,
      );

      expect(read.ok ? read.value.length : read).toBe(count);
    }
  });

  it("says so when the first row is just over the limit", async () => {
    const bytes = encoder.encode(
      `${"x".repeat(90_000)}${`,${"y".repeat(90_000)}`.repeat(10)},${"z".repeat(1_048_577 - 990_000)}\n1,2\n`,
    );

    const source = sourceOfParts(once(bytes));

    await expect(
      readFirstRows({ parts: source.parts }, { separator: "," }, staff),
    ).resolves.toEqual(REFUSED);
  });

  it("gives up on blank rows after the length of one row", async () => {
    const part = encoder.encode("\n".repeat(10_000));
    const source = sourceOfParts(() => new Uint8Array(part));

    await expect(
      readFirstRows({ parts: source.parts }, { separator: "," }, staff),
    ).resolves.toEqual(REFUSED);
    expect(source.taken()).toBeLessThan(1_300_000);
    expect(source.closed()).toBe(1);
  });

  it("stops a row that never ends before the row fills the memory", async () => {
    const part = encoder.encode("abcdefg,".repeat(1000));
    const source = sourceOfParts(() => new Uint8Array(part));

    const { readTextInParts } = await import("@asym/lib/import/text");

    const found = [];

    for await (const group of readTextInParts(
      { sourceRef: "ref-1", sourceDigest: "digest-1", parts: source.parts },
      comma,
      upTo(100_000),
    )) {
      found.push(group);
    }

    expect(found).toEqual([REFUSED]);
    expect(source.taken()).toBeLessThan(300_000);
    expect(source.closed()).toBe(1);
  });

  it("leaves a profile without the limit as it was", () => {
    expect(
      readText(sourceOf(`a,b\n${"x".repeat(30_000)},y\n`), comma, d17Profile),
    ).toMatchObject({ ok: true });
  });
});

describe("#2558 staff-import version 2", () => {
  it("adds the limit of one row and changes nothing else", () => {
    const { change: _one, ...first } = importProfiles.exact(
      "staff-import",
      "1",
    );

    const { change, ...second } = importProfiles.exact("staff-import", "2");

    expect(second).toEqual({
      ...first,
      version: "2",
      bounds: { ...first.bounds, maxRowBytes: 1_048_576 },
    });
    expect(change.changedValues).toEqual([
      { setting: "bounds.maxRowBytes", from: null, to: 1_048_576 },
    ]);
    expect(importProfiles.current("staff-import").version).toBe("2");
  });
});
