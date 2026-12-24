import { describe, expect, it } from "vitest";

import { planInParts, readTextInParts } from "@asym/lib/import/text";
import type { ImportPlanRow } from "@asym/lib/import/text";

import { comma, d17Profile } from "../issue-2083/fixtures";

async function* parts(content: string) {
  yield await Promise.resolve(new TextEncoder().encode(content));
}

async function rowsOf(...lines: string[]): Promise<ImportPlanRow[]> {
  const content = ["Label,Email,Note", ...lines].join("\n");

  const planned = await planInParts(
    () =>
      readTextInParts(
        { sourceRef: "ref", sourceDigest: "digest", parts: parts(content) },
        comma,
        d17Profile,
      ),
    {
      mapping: {
        version: "1",
        columns: [
          { column: 1, field: "label" },
          { column: 2, field: "email" },
          { column: 3, field: null },
        ],
      },
      requiredFields: ["label", "email"],
      revisions: { catalog: "1", policy: "1" },
    },
  );

  if (!planned.ok) {
    throw new Error(planned.code);
  }

  const rows: ImportPlanRow[] = [];

  for await (const group of planned.value.rows()) {
    if (!group.ok) {
      throw new Error(group.code);
    }

    rows.push(...group.value);
  }

  return rows;
}

describe("#2561 the rows of a file", () => {
  it.each([
    "Total,,120",
    "TOTAL:,,",
    'Grand total,4,"$1,200.00"',
    "Subtotal,(35.10),",
    ",Totals,€ 12",
  ])(
    "puts a totals row under Needs fixing, with that one reason: %s",
    async (line) => {
      const [row] = await rowsOf(line);

      expect(row).toMatchObject({
        disposition: "needs_correction",
        effects: [],
        problems: [{ code: "totals_row" }],
      });
      expect(row?.problems).toHaveLength(1);
    },
  );

  it.each([
    "Total,total@example.org,",
    "Totality,a@example.org,3",
    "Ana,a@example.org,Total",
  ])("keeps a row that only resembles one: %s", async (line) => {
    const [row] = await rowsOf(line);

    expect(row?.disposition).toBe("proposed");
  });

  it("keeps the cells of a row that needs fixing, and those of no other row", async () => {
    const [broken, whole] = await rowsOf(
      ",ben@example.org,note",
      "Ana,ana@example.org,x",
    );

    expect(broken?.cells).toEqual([
      { field: "email", column: 2, value: "ben@example.org" },
      { field: null, column: 3, value: "note" },
    ]);
    expect(whole).not.toHaveProperty("cells");
  });
});
