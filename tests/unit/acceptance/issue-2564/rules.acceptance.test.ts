import { describe, expect, it, test } from "vitest";

import {
  createColumnReader,
  DATE_FORMATS,
  dateProposal,
  readDate,
} from "@asym/lib/import/cells";
import { checkImportFile, importProfiles } from "@asym/lib/import/profiles";
import {
  assertPlanCurrent,
  planInParts,
  readTextInParts,
} from "@asym/lib/import/text";
import type {
  ImportColumnDecision,
  ImportPlanRow,
  ImportTargetProfile,
} from "@asym/lib/import/text";
import { readWorkbookInParts } from "@asym/lib/import/xlsx";

import {
  inPieces,
  profileWith,
  row,
  text,
  workbook,
} from "../issue-2087/harness";
import type { Fixture } from "../issue-2087/harness";

const FIELDS: ImportTargetProfile["fields"] = [
  { key: "name", cardinality: "single", kind: "text" },
  { key: "email", cardinality: "multiple", kind: "email" },
  { key: "id", cardinality: "single", kind: "source_id" },
  { key: "postal", cardinality: "single", kind: "postal_code" },
  { key: "born", cardinality: "single", kind: "date" },
];

const target: ImportTargetProfile = { ...profileWith(), fields: FIELDS };

const decided = (
  fields: readonly (string | null)[],
): readonly ImportColumnDecision[] =>
  fields.map((field, index) => ({
    column: index + 1,
    field,
    ...(field === "born" && { rules: { dateFormat: "day_first" as const } }),
  }));

const review = (fields: readonly (string | null)[]) => ({
  mapping: { version: "1", columns: decided(fields) },
  requiredFields: ["name"],
  revisions: { catalog: "1", policy: "1" },
});

const source = { sourceRef: "ref", sourceDigest: "digest" };

