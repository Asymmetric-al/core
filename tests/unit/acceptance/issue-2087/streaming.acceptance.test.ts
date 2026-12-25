import { describe, expect, it } from "vitest";

import { readWorkbookInParts, readWorkbookSheets } from "@asym/lib/import/xlsx";
import { writeWorkbook } from "@asym/lib/xlsx";

import {
  groupsOf,
  inPieces,
  profileWith,
  read,
  row,
  rowsOf,
  sheetsOf,
  simpleRows,
  text,
  workbook,
} from "./harness";

async function bytesOf(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];

  for await (const part of stream) {
    parts.push(part);
  }

  return Buffer.concat(parts);
}

const largeRows = Array.from({ length: 3000 }, (_none, index) =>
  row(
    index + 1,
    text(`A${index + 1}`, `Zoë 𝒳 ${index}`),
    `<c r="C${index + 1}" t="s"><v>${index % 2}</v></c>`,
  ),
).join("");

const large = workbook({
  sheets: [{ rows: largeRows }, { rows: simpleRows }],
  strings: `<si><t>${"long ".repeat(100)}</t></si><si><t>b</t></si>`,
});

function watched(bytes: Uint8Array, size: number) {
  const seen = { closed: 0, taken: 0 };

  return {
    seen,
    parts: {
      [Symbol.asyncIterator]: () => {
        const pieces = inPieces(bytes, size);

        return {
          next: () => {
            seen.taken += 1;

            return pieces.next();
          },
          return: () => {
            seen.closed += 1;

            return Promise.resolve({ done: true as const, value: undefined });
          },
        };
      },
    },
  };
}

const facts = { sourceRef: "ref", sourceDigest: "digest" };
const options = { sheet: 1, headerRow: 1 };

describe("#2087 reading in parts", () => {
  it("gives the same rows in the same groups for every size of a part", async () => {
    const whole = await read(large, profileWith(), { size: large.length });

    expect(whole).toMatchObject({ code: "read", text: { rowCount: 2999 } });
    expect(whole.code === "read" && whole.groups.length).toBeGreaterThan(1);

    for (const size of [1, 7, 65_536]) {
      await expect(read(large, profileWith(), { size })).resolves.toEqual(
        whole,
      );
    }
  });

  it("gives the same rows for a file that is already in memory", async () => {
    const { buffer } = large;
    const inside = new Uint8Array(buffer, large.byteOffset, large.length);
    const rows: unknown[] = [];

    for await (const group of readWorkbookInParts(
      { ...facts, bytes: inside },
      options,
      profileWith(),
    )) {
      rows.push(
        ...(group.ok && group.value.kind === "rows" ? group.value.rows : []),
      );
    }

    expect(rows).toEqual(await rowsOf(large));
    await expect(
      readWorkbookSheets(
        { bytes: inside },
        profileWith({}, { maxFileBytes: large.length - 1 }),
      ),
    ).resolves.toEqual({ ok: false, code: "file_too_large" });
  });

  it("copies a part, so that a source may use its memory again", async () => {
    async function* reused() {
      const memory = new Uint8Array(64);

      for await (const piece of inPieces(large, 64)) {
        memory.fill(0);
        memory.set(piece);

        yield memory.subarray(0, piece.length);
      }
    }

    await expect(
      readWorkbookSheets({ parts: reused() }, profileWith()),
    ).resolves.toEqual(await sheetsOf(large));
  });

  it("stops a source that never ends at the limit of the file, and closes it", async () => {
    const { seen, parts } = watched(large, 100);
    const profile = profileWith({}, { maxFileBytes: 1000 });

    await expect(readWorkbookSheets({ parts }, profile)).resolves.toEqual({
      ok: false,
      code: "file_too_large",
    });
    expect(seen).toEqual({ closed: 1, taken: 11 });
  });

  it("passes the error of a source on", async () => {
    async function* broken() {
      yield* inPieces(large.subarray(0, 100));

      throw new Error("The download stopped");
    }

    const groups = readWorkbookInParts(
      { ...facts, parts: broken() },
      options,
      profileWith(),
    );

    await expect(groups.next()).rejects.toThrow("The download stopped");
  });

  it("gives rows before a fault further on, and never an end after it", async () => {
    const late = workbook({
      sheets: [{ rows: `${largeRows}<row r="1"/>` }],
      strings: `<si><t>${"long ".repeat(100)}</t></si><si><t>b</t></si>`,
    });

    const reading = await read(late);

    expect(reading.code).toBe("workbook_damaged");
    expect("rowsBefore" in reading && reading.rowsBefore).toBeGreaterThan(0);
  });

  it("lets the caller leave after the first group", async () => {
    const groups = groupsOf(large);

    await expect(groups.next()).resolves.toMatchObject({
      done: false,
      value: { ok: true },
    });
    await groups.return();
    await expect(groups.next()).resolves.toEqual({
      done: true,
      value: undefined,
    });
  });
});

describe("#2087 workbooks that Core writes", () => {
  it("reads every value back, character for character", async () => {
    const values = [
      "00123",
      "=SUM(A1:A2)",
      "+44 0123",
      "  spaces  ",
      "a\tb\nc\r\nd\re",
      "&<>\"'",
      "_x000D_",
      "_x005F_x0041_",
      "_xD83D_",
      "Zoë 𝒳 😀 عربي 中文",
      "\u0001\u001F\uFFFE\uFFFF",
      "12345678901234567890",
      "x".repeat(32_767),
    ];

    const bytes = await bytesOf(
      writeWorkbook([
        {
          name: "Ada's & Zoë",
          columns: [{ header: "Value" }, { header: "Empty" }, { header: "=H" }],
          rows: values.map((value) => [value, "", value]),
        },
      ]),
    );

    const reading = await read(bytes);

    expect(reading).toMatchObject({
      text: {
        sheet: { name: "Ada's & Zoë" },
        columns: [
          { header: "Value", empty: false },
          { header: "Empty", empty: true },
          { header: "=H", empty: false },
        ],
      },
    });
    expect((await rowsOf(bytes)).map(({ cells }) => cells)).toEqual(
      values.map((value) => [value, "", value]),
    );
  });
});
