import { describe, expect, it } from "vitest";

import {
  assertPlanCurrent,
  buildPlan,
  planInParts,
  readFirstRows,
  readText,
  readTextInParts,
} from "@asym/lib/import/text";
import type {
  ImportPlanRow,
  ImportStagedPlanReview,
  ImportTextResult,
} from "@asym/lib/import/text";

import { comma, d17Profile, sourceOf } from "../issue-2083/fixtures";

const REVIEW: ImportStagedPlanReview = {
  mapping: {
    version: "3",
    columns: [
      { column: 1, field: "label" },
      { column: 2, field: "email" },
      { column: 3, field: null },
    ],
  },
  requiredFields: ["label"],
  revisions: { catalog: "catalog-1", policy: "policy-1" },
};

const FILE = [
  "Label,Email,Note",
  "Ana,ana@example.org,x",
  "",
  ",ben@example.org,",
  '"Cy",cy@example.org;cy2@example.org,',
  "Dee,,",
].join("\n");

async function* parts(content: string) {
  for (const byte of new TextEncoder().encode(content)) {
    yield await Promise.resolve(Uint8Array.of(byte));
  }
}

const readerOf =
  (...contents: string[]) =>
  () =>
    readTextInParts(
      {
        sourceRef: "ref-1",
        sourceDigest: "digest-1",
        parts: parts(contents.shift() ?? ""),
      },
      comma,
      d17Profile,
    );

function ok<Value>(result: ImportTextResult<Value>): Value {
  if (!result.ok) {
    throw new Error(result.code);
  }

  return result.value;
}

async function planOf(
  read = readerOf(FILE, FILE),
  review: ImportStagedPlanReview = REVIEW,
) {
  const { plan, rows } = ok(await planInParts(read, review));
  const staged: ImportPlanRow[] = [];

  for await (const group of rows()) {
    staged.push(...ok(group));
  }

  return { plan, staged };
}

describe("#2557 plan version 2", () => {
  it("extends version 1 through the version field, with its rows apart and counted", async () => {
    const { plan, staged } = await planOf();

    const first = ok(
      buildPlan(ok(readText(sourceOf(FILE), comma, d17Profile)), {
        ...REVIEW,
        excludedRows: [],
      }),
    );

    const { rows, ...inputs } = first;

    expect(plan).toEqual({
      ...inputs,
      schemaVersion: 2,
      requiredFields: ["label"],
      rowCount: 4,
    });
    expect(staged).toHaveLength(plan.rowCount);
    expect([staged[0], staged[2], staged[3]]).toEqual([
      rows[0],
      {
        ...rows[2],
        cells: [
          { field: "label", column: 1, value: "Cy" },
          {
            field: "email",
            column: 2,
            value: "cy@example.org;cy2@example.org",
          },
        ],
      },
      rows[3],
    ]);
  });

  it("names the missing required value, and proposes nothing for that row", async () => {
    const { staged } = await planOf();

    expect(staged[1]).toEqual({
      ordinal: 4,
      disposition: "needs_correction",
      effects: [],
      problems: [
        { code: "missing_value", column: 1, field: "label", value: "" },
      ],
      warnings: [],
      cells: [{ field: "email", column: 2, value: "ben@example.org" }],
    });
  });

  it("accepts a required value from any column of a field that takes several", async () => {
    const content = "Label,Email,Other\nAna,,ana@example.org\nBen,,";

    const { staged } = await planOf(readerOf(content, content), {
      ...REVIEW,
      mapping: {
        version: "1",
        columns: [
          { column: 1, field: "label" },
          { column: 2, field: "email" },
          { column: 3, field: "email" },
        ],
      },
      requiredFields: ["email"],
    });

    expect(staged.map(({ disposition }) => disposition)).toEqual([
      "proposed",
      "needs_correction",
    ]);
  });

  it.each([
    [
      "a required field has no column",
      { ...REVIEW, requiredFields: ["postal"] },
    ],
    [
      "a column with data has no decision",
      {
        ...REVIEW,
        mapping: { version: "1", columns: [{ column: 1, field: "label" }] },
      },
    ],
    [
      "a decision names an unknown field",
      {
        ...REVIEW,
        mapping: {
          version: "1",
          columns: [
            { column: 1, field: "label" },
            { column: 2, field: "nickname" },
            { column: 3, field: null },
          ],
        },
      },
    ],
  ])("refuses when %s", async (_label, review) => {
    await expect(planInParts(readerOf(FILE, FILE), review)).resolves.toEqual({
      ok: false,
      code: "columns_unresolved",
    });
  });

  it("passes on what the reader refuses", async () => {
    await expect(planInParts(readerOf("", ""), REVIEW)).resolves.toEqual({
      ok: false,
      code: "columns_unresolved",
    });
  });

  it("ends with a refusal when the second reading differs from the first", async () => {
    const { rows } = ok(
      await planInParts(readerOf(FILE, `${FILE}\nEve,,`), REVIEW),
    );

    const seen = [];

    for await (const group of rows()) {
      seen.push(group.ok ? "rows" : group.code);
    }

    expect(seen.at(-1)).toBe("review_stale");
  });

  it("is current only while every input is the same, the required fields included", async () => {
    const { plan } = await planOf();
    const stale = { ok: false, code: "review_stale" };

    expect(assertPlanCurrent(plan, plan)).toEqual({ ok: true, value: plan });

    for (const change of [
      { requiredFields: [] },
      { requiredFields: undefined },
      { sourceDigest: "digest-2" },
      { revisions: { catalog: "catalog-2", policy: "policy-1" } },
      { revisions: { catalog: "catalog-1", policy: "policy-2" } },
      { mapping: { ...plan.mapping, version: "4" } },
      { target: { ...plan.target, version: "2" } },
    ]) {
      expect(assertPlanCurrent(plan, { ...plan, ...change })).toEqual(stale);
    }
  });
});

describe("#2557 the first rows of a file", () => {
  const firstRows = async (content: string) =>
    ok(
      await readFirstRows(
        { parts: parts(content) },
        { separator: "," },
        d17Profile,
      ),
    );

  it("come with their own row number, without the blank ones", async () => {
    await expect(
      firstRows("Export\n,,\n\nLabel,Email\nAna,"),
    ).resolves.toMatchObject([
      { ordinal: 1, cells: ["Export"] },
      { ordinal: 4, cells: ["Label", "Email"] },
      { ordinal: 5, cells: ["Ana", ""] },
    ]);
  });

  it("leave out a row that the first part of the file cuts in two", async () => {
    const line = `${"x".repeat(9999)}\n`;
    const rows = await firstRows(line.repeat(100));

    expect(rows).toHaveLength(6);
    expect(rows.every(({ cells }) => cells[0]?.length === 9999)).toBeTruthy();
  });

  it("are none in an empty file", async () => {
    await expect(firstRows("")).resolves.toEqual([]);
  });
});
