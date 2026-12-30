import { afterEach, describe, expect, it } from "vitest";

import { assertPlanCurrent, buildPlan } from "@asym/lib/import/text";
import type {
  ImportColumnDecision,
  ImportPlan,
  ImportPlanInputs,
  ImportPlanReview,
  ImportText,
} from "@asym/lib/import/text";

import { recordedReader } from "../issue-3649/in-parts";
import { comma, d17Profile, sourceOf } from "./fixtures";

const { readText, expectSameInParts } = recordedReader();

afterEach(expectSameInParts);

const revisions = { catalog: "catalog-1", policy: "policy-1" };

const field = (column: number, key: string): ImportColumnDecision => ({
  column,
  field: key,
});

const leftOut = (column: number): ImportColumnDecision => ({
  column,
  field: null,
});

function review(
  columns: readonly ImportColumnDecision[],
  excludedRows: readonly number[] = [],
): ImportPlanReview {
  return { mapping: { version: "map-1", columns }, excludedRows, revisions };
}

function read(content: string): ImportText {
  const result = readText(sourceOf(content), comma, d17Profile);

  if (!result.ok) {
    throw new Error(result.code);
  }

  return result.value;
}

function plan(content: string, decisions: ImportPlanReview): ImportPlan {
  const result = buildPlan(read(content), decisions);

  if (!result.ok) {
    throw new Error(result.code);
  }

  return result.value;
}

const contacts = "Name,Email,Email,Notes\nAda,a@x.org,b@x.org,private\nBo,,,\n";

const contactReview = review([
  field(1, "label"),
  field(2, "email"),
  field(3, "email"),
  leftOut(4),
]);

