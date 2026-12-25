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
  ImportTextResult<{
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

  it("keeps each value as it is, for any digits", async () => {
    await assert(
      asyncProperty(
        array(constantFrom(..."0123456789 -.xA".split("")), {
          minLength: 1,
          maxLength: 12,
        }),
        async (characters) => {
          const cell = `z${characters.join("")}`;

          const rows = await rowsOf(
            fileOf([
              ["Id", "Zip"],
              [cell, cell],
            ]),
            [["id"], ["postal"]],
          );

          expect(rows[0]?.effects.map(({ value }) => value)).toEqual([
            cell,
            cell,
          ]);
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

    await expect(planOf(content, [["note"], [null]])).resolves.toEqual(WAITS);
    await expect(
      planOf(content, [["note", { override: OVERRIDE }], [null]]),
    ).resolves.toEqual(WAITS);
    await expect(planOf(content, [[null], ["note"]])).resolves.toMatchObject({
      ok: true,
    });
  });

  it("waits at one value that looks like a card number or an SSN", async () => {
    for (const value of [CARD, NEVER_ISSUED_SSN]) {
      const content = fileOf([["Reference"], ["A1"], [value]]);

      await expect(planOf(content, [["note"]])).resolves.toEqual(WAITS);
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

describe("a row that may be shifted", () => {
  const NAMES = "Name,SSN,City";
  const COLUMNS: Columns = [["note"], [null], ["postal"]];

  const planned = async (rows: readonly string[], names = NAMES) =>
    await rowsOf([names, ...rows].join("\n"), COLUMNS);

  const stoppedIn = (rows: readonly ImportPlanRow[]) =>
    rows.flatMap(({ disposition }, index) =>
      disposition === "proposed" ? [] : [index],
    );

  const SHIFTED = [{ code: "shifted_row", column: 2, field: null, value: "" }];

  it.each([
    ["a comma in a name", ["Ann,123456789,Rome", "Smith, Ann,123456789,"], [1]],
    ["a comma in the only name", ["Smith, Ann,123456789,"], [0]],
    [
      "a line break in a name",
      ["Smith", "123456789,Rome", "Ann,1234,Rome"],
      [0, 1],
    ],
    [
      "a comma in every name",
      ["Smith, Ann,123456789,", "Doe, Jo,223456789,"],
      [0, 1],
    ],
    ["a missing separator", ["Ann,123456789", "Bo,223456789,Oslo"], [0]],
    ["a comma more in every row", ["Ann,123456789,Rome,", "Bo,,Oslo,"], [0, 1]],
    [
      "the right number of cells, with a name in the column",
      ["Smith, Ann,123456789", "Bo,,Oslo"],
      [0],
    ],
  ])("needs fixing and shows nothing: %s", async (_, rows, shifted) => {
    const found = await planned(rows);

    expect(
      found.filter(({ disposition }) => disposition !== "proposed"),
    ).toEqual(
      shifted.map((index) => ({
        ordinal: index + 2,
        disposition: "needs_correction",
        effects: [],
        problems: SHIFTED,
        warnings: [],
        cells: [],
      })),
    );

    expect(JSON.stringify(found)).not.toContain("23456789");
  });

  it("is found in a file whose rows all have one cell more", async () => {
    const rows = await rowsOf(
      [
        "Name,Zip,Bank account,Phone",
        "Smith, Ann,94105,12345678,",
        "Jones, Bob,94105,22345678,",
      ].join("\n"),
      [["note"], ["postal"], [null], ["phone", { country: "US" }]],
    );

    expect(stoppedIn(rows)).toEqual([0, 1]);
    expect(JSON.stringify(rows)).not.toContain("2345678");
  });

  it.each([
    [
      "SSN",
      ["123456789", "900-00-0000", "***-**-1234", "1234", "XXX-XX-1234"],
      ["Ann", "94105-1234", "555 010 0199", "12345", "a@example.org"],
    ],
    ["SIN", ["123 456 789", "6789"], ["K1A 0B1", "Ann"]],
    [
      "Card number",
      ["4111111111111111", "**** **** **** 1111", "1111", "411111******1111"],
      ["Ann", "94105", "555 010 0199"],
    ],
    ["CVV", ["123", "1234", "***"], ["Ann", "12", "94105"]],
    ["Passport", ["X1234567", "123456789"], ["Ann", "Smith", "A1"]],
    [
      "Bank account",
      ["12345678", "GB33BUKB20201555555555", "****1234", "1234"],
      ["Ann", "123", "Smith", "+44 20 7946 0018", "25/12/1999"],
    ],
  ])(
    "takes under %s only what can stand there",
    async (name, possible, moved) => {
      const nothing = [
        "",
        "n/a",
        "N.A.",
        "none",
        "Unknown",
        "-",
        "yes",
        "No",
        "declined",
        "On file",
        "pending",
      ];

      const rows = await planned(
        [...possible, ...nothing, ...moved].map(
          (cell) => `Someone,"${cell}",Rome`,
        ),
        `Name,${name},City`,
      );

      expect(stoppedIn(rows)).toEqual(
        moved.map((_, index) => possible.length + nothing.length + index),
      );
    },
  );

  it("asks nothing of the other cells of a column that only a value put in doubt", async () => {
    const rows = await planned(
      [`Ann,${CARD},Rome`, "Bo,A-1,Oslo"],
      "Name,Reference,City",
    );

    expect(stoppedIn(rows)).toEqual([]);
  });

  it("puts the column in doubt that a moved card number lands in", async () => {
    const content = [
      "Name,Reference,City",
      `Bo,${CARD},Oslo`,
      `Smith, Ann,${CARD}`,
    ].join("\n");

    await expect(planOf(content, COLUMNS)).resolves.toEqual(WAITS);
    await expect(
      planOf(content.replace(`Smith, Ann,${CARD}`, "Ann,A-1,Rome"), COLUMNS),
    ).resolves.toMatchObject({ ok: true });
  });

  it("counts for a doubtful column without a reason, not after one", async () => {
    const content = ["Name,Ref,City", `Ann,${CARD},Rome`, "Bo,x"].join("\n");

    const reasoned = await rowsOf(content, [
      ["note"],
      ["note", { override: OVERRIDE }],
      ["postal"],
    ]);

    expect(problemsIn(await rowsOf(content, COLUMNS))).toEqual([
      [],
      ["shifted_row"],
    ]);
    expect(problemsIn(reasoned)).toEqual([[], []]);
  });

  it("changes nothing for a file without such a column", async () => {
    const found = await planned(
      ["Ann,x,Rome", "Bo,x", "Smith, Ann,x,"],
      "Name,Shoe,City",
    );

    expect(problemsIn(found)).toEqual([[], [], []]);
  });
});

describe("a refused name above the row of names", () => {
  const CONTENT = ["Name,SSN", "Who,Reference", "Ann,123456789", ",1234"].join(
    "\n",
  );

  const planAt = async (
    rules?: ColumnRules,
    field: string | null = "note",
    content = CONTENT,
  ) => {
    const asked = await planInParts(
      () =>
        readTextInParts(
          { sourceRef: "r", sourceDigest: "d", parts: parts(content) },
          { ...comma, headerRow: 2 },
          TARGET,
        ),
      {
        mapping: mappingOf([["id"], [field, rules]]),
        requiredFields: ["id"],
        revisions: { catalog: "c", policy: "p" },
      },
    );

    if (!asked.ok) {
      return asked;
    }

    const groups: unknown[] = [];

    for await (const group of asked.value.rows()) {
      groups.push(group);
    }

    return groups;
  };

  it("holds the column until somebody gives a reason", async () => {
    await expect(planAt()).resolves.toEqual(WAITS);
    await expect(planAt({ override: OVERRIDE })).resolves.toMatchObject([
      { ok: true, value: [{ disposition: "proposed" }, {}] },
    ]);
  });

  it("keeps the values of a column that is left out away", async () => {
    const rows = await planAt(undefined, null);

    expect(JSON.stringify(rows)).toContain("missing_value");
    expect(JSON.stringify(rows)).not.toMatch(/1234/u);
  });

  it("holds a row whose cells moved, until somebody gives a reason", async () => {
    const moved = `${CONTENT}\nSmith, Ann`;

    await expect(planAt(undefined, null, moved)).resolves.toMatchObject([
      {
        value: [
          { disposition: "proposed" },
          {},
          { problems: [{ code: "shifted_row", value: "" }], cells: [] },
        ],
      },
    ]);
    await expect(
      planAt({ override: OVERRIDE }, "note", moved),
    ).resolves.toMatchObject([
      {
        value: [{ disposition: "proposed" }, {}, { disposition: "proposed" }],
      },
    ]);
  });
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
