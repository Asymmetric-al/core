import { array, assert, asyncProperty, constantFrom } from "fast-check";
import { describe, expect, it } from "vitest";

import type { ColumnRules } from "@asym/lib/import/cells";
import {
  assertPlanCurrent,
  buildPlan,
  planInParts,
  readText,
  readTextInParts,
} from "@asym/lib/import/text";
import type {
  ImportPlanRow,
  ImportProtectedColumns,
  ImportTargetProfile,
  ImportTextResult,
} from "@asym/lib/import/text";

import { comma, d17Profile, sourceOf } from "../issue-2083/fixtures";
import { NEVER_ISSUED_SSN } from "./values";

const CARD = "4111 1111 1111 1111";

const TARGET: ImportTargetProfile = {
  ...d17Profile,
  fields: [
    { key: "id", cardinality: "single", kind: "source_id" },
    { key: "born", cardinality: "single", kind: "date" },
    { key: "phone", cardinality: "multiple", kind: "phone" },
    { key: "postal", cardinality: "single", kind: "postal_code" },
    { key: "mail", cardinality: "single", kind: "email" },
    { key: "note", cardinality: "multiple", kind: "text" },
  ],
};

const OVERRIDE = {
  reason: "These are order numbers",
  by: "person-1",
  at: "2027-05-01T09:00:00.000Z",
};

type Columns = readonly (readonly [
  field: string | null,
  rules?: ColumnRules,
])[];

const fileOf = (rows: readonly (readonly string[])[]) =>
  rows
    .map((cells) =>
      cells.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","),
    )
    .join("\n");

const mappingOf = (columns: Columns) => ({
  version: "1",
  columns: columns.map(([field, rules], index) => ({
    column: index + 1,
    field,
    ...(rules && { rules }),
  })),
});

async function* parts(content: string) {
  yield await Promise.resolve(new TextEncoder().encode(content));
}

async function planOf(
  content: string,
  columns: Columns,
  requiredFields: readonly string[] = [],
): Promise<
  | ImportProtectedColumns
  | ImportTextResult<{
      readonly rows: readonly ImportPlanRow[];
      readonly plan: Parameters<typeof assertPlanCurrent>[0];
    }>
> {
  const planned = await planInParts(
    () =>
      readTextInParts(
        { sourceRef: "r", sourceDigest: "d", parts: parts(content) },
        comma,
        TARGET,
      ),
    {
      mapping: mappingOf(columns),
      requiredFields,
      revisions: { catalog: "c", policy: "p" },
    },
  );

  if (!planned.ok) {
    return planned;
  }

  const rows: ImportPlanRow[] = [];

  for await (const group of planned.value.rows()) {
    if (!group.ok) {
      return group;
    }

    rows.push(...group.value);
  }

  return { ok: true, value: { rows, plan: planned.value.plan } };
}

async function rowsOf(...asked: Parameters<typeof planOf>) {
  const planned = await planOf(...asked);

  if (!planned.ok) {
    throw new Error(planned.code);
  }

  return planned.value.rows;
}

const problemsIn = (rows: readonly ImportPlanRow[]) =>
  rows.map(({ problems }) => problems.map(({ code }) => code));

const WAITS = { ok: false, code: "columns_unresolved" };

const PROTECTED = {
  ok: false,
  code: "columns_unresolved",
  isProtected: true,
};