describe("B2 whole-file mapping", () => {
  it("proposes one effect for each mapped value, by column number", () => {
    expect(plan(contacts, contactReview).rows).toEqual([
      {
        ordinal: 2,
        disposition: "proposed",
        effects: [
          { field: "label", column: 1, value: "Ada" },
          { field: "email", column: 2, value: "a@x.org" },
          { field: "email", column: 3, value: "b@x.org" },
        ],
        problems: [],
        warnings: [],
      },
      {
        ordinal: 3,
        disposition: "proposed",
        effects: [{ field: "label", column: 1, value: "Bo" }],
        problems: [],
        warnings: [],
      },
    ]);
  });

  it.each([
    ["has no decision", [field(1, "label"), field(2, "email"), leftOut(4)]],
    [
      "names a field the profile does not have",
      [field(1, "label"), field(2, "email"), field(3, "gift"), leftOut(4)],
    ],
    [
      "has two decisions",
      [...contactReview.mapping.columns, field(3, "phone")],
    ],
    [
      "is not in the file",
      [...contactReview.mapping.columns, field(5, "phone")],
    ],
  ])("makes no plan while a column %s", (_name, columns) => {
    expect(buildPlan(read(contacts), review(columns))).toEqual({
      ok: false,
      code: "columns_unresolved",
    });
  });

  it("asks for no decision on an empty column", () => {
    expect(
      plan("Name,Fax\nAda,\n", review([field(1, "label")])).rows,
    ).toHaveLength(1);
  });

  it("finds a column whose only value is in the last row", () => {
    const content = `Name,Fax\n${"Ada,\n".repeat(9999)}Ada,1`;

    expect(buildPlan(read(content), review([field(1, "label")])).ok).toBe(
      false,
    );
  });

  it("finds an error in row 9,999", () => {
    const content = `Name\n${"Ada\n".repeat(9998)}Ada,extra\nBo\n`;
    const { rows } = plan(content, review([field(1, "label")]));

    expect(
      rows.filter((row) => row.disposition === "needs_correction"),
    ).toEqual([
      {
        ordinal: 10_000,
        disposition: "needs_correction",
        effects: [],
        problems: [
          { code: "extra_cell", column: 2, field: null, value: "extra" },
        ],
        warnings: [],
      },
    ]);
  });

  it("keeps every conflicting value and picks none", () => {
    const { rows } = plan(
      "Name,Label\nAda,Bo\nCy,Cy\nDi,\n",
      review([field(1, "label"), field(2, "label")]),
    );

    expect(rows[0]).toMatchObject({
      disposition: "needs_correction",
      effects: [],
      problems: [
        { code: "conflicting_value", column: 1, field: "label", value: "Ada" },
        { code: "conflicting_value", column: 2, field: "label", value: "Bo" },
      ],
    });
    expect(rows.slice(1).map((row) => row.effects)).toEqual([
      [{ field: "label", column: 1, value: "Cy" }],
      [{ field: "label", column: 1, value: "Di" }],
    ]);
  });

  it.each([
    ["Email", "email", "a@x.org; b@x.org"],
    ["Phone", "phone", "555 010 0001 / 555 010 0002"],
    ["Phone", "phone", '"555 010 0001\n555 010 0002"'],
    ["Phone", "phone", "555 010 0001 ::: 555 010 0002"],
    ["Phone", "phone", "555-0001 or 555-0002"],
    ["Phone", "phone", "555 010 0001 & 555 010 0002"],
    ["Phone", "phone", "H: 555 010 0001 W: 555 010 0002"],
    ["Phone", "phone", "+1 555 010 0001 +1 555 010 0002"],
    ["Phone", "phone", "555 010 0001 555 010 0002"],
    ["Phone", "phone", "٠٢٠٧٩٤٦٠٠٠٠ / ٠٢٠٧٩٤٦٠٠٠١"],
  ])("sends merged %s cells to correction", (header, key, cell) => {
    expect(
      plan(`${header}\n${cell}\n`, review([field(1, key)])).rows[0],
    ).toMatchObject({
      disposition: "needs_correction",
      effects: [],
      problems: [{ code: "merged_cell", column: 1, field: key }],
    });
  });

  it.each([
    ["phone", "+1 (555) 010-0001 ext. 12"],
    ["phone", "+44 (0)20 7946 0000"],
    ["phone", "(+44) 20 7946 0000"],
    ["phone", "011 49 1512 3456789 ext 12345"],
    ["phone", "030/1234567-89"],
    ["phone", "1-800-FLOWERS"],
    ["phone", "tel:+15550100001"],
    ["email", "a+b@x.org"],
  ])("does not call one %s value merged", (key, cell) => {
    expect(
      plan(`Value\n${cell}\n`, review([field(1, key)])).rows[0]?.disposition,
    ).toBe("proposed");
  });

  it.each([
    ["never closes", 'Ada,"open\nBo,x\n'],
    ["closes before the cell ends", 'Ada,"x"y\n'],
  ])("sends a row whose quote %s to correction", (_name, line) => {
    expect(
      plan(
        `Name,Note\n${line}`,
        review([field(1, "label"), leftOut(2)]),
      ).rows[0]?.problems.map(({ code, column }) => [code, column]),
    ).toEqual([["malformed_quote", 2]]);
  });

  it.each([
    [
      "holds the separator",
      'Name,Address,Phone\nAda, "12 Main St, Springfield",\n',
      '"12 Main St, Springfield"',
    ],
    [
      "holds a line break",
      'Name,Address,Phone\nAda, "12 Main St\nSpringfield",\n',
      '"12 Main St\nSpringfield"',
    ],
    ["holds neither", 'Name,Address\nAda, "Oslo"\n', '"Oslo"'],
  ])(
    "keeps a quoted cell whole after a space and asks for correction when it %s",
    (_name, content, cell) => {
      const { rows } = plan(
        content,
        review([field(1, "label"), field(2, "postal")]),
      );

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        disposition: "needs_correction",
        effects: [],
        problems: [
          {
            code: "malformed_quote",
            column: 2,
            value: ` ${cell.slice(1, -1)}`,
          },
        ],
      });
    },
  );

  it.each(['Robert "Bob" Smith', '6" pipe'])(
    "takes a quote inside an unquoted cell as typed: %s",
    (cell) => {
      expect(
        plan(`Name\n${cell}\n`, review([field(1, "label")])).rows[0]?.effects,
      ).toEqual([{ field: "label", column: 1, value: cell }]);
    },
  );

  it("never fills a blank cell from the row above", () => {
    const { rows } = plan(
      "Name,Email\nAda,a@x.org\n,b@x.org\n",
      review([field(1, "label"), field(2, "email")]),
    );

    expect(rows[1]?.effects).toEqual([
      { field: "email", column: 2, value: "b@x.org" },
    ]);
  });

  it("leaves excluded rows out and records them", () => {
    const result = plan("Name\nAda\n\nBo\nCy\n", {
      ...review([field(1, "label")], [5, 2, 5]),
    });

    expect(result.excludedRows).toEqual([2, 5]);
    expect(result.rows.map((row) => row.ordinal)).toEqual([4]);
  });

  it("refuses an exclusion that names no row of this reading", () => {
    expect(
      buildPlan(read("Name\nAda\n"), review([field(1, "label")], [1])),
    ).toEqual({ ok: false, code: "review_stale" });
  });
});

