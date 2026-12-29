import { array, assert, asyncProperty, constantFrom } from "fast-check";
import { describe, expect, it } from "vitest";

import {
  openCleanFile,
  readFacts,
  readFileStart,
  readHeadings,
} from "../../../../packages/api/src/admin/imports-migration/import-files";
import { CARD_NUMBERS } from "../issue-2559/values";
import { readDirectly } from "./direct-columns";
import { windows1252 } from "./files";
import { memoryCustody } from "./memory-custody";

const [CARD = ""] = CARD_NUMBERS;
const PART_BYTES = 65_536;
const file = { tenantId: "tenant-1", fileId: "file-1" };

async function openFile(
  content: string | Uint8Array,
  encoding?: "windows-1252",
  keep?: () => Promise<void>,
) {
  const bytes = Buffer.from(content);
  const { custody, files } = memoryCustody();
  files.set(`${file.tenantId}/${file.fileId}`, { bytes });

  const sealed = await custody.finish(file);

  const opened = await openCleanFile(
    { custody },
    {
      tenantId: file.tenantId,
      id: file.fileId,
      state: "clean",
      type: "csv",
      receivedBytes: bytes.length,
      profile: { id: "staff-import", version: "2" },
      readRevision: 1,
      importRevision: 1,
      readFor: "person-1",
      stopped: undefined,
      separator: ",",
      encoding,
      encodingConfirmed: false,
      rowCount: undefined,
      columnEnds: undefined,
      samples: undefined,
      sheets: undefined,
      sheet: undefined,
      formulaCells: undefined,
      ...sealed,
    },
    [],
    keep,
  );

  if ("outcome" in opened) {
    throw new Error(opened.code);
  }

  return opened;
}

async function readInBackground(
  content: string | Uint8Array,
  encoding?: "windows-1252",
  keep?: () => Promise<void>,
) {
  const bytes = Buffer.from(content);
  const opened = await openFile(bytes, encoding, keep);
  const facts = await readFacts(opened);

  if ("outcome" in facts) {
    throw new Error(facts.code);
  }

  if (!("samples" in facts)) {
    throw new TypeError("A text file gives samples");
  }

  const direct = await readDirectly(
    bytes,
    { separator: ",", encoding },
    opened.accepted.target,
  );

  return { ...facts, direct, isLong: bytes.length > 2 * PART_BYTES };
}

const PEOPLE = ["Export of May 2025", "ID,Name,Born,Reference", ""];

const rows = (count: number) =>
  Array.from(
    { length: count },
    (_value, index) =>
      `0${1000 + index},Person ${index},${(index % 28) + 1}/0${(index % 9) + 1}/1980,A-${index}`,
  );