describe("cells stay the text of the file", () => {
  it("plans IDs, long numbers, ZIP+4 codes and phone numbers unchanged", async () => {
    const cells = [
      "0007",
      "03/04/2019",
      "+44 20 7946 0018",
      "02134-1000",
      "12345678901234567890",
    ];

    const [row] = await rowsOf(
      fileOf([["Id", "Born", "Phone", "Zip", "Note"], cells]),
      [
        ["id"],
        ["born", { dateFormat: "day_first" }],
        ["phone", { country: "GB" }],
        ["postal"],
        ["note"],
      ],
    );

    expect(row?.effects).toEqual([
      { field: "id", column: 1, value: "0007" },
      { field: "born", column: 2, value: "03/04/2019", date: "2019-04-03" },
      { field: "phone", column: 3, value: "+44 20 7946 0018" },
      { field: "postal", column: 4, value: "02134-1000" },
      { field: "note", column: 5, value: "12345678901234567890" },
    ]);
  });

  const planIdAndZip = (id: string, zip: string) =>
    planOf(
      fileOf([
        ["Id", "Zip"],
        [id, zip],
      ]),
      [["id"], ["postal"]],
    );

  it.each([
    ["z000-00-0000", "z000-00-0000"],
    ["z000 00-0000", "02134"],
    ["0007", "z000-00 0000"],
  ])("pauses for an SSN in the ID or ZIP code (%s, %s)", async (id, zip) => {
    await expect(planIdAndZip(id, zip)).resolves.toEqual(PROTECTED);
  });

  it("keeps the text or pauses for an SSN, for any digits", async () => {
    await assert(
      asyncProperty(
        array(constantFrom(..."0123456789 -.xA".split("")), {
          minLength: 1,
          maxLength: 12,
        }),
        async (characters) => {
          const cell = `z${characters.join("")}`;

          const maskedNumber = cell
            .replaceAll(/^\D+|\D+$/gu, "")
            .replaceAll(/ ?- ?/gu, " ")
            .replaceAll(/\d/gu, "0");

          const expected =
            maskedNumber === "000 00 0000"
              ? PROTECTED
              : [
                  { field: "id", column: 1, value: cell },
                  { field: "postal", column: 2, value: cell },
                ];

          const planned = await planIdAndZip(cell, cell);

          expect(planned.ok ? planned.value.rows[0]?.effects : planned).toEqual(
            expected,
          );
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe("ID columns", () => {
  it("plans nothing for a mangled ID, and plans the other rows", async () => {
    const rows = await rowsOf(
      fileOf([["Id"], ["00123"], ["1.23E+05"], ["456"], ["00789"]]),
      [["id"]],
    );

    expect(problemsIn(rows)).toEqual([
      [],
      ["scientific_id"],
      ["lost_zeros"],
      [],
    ]);
    expect(rows.map(({ effects }) => effects.length)).toEqual([1, 0, 0, 1]);
  });

  it("plans nothing for an ID that can't be kept, and plans the other rows", async () => {
    const longest = "x".repeat(200);

    const rows = await rowsOf(
      fileOf([
        ["Id"],
        [longest],
        [`${longest}x`],
        ["D\u0007-1"],
        [" D-1 "],
        ["D 1"],
      ]),
      [["id"]],
    );

    expect(problemsIn(rows)).toEqual([
      [],
      ["unusable_id"],
      ["unusable_id"],
      [],
      [],
    ]);
  });

  it("leaves short IDs and short postal codes in the plan", async () => {
    const rows = await rowsOf(
      fileOf([
        ["Id", "Zip"],
        ["1", "2134"],
        ["1000", "02134"],
      ]),
      [["id"], ["postal"]],
    );

    expect(problemsIn(rows)).toEqual([[], []]);
    expect(rows[0]?.warnings.map(({ code }) => code)).toEqual([
      "shorter_than_column",
    ]);
  });
});

describe("dates", () => {
  const BOTH = fileOf([["Born"], ["03/04/2019"], ["25/12/2019"]]);

  it("plans nothing until a date column has its format", async () => {
    await expect(planOf(BOTH, [["born"]])).resolves.toEqual(WAITS);
    await expect(planOf(BOTH, [[null]])).resolves.toMatchObject({ ok: true });
  });

  it("reads each cell in the declared format, and refuses the ones that don't fit", async () => {
    const rows = await rowsOf(BOTH, [["born", { dateFormat: "month_first" }]]);

    expect(rows[0]?.effects).toEqual([
      { field: "born", column: 1, value: "03/04/2019", date: "2019-03-04" },
    ]);
    expect(problemsIn(rows)).toEqual([[], ["date_not_read"]]);
  });

  it("stops a row whose two columns read the same text as different dates", async () => {
    const content = fileOf([
      ["Born", "Birthday"],
      ["01/02/2024", "01/02/2024"],
      ["03/03/2024", "03/03/2024"],
      ["25/12/2019", "25/12/2019"],
    ]);

    const rows = await rowsOf(content, [
      ["born", { dateFormat: "day_first" }],
      ["born", { dateFormat: "month_first" }],
    ]);

    expect(problemsIn(rows)).toEqual([
      ["conflicting_value", "conflicting_value"],
      [],
      ["date_not_read"],
    ]);
    expect(rows[1]?.effects).toEqual([
      { field: "born", column: 1, value: "03/03/2024", date: "2024-03-03" },
    ]);
  });

  it("never pads a partial date, and lets it go to a text field", async () => {
    const content = fileOf([["Born"], ["1998"], ["May 2003"]]);

    expect(problemsIn(await rowsOf(content, [["born"]]))).toEqual([
      ["partial_date"],
      ["partial_date"],
    ]);

    const asText = await rowsOf(content, [["note"]]);

    expect(asText.flatMap(({ effects }) => effects)).toEqual([
      { field: "note", column: 1, value: "1998" },
      { field: "note", column: 1, value: "May 2003" },
    ]);
  });
});

describe("phones", () => {
  const PHONES = fileOf([
    ["Phone"],
    ["555 010 0199"],
    ["+1 555 010 0142"],
    ["(+44) 20 7946 0018"],
    ["0044 20 7946 0018"],
    ["011 44 20 7946 0018"],
  ]);

  it("waits for a country", async () => {
    await expect(planOf(PHONES, [["phone"]])).resolves.toEqual(WAITS);
  });

  it("records the country, and hands it on for numbers without a code", async () => {
    const planned = await planOf(PHONES, [["phone", { country: "CA" }]]);

    expect(planned.ok && planned.value.plan.mapping.columns).toEqual([
      { column: 1, field: "phone", rules: { country: "CA" } },
    ]);
    expect(
      planned.ok && planned.value.rows.flatMap(({ effects }) => effects),
    ).toEqual([
      { field: "phone", column: 1, value: "555 010 0199", country: "CA" },
      { field: "phone", column: 1, value: "+1 555 010 0142" },
      { field: "phone", column: 1, value: "(+44) 20 7946 0018" },
      { field: "phone", column: 1, value: "0044 20 7946 0018", country: "CA" },
      {
        field: "phone",
        column: 1,
        value: "011 44 20 7946 0018",
        country: "CA",
      },
    ]);
  });
});

describe("blank tokens", () => {
  it("count before required values and types", async () => {
    const rows = await rowsOf(
      fileOf([
        ["Id", "Born", "Note"],
        ["1", " n/a ", "?"],
        ["?", "2019-04-03", "x"],
      ]),
      [
        ["id", { blankTokens: ["?"] }],
        ["born", { blankTokens: ["N/A"], dateFormat: "year_first" }],
        ["note"],
      ],
      ["id"],
    );

    expect(rows[0]?.effects).toEqual([
      { field: "id", column: 1, value: "1" },
      { field: "note", column: 3, value: "?" },
    ]);
    expect(problemsIn(rows)).toEqual([[], ["missing_value"]]);
  });
});

describe("refused and doubtful columns", () => {
  it("matches a refused header to nothing, also with an override", async () => {
    const content = fileOf([
      ["SSN", "Note"],
      ["secret", "x"],
    ]);

    await expect(planOf(content, [["note"], [null]])).resolves.toEqual(
      PROTECTED,
    );
    await expect(
      planOf(content, [["note", { override: OVERRIDE }], [null]]),
    ).resolves.toEqual(PROTECTED);
    await expect(planOf(content, [[null], ["note"]])).resolves.toMatchObject({
      ok: true,
    });
  });

  it("waits at one value that looks like a card number or an SSN", async () => {
    for (const value of [CARD, NEVER_ISSUED_SSN]) {
      const content = fileOf([["Reference"], ["A1"], [value]]);

      await expect(planOf(content, [["note"]])).resolves.toEqual(PROTECTED);
      await expect(planOf(content, [[null]])).resolves.toMatchObject({
        ok: true,
      });
    }
  });

  it("plans the column after an override, which the plan records", async () => {
    const planned = await planOf(fileOf([["Reference"], [CARD]]), [
      ["note", { override: OVERRIDE }],
    ]);

    expect(planned).toMatchObject({
      ok: true,
      value: {
        plan: {
          mapping: {
            columns: [
              { column: 1, field: "note", rules: { override: OVERRIDE } },
            ],
          },
        },
        rows: [{ effects: [{ value: CARD }] }],
      },
    });
  });

  it("keeps every value of a withheld column out of a row that needs fixing", async () => {
    const rows = await rowsOf(
      [
        "Id,SSN,Reference,Note",
        `,secret-1234,${CARD},fine`,
        `1,secret-1234,x,fine,${NEVER_ISSUED_SSN}`,
        '2,"secret"-1234,x,fine',
      ].join("\n"),
      [["id"], [null], [null], ["note"]],
      ["id"],
    );

    expect(problemsIn(rows)).toEqual([
      ["missing_value"],
      ["shifted_row"],
      ["malformed_quote"],
    ]);
    expect(rows[0]?.cells).toEqual([
      { field: "note", column: 4, value: "fine" },
    ]);
    expect(rows[1]?.cells).toEqual([]);
    expect(rows[2]?.cells).toEqual([]);
    expect(JSON.stringify(rows)).not.toMatch(/secret|1111|900/u);
  });

  it("protects a column that is left out, also when it carries a reason", async () => {
    const rows = await rowsOf(
      fileOf([
        ["Id", "Reference"],
        ["", CARD],
      ]),
      [["id"], [null, { override: OVERRIDE }]],
      ["id"],
    );

    expect(rows[0]?.cells).toEqual([]);
    expect(JSON.stringify(rows)).not.toContain("1111");
  });

  it("keeps an extra cell that looks like an identifier out, with no other column withheld", async () => {
    const rows = await rowsOf(
      ["Id,Note", `1,fine,${NEVER_ISSUED_SSN}`].join("\n"),
      [["id"], ["note"]],
    );

    expect(problemsIn(rows)).toEqual([["extra_cell"]]);
    expect(JSON.stringify(rows)).not.toContain("900");
    expect(JSON.stringify(rows)).toContain("fine");
  });
});

describe("rule 2: rows of a file with a protected column", () => {
  const NAMES = "Name,SSN,City";
  const COLUMNS: Columns = [["note"], [null], ["note"]];

  const planned = async (
    rows: readonly string[],
    names = NAMES,
    columns = COLUMNS,
  ) => await rowsOf([names, ...rows].join("\n"), columns);

  const codesIn = (rows: readonly ImportPlanRow[]) =>
    rows.map(({ problems: [first] }) => first?.code ?? null);

  const MOVED = {
    disposition: "needs_correction",
    effects: [],
    warnings: [],
    cells: [],
  };

  it.each([
    [
      "a comma in a name",
      ["Ann,123456789,Rome", "Smith, Ann,123456789,Rome"],
      [null, "shifted_row"],
    ],
    [
      "a line break in a name",
      ["Smith", "123456789,Rome", "Ann,1234,Rome"],
      ["shifted_row", "shifted_row", null],
    ],
    [
      "a missing separator",
      ["Ann,123456789", "Bo,223456789,Oslo"],
      ["shifted_row", null],
    ],
    [
      "a comma more in every row",
      ["Ann,123456789,Rome,", "Bo,,Oslo,"],
      ["shifted_row", "shifted_row"],
    ],
    [
      "an IBAN after a comma in a name",
      ["Kim, Na,NL91ABNA0417164300", "Smith, Ann,DE89370400440532013000"],
      ["number_for_word", "number_for_word"],
      "Name,IBAN,City",
    ],
    [
      "a comma in a name and one cell less",
      ["Smith, N.,123456789", "Kim, Na,123456789", "Bo,,Oslo"],
      ["number_for_word", "number_for_word", null],
    ],
  ])(
    "needs fixing and shows nothing: %s",
    async (_, rows, codes, names = NAMES) => {
      const found = await planned(rows, names);

      expect(codesIn(found)).toEqual(codes);

      for (const row of found.filter(({ problems }) => problems.length > 0)) {
        expect(row).toMatchObject(MOVED);
        expect(row.problems).toHaveLength(1);
        expect(row.problems[0]?.value).toBe("");
      }

      expect(JSON.stringify(found)).not.toMatch(
        /23456789|0417164300|05320130/u,
      );
    },
  );

  it("says how many cells the row has, and where the number stands", async () => {
    const [short, moved] = await planned(["Ann,1", "Smith, N.,123456789"]);

    expect(short?.problems).toEqual([
      {
        code: "shifted_row",
        column: 2,
        field: null,
        value: "",
        cells: { found: 2, named: 3 },
      },
    ]);
    expect(moved?.problems).toEqual([
      { code: "number_for_word", column: 3, field: "note", value: "" },
    ]);
  });

  it("takes any words in the protected column", async () => {
    const rows = await planned(
      ["on file", "n/a", "Ann", "+44 20 7946 0018", "25/12/1999"].map(
        (cell) => `Someone,${cell},Rome`,
      ),
    );

    expect(codesIn(rows)).toEqual([null, null, null, null, null]);
  });

  it.each([
    ["12345", true],
    ["123 456", true],
    ["(12) 34-5", true],
    ["٣٣٣٣٣", true],
    ["20190403", true],
    ["1234", false],
    ["Room 12345", false],
    ["GB33 2020 1555", false],
    ["2019-04-03", false],
    ["25/12/1999", false],
    ["05/2003", false],
  ])("finds that %s stands where words should: %s", async (cell, isMoved) => {
    expect(codesIn(await planned([`Ann,,${cell}`]))).toEqual([
      isMoved ? "number_for_word" : null,
    ]);
    expect(codesIn(await planned([`Ann,,${cell}`], "Name,Shoe,City"))).toEqual([
      null,
    ]);
  });

  it.each([
    ["Passport", "AB7654321", true],
    ["Passport", "C1234567", true],
    ["Passport", "CFGHJK1T2", true],
    ["Passport", "Christine", false],
    ["Passport", "Apt 4", false],
    ["Passport", "ABC765432", false],
    ["Passport", "123", false],
    ["CVV", "123", true],
    ["CVV", "12", false],
    ["CVV", "AB7654321", false],
    ["SSN", "123", false],
    ["SSN", "AB7654321", false],
    ["IBAN", "NL91ABNA0417164300", true],
    ["IBAN", "GB29 NWBK 6016 1331 9268 19", true],
    ["IBAN", "de89-3704-0044-0532-0130-00", true],
    ["IBAN", "NL91ABNA041716", false],
    ["IBAN", "In20 days time", false],
    ["SSN", "NL91ABNA0417164300", false],
  ])(
    "beside %s, takes %s for a number that moved: %s",
    async (name, cell, isMoved) => {
      const file = `Name,Address,${name},City,Other\nBen,12 Main St, Apt 4,`;
      const columns: Columns = [["note"], [null], [null], ["note"], [null]];

      const [moved] = await planned([], `${file}${cell},x`, columns);
      const [held] = await rowsOf(`${file},${cell}`, columns, ["note"]);

      expect(moved?.problems.map(({ code }) => code)).toEqual(
        isMoved ? ["number_for_word"] : [],
      );
      expect(held?.disposition).toBe("proposed");

      const [other] = await rowsOf(
        `Id,Name,${name},Other\n,Ben,x,${cell}`,
        [["id"], ["note"], [null], [null]],
        ["id"],
      );

      expect(other?.cells?.map(({ value }) => value)).toEqual(
        isMoved ? ["Ben"] : ["Ben", cell],
      );
    },
  );

  it("asks this of a field for email too", async () => {
    const [moved, right] = await planned(
      ["Smith, Ann,123456789", "Bo,x,bo@example.org"],
      "Name,SSN,Email",
      [["note"], [null], ["mail"]],
    );

    expect(codesIn([moved, right].flatMap((row) => row ?? []))).toEqual([
      "number_for_word",
      null,
    ]);
  });

  it("holds nothing for blank last columns beside the name of a bank", async () => {
    const rows = await planned(
      ["Ana,12345,First,,", "Ben,ok,First"],
      "Name,Reference,Bank name,,",
      [["note"], ["note"], ["note"], [null], [null]],
    );

    expect(rows.map(({ disposition }) => disposition)).toEqual([
      "proposed",
      "proposed",
    ]);
  });

  it("asks this of fields for words only", async () => {
    const rows = await planned(
      ["12345,x,555 010 0199,94105"],
      "Id,SSN,Phone,Zip",
      [["id"], [null], ["phone", { country: "US" }], ["postal"]],
    );

    expect(codesIn(rows)).toEqual([null]);
  });

  it("shows no such number of a row that needs fixing for another reason", async () => {
    const content = [
      "Id,SSN,Other,Shoe,Born,Zip",
      `,1,123456789,Red 12345,123 456 78,94105`,
      `,1,1234,x,25/12/1999,94105`,
    ].join("\n");

    const rowsWith = async (text: string) =>
      await rowsOf(
        text,
        [
          ["id"],
          [null],
          [null],
          [null],
          ["born", { dateFormat: "day_first" }],
          ["postal"],
        ],
        ["id"],
      );

    const cellsIn = (rows: readonly ImportPlanRow[]) =>
      rows.map(({ cells }) => cells?.map(({ value }) => value));

    const rows = await rowsWith(content);

    expect(cellsIn(rows)).toEqual([
      ["Red 12345", "94105"],
      ["1234", "x", "25/12/1999", "94105"],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/123456789|123 456/u);
    expect(cellsIn(await rowsWith(content.replace("SSN", "Hat")))[0]).toEqual([
      "1",
      "123456789",
      "Red 12345",
      "123 456 78",
      "94105",
    ]);
  });

  it("counts for a doubtful column without a reason, not after one", async () => {
    const content = ["Name,Ref,City", `Ann,${CARD},Rome`, "Bo,x"].join("\n");

    const reasoned = await rowsOf(content, [
      ["note"],
      ["note", { override: OVERRIDE }],
      ["note"],
    ]);

    expect(codesIn(await rowsOf(content, COLUMNS))).toEqual([
      null,
      "shifted_row",
    ]);
    expect(codesIn(reasoned)).toEqual([null, null]);
  });

  it("changes nothing for a file without such a column", async () => {
    const found = await planned(
      ["Ann,x,12345", "Bo,x", "Smith, Ann,x,"],
      "Name,Shoe,City",
    );

    expect(codesIn(found)).toEqual([null, null, null]);
  });
});

describe("refused by the headings around it", () => {
  it.each([
    ["in the same row", "Routing #,Account No\n1,12345678"],
    ["with a blank heading", "Passport,\n1,12345678"],
  ])("has no field, also with a reason: %s", async (_, content) => {
    for (const rules of [undefined, { override: OVERRIDE }]) {
      await expect(planOf(content, [[null], ["note", rules]])).resolves.toEqual(
        PROTECTED,
      );
    }

    await expect(planOf(content, [[null], [null]])).resolves.toMatchObject({
      ok: true,
    });
  });
});

describe("numbers that a spreadsheet program changed", () => {
  it("need fixing in a phone and a postal code", async () => {
    const rows = await rowsOf(
      fileOf([
        ["Phone", "Zip", "Note"],
        ["1.55501E+10", "9.4105E+4", "1.5E+3"],
        ["+1 555 010 0199", "94105.0", "7.0"],
      ]),
      [["phone", { country: "US" }], ["postal"], ["note"]],
    );

    expect(problemsIn(rows)).toEqual([
      ["scientific_number", "scientific_number"],
      [],
    ]);
  });

  it.each([
    [["1001.0", "1002.0"], ["decimal_id"]],
    [["1001.0", "", "1002.00"], ["decimal_id"]],
    [["1001.0", "1001.1", "1002.0"], []],
    [["1001.0", "1001"], []],
    [["1001.0", "A-1"], []],
  ])(
    "need fixing in the IDs %j only when all end in .0: %j",
    async (ids, codes) => {
      const rows = await rowsOf(
        fileOf([["Id", "Note"], ...ids.map((id) => [id, "x"])]),
        [["id"], ["note"]],
      );

      expect(problemsIn(rows)[0]).toEqual(codes);
      expect(problemsIn(rows).at(-1)).toEqual(codes);
    },
  );
});

describe("a time with a zone", () => {
  it("is planned as the written day at midnight, and needs fixing at any other time", async () => {
    const rows = await rowsOf(
      fileOf([
        ["Born"],
        ["2019-04-03T00:00:00.000Z"],
        ["2019-04-03T23:30:00Z"],
        ["2019-04-03 25:99"],
      ]),
      [["born", { dateFormat: "year_first" }]],
    );

    expect(rows[0]?.effects[0]?.date).toBe("2019-04-03");
    expect(problemsIn(rows)).toEqual([
      [],
      ["date_with_zone"],
      ["date_not_read"],
    ]);
  });
});

describe("the plan knows its rules", () => {
  const CONTENT = fileOf([["Born"], ["2019-04-03"], ["n/a"]]);

  it("is out of date when a rule changes, and stays current with the same rules", async () => {
    const rules: ColumnRules = {
      dateFormat: "year_first",
      blankTokens: ["N/A"],
    };

    const planned = await planOf(CONTENT, [["born", rules]]);

    if (!planned.ok) {
      throw new Error(planned.code);
    }

    const { plan } = planned.value;

    const against = (changed: ColumnRules) =>
      assertPlanCurrent(plan, {
        ...plan,
        mapping: mappingOf([["born", changed]]),
      }).ok;

    expect(against(rules)).toBe(true);
    expect(against({ ...rules, blankTokens: [" n/a", "N/A"] })).toBe(true);

    for (const changed of [
      {},
      { ...rules, dateFormat: "day_first" as const },
      { ...rules, blankTokens: ["?"] },
      { ...rules, override: OVERRIDE },
    ]) {
      expect(against(changed)).toBe(false);
    }
  });

  it("leaves version 1, which the bank statement uses, as it was", () => {
    const read = readText(
      sourceOf("Card number,Born\n4111111111111111,1998"),
      comma,
      TARGET,
    );

    const planned = read.ok
      ? buildPlan(read.value, {
          mapping: mappingOf([["note"], ["born"]]),
          excludedRows: [],
          revisions: { catalog: "c", policy: "p" },
        })
      : read;

    expect(planned).toMatchObject({
      ok: true,
      value: { rows: [{ disposition: "proposed", problems: [] }] },
    });
  });
});