function frozen(value: unknown): boolean {
  return (
    !(value instanceof Object) ||
    (Object.isFrozen(value) && Object.values(value).every(frozen))
  );
}

function withReversedKeys<Value extends object>(value: Value): Value {
  const copy = { ...value };

  for (const key of Object.keys(value).toReversed()) {
    const entry = Object.getOwnPropertyDescriptor(copy, key);

    Reflect.deleteProperty(copy, key);

    if (entry !== undefined) {
      Object.defineProperty(copy, key, entry);
    }
  }

  return copy;
}

const current: ImportPlanInputs = {
  sourceDigest: "digest-1",
  encoding: "utf-8",
  separator: ",",
  headerRow: 1,
  target: d17Profile,
  ...contactReview,
};

describe("B3 immutable plan", () => {
  it("records everything the review was made from", () => {
    expect(plan(contacts, contactReview)).toMatchObject({
      schemaVersion: 1,
      parserVersion: "1",
      sourceRef: "ref-1",
      sourceDigest: "digest-1",
      encoding: "utf-8",
      separator: ",",
      headerRow: 1,
      mapping: contactReview.mapping,
      excludedRows: [],
      target: {
        id: "fixture-d17",
        version: "1",
        purpose: "fixture-contacts",
        bounds: d17Profile.bounds,
      },
      revisions,
    });
  });

  it("records the reading, not what the review says about the reading", () => {
    const other: ImportPlanInputs = {
      ...current,
      sourceDigest: "digest-2",
      encoding: "utf-16le",
      separator: ";",
      headerRow: 7,
      target: { ...d17Profile, version: "9" },
    };

    const made = plan(contacts, other);

    expect(JSON.stringify(made)).toBe(
      JSON.stringify(plan(contacts, contactReview)),
    );
    expect(assertPlanCurrent(made, other)).toEqual({
      ok: false,
      code: "review_stale",
    });
  });

  it("stores the caller's reference and digest as given", () => {
    const result = readText(
      { ...sourceOf("A\n1"), sourceRef: "", sourceDigest: " ünchecked " },
      comma,
      d17Profile,
    );

    expect(result).toMatchObject({
      ok: true,
      value: { sourceRef: "", sourceDigest: " ünchecked " },
    });
  });

  it("is frozen all the way down and shares nothing with its inputs", () => {
    const columns = [...contactReview.mapping.columns];
    const result = plan(contacts, review(columns));
    const before = JSON.stringify(result);

    columns.pop();

    expect(frozen(result)).toBe(true);
    expect(JSON.stringify(result)).toBe(before);
    expect(Object.isFrozen(d17Profile.fields)).toBe(false);
  });

  it("serializes the same inputs to the same bytes, in whatever order they came", () => {
    const again = plan(contacts, {
      revisions: { policy: "policy-1", catalog: "catalog-1" },
      excludedRows: [],
      mapping: {
        columns: contactReview.mapping.columns.toReversed(),
        version: "map-1",
      },
    });

    expect(JSON.stringify(again)).toBe(
      JSON.stringify(plan(contacts, contactReview)),
    );
  });

  it("is current while nothing changed, also after a store reorders its keys", () => {
    const made = plan(contacts, contactReview);

    const stored = withReversedKeys({
      ...made,
      target: withReversedKeys({
        ...made.target,
        fields: made.target.fields.map(withReversedKeys),
        bounds: withReversedKeys(made.target.bounds),
      }),
      mapping: withReversedKeys({
        ...made.mapping,
        columns: made.mapping.columns.map(withReversedKeys),
      }),
      revisions: withReversedKeys(made.revisions),
    });

    expect(JSON.stringify(stored)).not.toBe(JSON.stringify(made));

    expect(assertPlanCurrent(made, current)).toEqual({ ok: true, value: made });
    expect(assertPlanCurrent(stored, current).ok).toBe(true);
  });

  const changes: [string, Partial<Omit<ImportPlanInputs, "sheet">>][] = [
    ["the digest", { sourceDigest: "digest-2" }],
    ["the encoding", { encoding: "windows-1252" }],
    ["the separator", { separator: ";" }],
    ["the header row", { headerRow: 2 }],
    ["the selection", { excludedRows: [3] }],
    [
      "the mapping version",
      { mapping: { ...contactReview.mapping, version: "map-2" } },
    ],
    [
      "a column decision",
      {
        mapping: {
          version: "map-1",
          columns: [
            ...contactReview.mapping.columns.slice(0, 2),
            leftOut(3),
            leftOut(4),
          ],
        },
      },
    ],
    ["the profile id", { target: { ...d17Profile, id: "other" } }],
    ["the profile version", { target: { ...d17Profile, version: "2" } }],
    ["the profile purpose", { target: { ...d17Profile, purpose: "other" } }],
    [
      "a profile field",
      { target: { ...d17Profile, fields: d17Profile.fields.slice(1) } },
    ],
    [
      "a profile limit",
      {
        target: {
          ...d17Profile,
          bounds: { ...d17Profile.bounds, maxRows: 9999 },
        },
      },
    ],
    [
      "the catalog revision",
      { revisions: { ...revisions, catalog: "catalog-2" } },
    ],
    [
      "the policy revision",
      { revisions: { ...revisions, policy: "policy-2" } },
    ],
  ];

  it.each(changes)("is stale when %s changed", (_name, change) => {
    expect(
      assertPlanCurrent(plan(contacts, contactReview), {
        ...current,
        ...change,
      }),
    ).toEqual({ ok: false, code: "review_stale" });
  });

  it.each([{ parserVersion: "0" }, { schemaVersion: 2 }])(
    "is stale when it was made by another version: %o",
    (version) => {
      const other = Object.assign(
        structuredClone(plan(contacts, contactReview)),
        version,
      );

      expect(assertPlanCurrent(other, current)).toEqual({
        ok: false,
        code: "review_stale",
      });
    },
  );
});