describe("#2558 what the background read finds below each possible row of names", () => {
  it.each(["wide", "blank"])(
    "finds the same headings after many %s rows as the full read",
    async (kind) => {
      const wide = Array.from({ length: 10 }, () => "x".repeat(70_000)).join(
        ",",
      );

      const prefix =
        kind === "wide"
          ? [wide, wide, wide, ""].join("\n")
          : "\n".repeat(1_150_000);

      const row = kind === "wide" ? 4 : 1_150_001;

      const headerRead: unknown = expect.arrayContaining([
        expect.objectContaining({ row, rowCount: 1 }),
      ]);

      const firstRow: unknown = expect.arrayContaining([
        expect.objectContaining({ row, cells: ["Name", "Email"] }),
      ]);

      const opened = await openFile(`${prefix}Name,Email\nAda,a@example.org\n`);
      await expect(readFacts(opened)).resolves.toMatchObject({
        headerReads: headerRead,
      });
      await expect(readFileStart(opened, ",")).resolves.toMatchObject({
        rows: firstRow,
      });
      await expect(
        readHeadings(opened, { separator: ",", headerRow: row }, 2),
      ).resolves.toEqual(["Name", "Email"]);
    },
  );

  it("reports a heading over the limit as a limit", async () => {
    const opened = await openFile("Name,Email\nAda,abc\n");
    const { accepted } = opened;
    const { target } = accepted;

    const limited = {
      ...opened,
      accepted: {
        ...accepted,
        target: { ...target, bounds: { ...target.bounds, maxRowBytes: 8 } },
      },
    };

    await expect(
      readHeadings(limited, { separator: ",", headerRow: 1 }, 2),
    ).resolves.toMatchObject({ code: "file_over_limits" });
  });

  it("judges the row limit below each possible header", async () => {
    const readAtLimit = async (count: number) => {
      const opened = await openFile(
        `Name,Email\n${"Ada,a@example.org\n".repeat(count)}`,
      );

      const { accepted } = opened;
      const { target } = accepted;

      return await readFacts({
        ...opened,
        accepted: {
          ...accepted,
          target: { ...target, bounds: { ...target.bounds, maxRows: 4 } },
        },
      });
    };

    const fits: unknown = expect.arrayContaining([
      expect.objectContaining({ row: 1, rowCount: 4 }),
    ]);

    const nextRowFits: unknown = expect.arrayContaining([
      { row: 1, code: "rows_exceeded" },
      expect.objectContaining({ row: 2, rowCount: 4 }),
    ]);

    await expect(readAtLimit(4)).resolves.toMatchObject({
      rowCount: 5,
      headerReads: fits,
    });
    await expect(readAtLimit(5)).resolves.toMatchObject({
      rowCount: 6,
      headerReads: nextRowFits,
    });
    await expect(readAtLimit(14)).resolves.toEqual({
      outcome: "refused",
      code: "rows_exceeded",
    });
  });

  it.each([
    ["one part", 40],
    ["many parts", 6000],
  ])("is the same as a read of %s for that row alone", async (_, count) => {
    const lines = [...PEOPLE, ...rows(count)];
    lines.splice(-2, 0, "77,Lost Zeros,1980-02-01,1.5E+10");

    const { headerReads, direct, isLong } = await readInBackground(
      lines.join("\n"),
    );

    expect(isLong).toBe(count > 1000);
    expect(headerReads).toHaveLength(10);
    expect(headerReads).toEqual(direct);
    expect(headerReads[1]).toMatchObject({
      row: 2,
      rowCount: count + 1,
      columns: [
        { found: { ids: { lostZeros: { count: 1, rows: [count + 2] } } } },
        {},
        { header: "Born", found: { dates: { readable: count + 1 } } },
        { found: { ids: { scientific: { count: 1, rows: [count + 2] } } } },
      ],
    });
  });

  it("knows a doubtful value that stands in the last part only", async () => {
    const { headerReads, direct, isLong } = await readInBackground(
      [...PEOPLE, ...rows(6000), `09999,Ana,1/2/1980,${CARD}`].join("\n"),
    );

    expect(isLong).toBe(true);
    expect(headerReads).toEqual(direct);
    expect(headerReads[1]).toMatchObject({
      columns: [
        { found: { doubt: null } },
        { found: { doubt: null } },
        { found: { doubt: null } },
        {
          found: { doubt: { count: 1, rows: [6004], kinds: ["card_number"] } },
        },
      ],
    });
  });

  it.each([
    [
      "values that stand above the row of names",
      `Name,Order\nAna,${CARD}\nFirst name,Reference\nBen,A-1\nCora,`,
    ],
    [
      "refused columns and rows that don't line up",
      "Bank,,\nName,Account,SSN\nAna,123456,x\nBen,3/4/2020\nCora,1,2,3",
    ],
    ["a quotation mark that never ends", 'Name,"Born\nAna,1/2/1980'],
    ["columns without a name", "Card,,\nName,,\nAna,1,\nBen,,\n"],
    [
      "a number that lost its zeros below fewer rows",
      "ID,X\n0012,a\n7,b\n13,c\n0045,d\n8,e",
    ],
    [
      "many numbers that lost their zeros, the first of them near the top",
      `ID\n0012\n9\n${"7\n".repeat(20)}`,
    ],
    [
      "two kinds of doubtful values, in the order they stand in",
      `Name,Order\nAna,900-12-3456\nBen,${CARD}`,
    ],
    [
      "decimal numbers",
      "ID,Born\n12.0,13/01/1980\n13.0,01/02/1980\n14.0,02/14/1980",
    ],
    ["one row", "Name,Email"],
    ["no row at all", " \n,\n"],
  ])("is the same for %s", async (_, content) => {
    const { headerReads, direct } = await readInBackground(content);

    expect(headerReads).toEqual(direct);
  });

  it("is the same for any small file", async () => {
    const cell = constantFrom(
      "",
      " ",
      "Name",
      "SSN",
      "Card",
      "CVV",
      "Account",
      "007",
      "12",
      "4",
      "12.0",
      "1.5E+10",
      "3/4/2020",
      "5/6/2021",
      "13/4/2020",
      "2020-04-03",
      "4 May 2020",
      "123456",
      CARD,
      '"',
    );

    await assert(
      asyncProperty(
        array(array(cell, { minLength: 1, maxLength: 4 }), {
          minLength: 1,
          maxLength: 14,
        }).filter((table) => table.flat().some((typed) => typed !== "")),
        async (table) => {
          const { headerReads, direct } = await readInBackground(
            table.map((cells) => `${cells.join(",")}\n`).join(""),
          );

          expect(headerReads).toEqual(direct);
        },
      ),
      { numRuns: 400, seed: 2558 },
    );
  });

  it("leaves a column without a name and without a value out of the stored ones", async () => {
    const { headerReads } = await readInBackground(
      "SSN,Name,,\nx,Ana,1,\ny,Ben,2,",
    );

    expect(headerReads[0]).toMatchObject({
      columns: [
        { column: 1, refused: { kind: "ssn", because: "name" } },
        { column: 2, header: "Name" },
        {
          column: 3,
          empty: false,
          refused: { kind: "ssn", because: "around" },
        },
      ],
    });
    expect(headerReads[0]).toHaveProperty("columns.length", 3);
  });

  it("keeps its lease while it judges the rows, after the last byte is read", async () => {
    let kept = 0;

    await readInBackground(
      [...PEOPLE, ...rows(3)].join("\n"),
      undefined,
      async () => {
        kept += 1;
        await Promise.resolve();
      },
    );

    expect(kept).toBe(6);
  });

  it("says that a file without a byte has no rows", async () => {
    await expect(readInBackground("")).rejects.toThrow("nothing_to_add");
  });

  it("shows no long number in the examples of uncertain letters", async () => {
    const { samples } = await readInBackground(
      windows1252(`Name,Note\nZo\u00EB,Card ${CARD} of M\u00FCller`),
      "windows-1252",
    );

    expect(samples).toEqual([
      "Zo\u00EB",
      `Card ${"\u2022".repeat(16)} of M\u00FCller`,
    ]);
  });
});
