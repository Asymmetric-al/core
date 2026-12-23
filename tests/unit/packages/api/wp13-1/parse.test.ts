import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { parseImportChunk } from "../../../../../packages/api/src/admin/crm/imports/parse";
import type { Claim } from "../../../../../packages/api/src/admin/crm/imports/contract";
import type { UnvalidatedFields } from "../../../../../packages/api/src/shared/json-coerce";

const claim: Claim = {
  batch_id: "00000000-0000-4000-8000-000000000001",
  phase: "validate",
  attempt: 3,
  byte_offset: 1200,
  cursor: 51,
  object_key: null,
};

const donor = { kind: "donor", source: "src", external_id: "A", name: "Zoë" };
const json = JSON.stringify(donor);
const atLimit = json + " ".repeat(16_384 - Buffer.byteLength(json));

function hash(raw: string | Uint8Array) {
  return createHash("sha256").update(raw).digest("hex");
}

describe("import row byte boundaries", () => {
  it.each(["\n", "\r\n"])(
    "accepts 16 KiB before %j and hashes all bytes before LF",
    (delimiter) => {
      const bytes = Buffer.from(atLimit + delimiter);
      const result = parseImportChunk(claim, { bytes, eof: true });

      expect(result.p_next).toBe(1200 + 16_384 + delimiter.length);
      expect(result.p_eof).toBe(true);
      expect(result.p_rows[0]?.code).toBeNull();
      expect(result.p_rows).toEqual([
        {
          row_no: 52,
          raw_hash: hash(bytes.subarray(0, -1)),
          row: donor,
          code: null,
        },
      ]);
    },
  );

  it("rejects one byte over the limit without losing the next row", () => {
    const raw = `${atLimit} \r`;
    const bytes = Buffer.from(`${raw}\n${json}\n`);
    const result = parseImportChunk(claim, { bytes, eof: true });

    expect(result.p_next).toBe(1200 + bytes.length);
    expect(result.p_rows).toEqual([
      { row_no: 52, raw_hash: hash(raw), row: null, code: "row_too_large" },
      { row_no: 53, raw_hash: hash(json), row: donor, code: null },
    ]);
  });

  it("only discounts CR when its LF has arrived", () => {
    const bytes = Buffer.from(`${atLimit}\r`);
    expect(() => parseImportChunk(claim, { bytes, eof: false })).toThrow(
      "incomplete_range",
    );
    expect(parseImportChunk(claim, { bytes, eof: true }).p_rows).toEqual([
      { row_no: 52, raw_hash: hash(bytes), row: null, code: "row_too_large" },
    ]);
  });

  it("reports unchecked rows when a fresh read window cannot reach the next LF", () => {
    const prefix = Buffer.from(`${json}\r\n`);
    const fullRange = Buffer.alloc(262_144, "a");
    const file = Buffer.concat([prefix, fullRange, Buffer.from("a\n{\n")]);

    const first = parseImportChunk(claim, {
      bytes: file.subarray(0, 262_144),
      eof: false,
    });

    expect(first.p_eof).toBe(false);
    expect(first.p_next).toBe(1200 + prefix.length);
    expect(first.p_rows).toMatchObject([
      { row_no: 52, row: donor, code: null },
    ]);

    const next = parseImportChunk(
      { ...claim, byte_offset: first.p_next, cursor: 52 },
      {
        bytes: file.subarray(prefix.length, prefix.length + 262_144),
        eof: false,
      },
    );

    expect(next.p_eof).toBe(true);
    expect(next.p_next).toBe(first.p_next);
    expect(next.p_rows).toEqual([
      {
        row_no: 53,
        raw_hash: hash(fullRange),
        row: null,
        code: "row_too_large_remaining_rows_unchecked",
      },
    ]);
  });

  it("keeps an ordinary size rejection if EOF or LF closes the window", () => {
    const bytes = Buffer.alloc(262_144, "a");
    const final = parseImportChunk(claim, { bytes, eof: true });
    expect(final.p_rows[0]?.code).toBe("row_too_large");
    expect(final.p_eof).toBe(true);

    bytes[262_143] = 10;
    const complete = parseImportChunk(claim, { bytes, eof: false });
    expect(complete.p_rows[0]?.code).toBe("row_too_large");
    expect(complete.p_next).toBe(1200 + 262_144);
    expect(complete.p_eof).toBe(false);
  });
});

describe("imported donor type", () => {
  const parseOne = (row: UnvalidatedFields) =>
    parseImportChunk(claim, {
      bytes: Buffer.from(`${JSON.stringify(row)}\n`),
      eof: true,
    }).p_rows[0];

  it.each(["individual", "church", "foundation", "organization"])(
    "keeps the type %s a donor row carries",
    (type) => {
      expect(parseOne({ ...donor, type })).toMatchObject({
        row: { ...donor, type },
        code: null,
      });
    },
  );

  it("accepts a donor row with no type, or with null, and adds no value to it", () => {
    expect(parseOne(donor)?.row).toStrictEqual(donor);
    expect(parseOne({ ...donor, type: null })?.row).toStrictEqual({
      ...donor,
      type: null,
    });
  });

  it.each(["household", "Church", "", " church", 7, ["church"]])(
    "refuses the unknown type %j by the name of its field and keeps the row number",
    (type) => {
      expect(parseOne({ ...donor, type })).toMatchObject({
        row_no: 52,
        row: null,
        code: "invalid_donor_type",
      });
    },
  );

  it("keeps the general code when the type is not the only fault, or the row is not a donor", () => {
    expect(
      parseOne({ ...donor, type: "household", surprise: true })?.code,
    ).toBe("invalid_row");
    expect(
      parseOne({
        kind: "fund",
        source: "src",
        external_id: "F",
        name: "Water",
        restriction_class: "unrestricted",
        type: "church",
      })?.code,
    ).toBe("invalid_row");
  });
});