async function rowsIn(
  planned: Awaited<ReturnType<typeof planInParts>>,
): Promise<readonly ImportPlanRow[]> {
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

const planOf = async (
  fixture: Fixture,
  fields: readonly (string | null)[],
  { sheet = 1, headerRow = 1 } = {},
) => {
  const bytes = workbook(fixture);

  return await planInParts(
    () =>
      readWorkbookInParts(
        { ...source, parts: inPieces(bytes) },
        { sheet, headerRow },
        target,
      ),
    review(fields),
  );
};

const csvPlan = async (content: string, fields: readonly (string | null)[]) =>
  await planInParts(
    () =>
      readTextInParts(
        { ...source, parts: inPieces(new TextEncoder().encode(content)) },
        { separator: ",", headerRow: 1 },
        target,
      ),
    review(fields),
  );

const shifted = (found: number, named: number) => ({
  disposition: "needs_correction",
  problems: [{ code: "shifted_row", cells: { found, named } }],
});

const HEADINGS = row(
  1,
  text("A1", "Name"),
  text("B1", "SSN"),
  text("C1", "Email"),
);

const WITH_SSN = ["name", null, "email"];

describe("#2564 a workbook row beside a protected column", () => {
  const readRow = async (...cells: readonly string[]) => {
    const planned = await planOf(
      { sheets: [{ rows: HEADINGS + row(2, ...cells) }] },
      WITH_SSN,
    );

    const [first] = await rowsIn(planned);

    return first;
  };

  it("may end before the last heading", async () => {
    await expect(readRow(text("A2", "Ada"))).resolves.toMatchObject({
      disposition: "proposed",
      effects: [{ field: "name", column: 1, value: "Ada" }],
    });
  });

  it("keeps a cell in its own column when the cells before it are missing", async () => {
    await expect(readRow(text("C2", "ada@example.org"))).resolves.toMatchObject(
      {
        disposition: "needs_correction",
        problems: [{ code: "missing_value", column: 1 }],
        cells: [{ column: 3, value: "ada@example.org" }],
      },
    );
  });

  it("may have empty cells after the last heading", async () => {
    await expect(
      readRow(text("A2", "Ada"), '<c r="D2"/>', text("E2", " ")),
    ).resolves.toMatchObject({
      disposition: "proposed",
      effects: [{ field: "name", column: 1, value: "Ada" }],
    });
  });

  it("is refused when a value stands after the last heading", async () => {
    await expect(
      readRow(text("A2", "Ada"), text("D2", "more")),
    ).resolves.toMatchObject(shifted(4, 3));
  });

  it.each([
    ["shorter", "Ada", 1],
    ["longer", "Ada,,a@example.org,", 4],
  ])("does not loosen the rule for a %s text row", async (_, line, found) => {
    const rows = await rowsIn(
      await csvPlan(`Name,SSN,Email\n${line}`, WITH_SSN),
    );

    expect(rows).toMatchObject([shifted(found, 3)]);
  });
});

test("rejects only definite ID padding and warns without rewriting a postal code", async () => {
  const planned = await planOf(
    {
      styles:
        '<numFmts><numFmt numFmtId="170" formatCode="00000"/><numFmt numFmtId="171" formatCode="0;00000"/></numFmts><cellXfs><xf/><xf numFmtId="170"/><xf numFmtId="9"/><xf numFmtId="171"/></cellXfs>',
      sheets: [
        {
          rows: [
            row(1, text("A1", "Name"), text("B1", "Id"), text("C1", "Postal")),
            row(7, text("A7", "Ana"), '<c r="B7" s="1"><v>1234</v></c>'),
            row(8, text("A8", "Bo"), '<c r="C8" s="1"><v>2134</v></c>'),
            row(9, text("A9", "Cy"), '<c r="B9" s="1"><v>12345</v></c>'),
            row(
              10,
              text("A10", "Dee"),
              '<c r="B10" s="1"><f>1+2</f><v>3</v></c>',
            ),
            row(11, text("A11", "Eli"), '<c r="B11" s="2"><v>1234</v></c>'),
            row(12, text("A12", "Flo"), '<c r="B12" s="3"><v>1234</v></c>'),
            row(13, text("A13", "Gia"), text("B13", "1234")),
          ].join(""),
        },
      ],
    },
    ["name", "id", "postal"],
  );

  await expect(rowsIn(planned)).resolves.toMatchObject([
    {
      ordinal: 7,
      effects: [],
      problems: [{ code: "lost_zeros", value: "1234" }],
    },
    {
      effects: [{}, { value: "2134" }],
      warnings: [{ code: "shorter_than_column", value: "2134" }],
    },
    ...["12345", "=1+2", "1234", "1234", "1234"].map((value) => ({
      effects: [{}, { value }],
      problems: [],
    })),
  ]);

  const exact = await planOf(
    {
      sheets: [
        {
          rows: [
            row(1, text("A1", "Name"), text("B1", "Id")),
            row(2, text("A2", "Ana"), text("B2", "01234")),
          ].join(""),
        },
      ],
    },
    ["name", "id"],
  );

  await expect(rowsIn(exact)).resolves.toMatchObject([
    { effects: [{}, { value: "01234" }] },
  ]);
});

const DATE_STYLES =
  '<numFmts count="1"><numFmt numFmtId="170" formatCode="mmm yyyy"/></numFmts><cellXfs><xf/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs>';

describe("#2564 dates of a workbook", () => {
  it("reads date cells exactly, typed dates by the chosen format, and completes no partial date", async () => {
    const planned = await planOf(
      {
        styles: DATE_STYLES,
        sheets: [
          {
            rows: [
              row(1, text("A1", "Name"), text("B1", "Born")),
              row(2, text("A2", "Ada"), '<c r="B2" s="1"><v>45322</v></c>'),
              row(3, text("A3", "Bo"), text("B3", "03/04/2019")),
              row(4, text("A4", "Cy"), '<c r="B4" s="2"><v>45352</v></c>'),
            ].join(""),
          },
        ],
      },
      ["name", "born"],
    );

    await expect(rowsIn(planned)).resolves.toMatchObject([
      { effects: [{}, { value: "2024-01-31", date: "2024-01-31" }] },
      { effects: [{}, { value: "03/04/2019", date: "2019-04-03" }] },
      {
        disposition: "needs_correction",
        problems: [{ code: "partial_date", column: 2 }],
      },
    ]);
  });

  it("reports a formula in a partial-date column as unread date, not partial_date", async () => {
    const planned = await planOf(
      {
        styles: DATE_STYLES,
        sheets: [
          {
            rows: [
              row(1, text("A1", "Name"), text("B1", "Born")),
              row(
                2,
                text("A2", "Ada"),
                '<c r="B2" s="2"><f>TODAY()</f><v>45352</v></c>',
              ),
            ].join(""),
          },
        ],
      },
      ["name", "born"],
    );

    await expect(rowsIn(planned)).resolves.toMatchObject([
      {
        disposition: "needs_correction",
        problems: [{ code: "date_not_read", column: 2, value: "=TODAY()" }],
      },
    ]);
  });

  it("catches leading-zero padding on conditional formats with a text section", async () => {
    const planned = await planOf(
      {
        styles:
          '<numFmts count="1"><numFmt numFmtId="170" formatCode="[&lt;=99999]00000;00000-0000;@"/></numFmts><cellXfs><xf/><xf numFmtId="170"/></cellXfs>',
        sheets: [
          {
            rows: [
              row(1, text("A1", "Name"), text("B1", "Id")),
              row(2, text("A2", "Ada"), '<c r="B2" s="1"><v>100000</v></c>'),
            ].join(""),
          },
        ],
      },
      ["name", "id"],
    );

    await expect(rowsIn(planned)).resolves.toMatchObject([
      {
        disposition: "needs_correction",
        effects: [],
        problems: [{ code: "lost_zeros", column: 2, value: "100000" }],
      },
    ]);
  });

  it("sends Excel error cells in matched columns to Needs fixing, ignores them in left-out columns, and keeps typed #N/A as text", async () => {
    const planned = await planOf(
      {
        sheets: [
          {
            rows: [
              row(
                1,
                text("A1", "Name"),
                text("B1", "Email"),
                text("C1", "Extra"),
              ),
              row(
                2,
                text("A2", "Ada"),
                '<c r="B2" t="e"><v>#N/A</v></c>',
                text("C2", "ok"),
              ),
              row(
                3,
                text("A3", "Bo"),
                '<c r="B3" t="e"><v>#REF!</v></c>',
                text("C3", "ok"),
              ),
              row(
                4,
                text("A4", "Cy"),
                text("B4", "cy@example.org"),
                '<c r="C4" t="e"><v>#VALUE!</v></c>',
              ),
              row(5, text("A5", "#N/A"), text("B5", "na@example.org")),
            ].join(""),
          },
        ],
      },
      ["name", "email", null],
    );

    await expect(rowsIn(planned)).resolves.toMatchObject([
      {
        ordinal: 2,
        disposition: "needs_correction",
        effects: [],
        problems: [
          {
            code: "spreadsheet_error",
            field: "email",
            column: 2,
            value: "#N/A",
          },
        ],
      },
      {
        ordinal: 3,
        disposition: "needs_correction",
        effects: [],
        problems: [
          {
            code: "spreadsheet_error",
            field: "email",
            column: 2,
            value: "#REF!",
          },
        ],
      },
      {
        ordinal: 4,
        disposition: "proposed",
        effects: [{ value: "Cy" }, { value: "cy@example.org" }],
        problems: [],
      },
      {
        ordinal: 5,
        disposition: "proposed",
        effects: [{ value: "#N/A" }, { value: "na@example.org" }],
        problems: [],
      },
    ]);
  });

  it.each(DATE_FORMATS)("reads an ISO date in a column of %s", (format) => {
    expect(readDate("2024-01-31", format)).toBe("2024-01-31");
    expect(readDate("2024-01-31T18:00:00", format)).toBe("2024-01-31");
    expect(readDate("2024-02-30", format)).toBeUndefined();
  });

  it("keeps other dates with the year first to their own format", () => {
    expect(readDate("2024/01/31", "day_first")).toBeUndefined();
    expect(readDate("20240131", "day_first")).toBeUndefined();
  });

  const proposalOf = (cells: readonly string[]) => {
    const reader = createColumnReader();

    for (const [index, cell] of cells.entries()) {
      reader.add(cell, index + 2);
    }

    return dateProposal(reader.found().dates);
  };

  it("proposes the format of the typed dates that stand beside ISO dates", () => {
    expect(proposalOf(["2024-01-31", "31/01/2024"])).toMatchObject({
      proposed: "day_first",
      choices: [
        { format: "year_first", unread: 1 },
        { format: "day_first", unread: 0 },
      ],
    });
    expect(proposalOf(["2024-01-31", "2024-02-01"])).toMatchObject({
      proposed: "year_first",
      choices: [{ format: "year_first", unread: 0 }],
    });
    expect(proposalOf(["2024-01-31", "03/04/2019"]).proposed).toBeUndefined();
  });
});

describe("#2564 a plan of a workbook", () => {
  const SHEETS: Fixture = {
    sheets: [
      { name: "Notes", rows: row(1, text("A1", "Nothing here")) },
      {
        name: "People 😀",
        rows:
          row(1, text("A1", "Members")) +
          row(3, text("A3", "Name"), text("B3", "Email")) +
          row(
            4,
            text("A4", "Zoë 😀"),
            '<c r="B4"><f>A4&amp;"x"</f><v>9</v></c>',
          ),
      },
    ],
  };

  const made = async () => {
    const planned = await planOf(SHEETS, ["name", null], {
      sheet: 2,
      headerRow: 3,
    });

    if (!planned.ok) {
      throw new Error(planned.code);
    }

    return planned;
  };

  it("names its sheet and neither an encoding nor a separator", async () => {
    const planned = await made();
    const { plan } = planned.value;

    expect(plan).toMatchObject({
      sheet: { ordinal: 2, name: "People 😀" },
      headerRow: 3,
      rowCount: 1,
    });
    expect(plan).not.toHaveProperty("separator");
    expect(plan).not.toHaveProperty("encoding");
    await expect(rowsIn(planned)).resolves.toMatchObject([
      { ordinal: 4, effects: [{ value: "Zoë 😀" }] },
    ]);
  });

  it.each([
    { ordinal: 1, name: "People 😀" },
    { ordinal: 2, name: "Notes" },
  ])("is out of date for another sheet: %o", async (sheet) => {
    const { plan } = (await made()).value;

    if (plan.sheet === undefined) {
      throw new TypeError("The plan has no sheet");
    }

    expect(assertPlanCurrent(plan, plan)).toMatchObject({ ok: true });
    expect(assertPlanCurrent(plan, { ...plan, sheet })).toEqual({
      ok: false,
      code: "review_stale",
    });
  });
});

describe("#2564 the limits for Excel files", () => {
  const staff = importProfiles.exact("staff-import", "3");

  it("are part of version 3 of staff-import, with a reason for each", () => {
    expect(staff.version).toBe("3");
    expect(staff.workbook).toMatchObject({
      maxExpandedBytes: 1_000_000_000,
      maxExpansionRatio: 100,
      maxMembers: 4096,
    });

    for (const limit of Object.keys(staff.workbook ?? {})) {
      expect(staff.change.valueReasons).toHaveProperty(
        `workbook.${limit}`.split("."),
        expect.stringMatching(/\S/u),
      );
    }
  });

  it("take a file of exactly 50 MB and refuse one byte more", () => {
    expect(
      checkImportFile(staff, { type: "xlsx", sizeBytes: 50_000_000 }, FIELDS),
    ).toMatchObject({
      ok: true,
      type: "xlsx",
      target: {
        version: "3",
        workbook: { ...staff.workbook, maxFileBytes: 50_000_000 },
      },
    });
    expect(
      checkImportFile(staff, { type: "xlsx", sizeBytes: 50_000_001 }, FIELDS),
    ).toMatchObject({ ok: false, code: "file_too_large" });
  });

  it.each([
    ["an earlier version", importProfiles.exact("staff-import", "2")],
    ["the bank statements", importProfiles.current("bank-statement")],
  ])("are not there for %s", (_, profile) => {
    expect(
      checkImportFile(profile, { type: "xlsx", sizeBytes: 1 }, FIELDS),
    ).toMatchObject({ ok: false, code: "format_not_readable" });
  });
});