describe("B4 meaning", () => {
  const only = (key: string, value: string) =>
    plan(`Value\n${value}\n`, review([field(1, key)])).rows[0];

  it.each([
    ["label", "Zoe\u0308 \u05E9\u05E8\u05D4 \u202Bعلي\u202C"],
    ["label", " John & Mary Smith "],
    ["phone", "+44 20 7946 0000"],
    ["phone", "020 7946 0000"],
    ["postal", "02139"],
  ])("keeps a %s exactly as typed: %j", (key, value) => {
    expect(only(key, value)).toMatchObject({
      disposition: "proposed",
      effects: [{ field: key, column: 1, value }],
      warnings: [],
    });
  });

  it.each([
    ["phone", "4.15555E+09", "scientific_notation"],
    ["postal", "94105.0", "decimal_whole_number"],
  ])("warns about a %s of %s and keeps it", (key, value, code) => {
    expect(only(key, value)).toMatchObject({
      disposition: "proposed",
      effects: [{ value }],
      warnings: [{ code, column: 1, field: key, value }],
    });
  });

  it("warns about a whole number with a decimal comma, not a thousands comma", () => {
    const { rows } = plan(
      'Postal\n"94105,0"\n"1,000"\n',
      review([field(1, "postal")]),
    );

    expect(rows.map((row) => row.warnings.map(({ code }) => code))).toEqual([
      ["decimal_whole_number"],
      [],
    ]);
  });

  it("warns about digits shorter than the longest phone or postal value", () => {
    const { rows } = plan(
      "Name,Postal\n1,02139\n22,2139\n",
      review([field(1, "label"), field(2, "postal")]),
    );

    expect(rows.map((row) => row.warnings)).toEqual([
      [],
      [
        {
          code: "shorter_than_column",
          column: 2,
          field: "postal",
          value: "2139",
        },
      ],
    ]);
  });

  it("does not warn about a column that is left out", () => {
    expect(
      plan("Value\n4.1E+09\n", review([leftOut(1)])).rows[0]?.warnings,
    ).toEqual([]);
  });

  it("adds no country and never says verified", () => {
    const text = JSON.stringify(
      plan(
        "Name,Phone\nAda,020 7946 0000\n",
        review([field(1, "label"), field(2, "phone")]),
      ),
    );

    expect(text).not.toMatch(/verified|country/iu);
  });
});
