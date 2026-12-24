import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import { z } from "zod";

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

describe("the explanation of a row the parser rejects", () => {
  const gift = {
    kind: "gift",
    source: "src",
    external_id: "G",
    donor_ref: "ext:A",
    gift_date: "2026-05-31",
    currency: "usd",
    amount: "500",
    is_anonymous: false,
    lines: [{ kind: "fund", target_ref: "ext:F", amount: "500" }],
  };

  const fund = {
    kind: "fund",
    source: "src",
    external_id: "F",
    name: "Water",
    restriction_class: "unrestricted",
  };

  const worker = {
    kind: "worker",
    source: "src",
    external_id: "W",
    legal_name: "Ana Example",
  };

  function parseText(raw: string) {
    const [row] = parseImportChunk(claim, {
      bytes: Buffer.from(`${raw}\n`),
      eof: true,
    }).p_rows;

    return row;
  }

  const explain = (row: unknown) => {
    const parsed = parseText(JSON.stringify(row));

    return [parsed?.code, parsed?.detail];
  };

  it.each([
    [
      "a field this kind of row can't have",
      { ...donor, phone: "555" },
      { reason: "unknown_field" },
    ],
    [
      "a field a gift's second line can't have",
      { ...gift, lines: [gift.lines[0], { ...gift.lines[0], note: "x" }] },
      { field: "lines.2", reason: "unknown_field" },
    ],
    [
      "a missing field",
      { ...gift, gift_date: undefined },
      { field: "gift_date", reason: "missing" },
    ],
    [
      "a missing field of a line",
      { ...gift, lines: [{ kind: "fund", target_ref: "ext:F" }] },
      { field: "lines.1.amount", reason: "missing" },
    ],
    [
      "a value outside the list",
      { ...fund, restriction_class: "permanent" },
      { field: "restriction_class", reason: "not_allowed" },
    ],
    [
      "a number where text belongs",
      { ...gift, amount: 500 },
      { field: "amount", reason: "wrong_type" },
    ],
    [
      "text where true or false belongs",
      { ...gift, is_anonymous: "false" },
      { field: "is_anonymous", reason: "wrong_type" },
    ],
    [
      "an empty field where text belongs",
      { ...donor, name: null },
      { field: "name", reason: "wrong_type" },
    ],
    [
      "a gift with no lines",
      { ...gift, lines: [] },
      { field: "lines", reason: "count" },
    ],
    [
      "a gift with 21 lines",
      { ...gift, lines: Array.from({ length: 21 }, () => gift.lines[0]) },
      { field: "lines", reason: "count" },
    ],
    [
      "a kind Core doesn't know",
      { ...donor, kind: "person" },
      { field: "kind", reason: "not_allowed" },
    ],
    [
      "a missing kind",
      { ...donor, kind: undefined },
      { field: "kind", reason: "missing" },
    ],
    [
      "a kind that isn't text",
      { ...donor, kind: 7 },
      { field: "kind", reason: "wrong_type" },
    ],
    ["a row that is a list", [donor], { reason: "wrong_type" }],
  ])("names %s", (_label, row, detail) => {
    expect(explain(row)).toEqual(["invalid_row", detail]);
  });

  it("names a donor's type and keeps its own code", () => {
    expect(explain({ ...donor, type: "household" })).toEqual([
      "invalid_donor_type",
      { field: "type", reason: "not_allowed" },
    ]);
    expect(explain({ ...donor, type: 7 })).toEqual([
      "invalid_donor_type",
      { field: "type", reason: "not_allowed" },
    ]);
  });

  it("names the field that appears twice", () => {
    const row = parseText(
      `${json.slice(0, -1)},"email":"a@example.test","email":"b@example.test"}`,
    );

    expect([row?.code, row?.detail]).toEqual([
      "duplicate_field",
      { field: "email", reason: "repeated" },
    ]);

    const inLine = parseText(
      JSON.stringify(gift).replace(
        '"target_ref"',
        '"kind":"fund","target_ref"',
      ),
    );

    expect([inLine?.code, inLine?.detail]).toEqual([
      "duplicate_field",
      { field: "kind", reason: "repeated" },
    ]);
  });

  it("does not name a repeated field that no row can have", () => {
    const row = parseText(
      `{"name":{"Philippa":1,"Philippa":2},${json.slice(1)}`,
    );

    expect([row?.code, row?.detail]).toEqual([
      "duplicate_field",
      { reason: "repeated" },
    ]);
  });

  it("adds nothing to an accepted row, or to a row it can't read at all", () => {
    expect(parseText(json)).not.toHaveProperty("detail");
    expect(parseText("{")).toMatchObject({ code: "invalid_json" });
    expect(parseText("{")).not.toHaveProperty("detail");
    expect(parseText(`${atLimit}  `)).not.toHaveProperty("detail");
  });

  it("leaves out text the database can't store", () => {
    const nul = "a\u0000b";
    const lone = "a\uD800b";

    expect(explain({ ...donor, name: nul })).toEqual([
      "invalid_row",
      { field: "name", reason: "characters" },
    ]);
    expect(explain({ ...donor, [nul]: "x" })).toEqual([
      "invalid_row",
      { reason: "unknown_field" },
    ]);
    expect(explain({ ...donor, [lone]: "x" })).toEqual([
      "invalid_row",
      { reason: "unknown_field" },
    ]);
    expect(explain({ ...donor, type: nul })).toEqual([
      "invalid_donor_type",
      { field: "type", reason: "not_allowed" },
    ]);
    expect(explain({ ...donor, type: lone })).toEqual([
      "invalid_donor_type",
      { field: "type", reason: "not_allowed" },
    ]);
  });

  it("never sends a word of the file, whichever field of whichever kind holds it", () => {
    const word = "Philippa";
    const forms = [word, [word], { [word]: word }];
    const [line] = gift.lines;
    const notes: unknown[] = [];

    for (const row of [worker, fund, donor, gift]) {
      const changes = [
        { [word]: word },
        ...Object.keys(row).flatMap((field) =>
          forms.map((form) => ({ [field]: form })),
        ),
        ...Object.keys({ ...line, [word]: word }).flatMap((field) =>
          forms.map((form) => ({ lines: [{ ...line, [field]: form }] })),
        ),
      ];

      for (const change of changes) {
        const parsed = parseText(JSON.stringify({ ...row, ...change }));

        if (parsed?.code) {
          notes.push(parsed.detail);
        }
      }
    }

    expect(notes.length).toBeGreaterThan(80);
    expect(JSON.stringify(notes)).not.toContain(word);
    expect(
      notes.every(
        (note) => !Object.hasOwn(z.looseObject({}).parse(note), "value"),
      ),
    ).toBe(true);
  });
});
