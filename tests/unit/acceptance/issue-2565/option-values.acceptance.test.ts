import { describe, expect, it } from "vitest";

import { countOptionValues, createOptionReader } from "@asym/lib/import/cells";
import type { OptionColumn } from "@asym/lib/import/cells";
import { planInParts, readTextInParts } from "@asym/lib/import/text";
import type { ImportTargetProfile, ImportPlanRow } from "@asym/lib/import/text";
import { comma, d17Profile } from "../issue-2083/fixtures";

const fields: ImportTargetProfile = {
  ...d17Profile,
  fields: [
    { key: "name", kind: "text", cardinality: "single" },
    { key: "frequency", kind: "option", cardinality: "single" },
  ],
};

async function* parts(content: string) {
  yield await Promise.resolve(new TextEncoder().encode(content));
}

async function plannedRows(
  content: string,
  choices: readonly OptionColumn[] = [],
  required = false,
) {
  const reviewed = await planInParts(
    () =>
      readTextInParts(
        { sourceRef: "ref", sourceDigest: "digest", parts: parts(content) },
        comma,
        fields,
      ),
    {
      mapping: {
        version: "3",
        columns: [
          { column: 1, field: "name" },
          { column: 2, field: "frequency", rules: { blankTokens: ["N/A"] } },
        ],
      },
      optionColumns: choices,
      requiredFields: required ? ["name", "frequency"] : ["name"],
      revisions: { catalog: "catalog-1", policy: "policy-1" },
    },
  );

  if (!reviewed.ok) {
    throw new Error(reviewed.code);
  }

  const rows: ImportPlanRow[] = [];

  for await (const group of reviewed.value.rows()) {
    if (!group.ok) {
      throw new Error(group.code);
    }

    rows.push(...group.value);
  }

  return rows;
}

const frequency: OptionColumn = {
  column: 2,
  field: "frequency",
  optionIds: ["freq_m", "freq_q"],
  choices: [
    { source: "Every month", optionId: "freq_m" },
    { source: "Once only", optionId: null },
  ],
};

describe("#2565 values of a code column", () => {
  it("never proposes the file's words as an option without a match", async () => {
    await expect(
      plannedRows("Name,Frequency\nAna,Weekly"),
    ).resolves.toMatchObject([
      {
        disposition: "needs_correction",
        effects: [],
        problems: [
          {
            field: "frequency",
            column: 2,
            code: "unknown_option",
            value: "Weekly",
          },
        ],
      },
    ]);
  });

  it("counts case, spacing and punctuation variants once per source value and honours only declared blanks", () => {
    const grouped = countOptionValues(
      [
        "Every month",
        "EVERY-month",
        " every  MONTH. ",
        "Everymonth",
        "Été",
        "E\u0301TE\u0301",
        "ete",
        "N/A",
        "  n/a ",
        " ",
        "?",
        "-",
      ],
      ["N/A"],
    );

    expect(grouped).toEqual([
      { source: "Every month", rows: 4 },
      { source: "Été", rows: 2 },
      { source: "ete", rows: 1 },
      { source: "?", rows: 1 },
      { source: "-", rows: 1 },
    ]);
  });

  it.each([
    ["ΝΕΟΣ ΜΗΝΑΣ", "ΝΕΟΣ-ΜΗΝΑΣ", "ΝΕΟΣΜΗΝΑΣ", "νεος μηνας", "νεοσμηνας"],
    ["ΚΟΣΜΟΣ", "ΚΟΣ-ΜΟΣ", "κοσμος", "κοσμοσ"],
  ])(
    "groups and looks up %s across word boundaries and both lowercase sigmas",
    (source, ...variants) => {
      const values = [source, ...variants];

      const read = createOptionReader({
        ...frequency,
        choices: [{ source, optionId: "freq_m" }],
      });

      expect
        .soft(countOptionValues(values))
        .toEqual([{ source, rows: values.length }]);
      expect(values.map(read)).toEqual(values.map(() => "freq_m"));
    },
  );

  it("keeps accents and dotted and dotless i distinct", () => {
    expect(countOptionValues(["οι", "οί", "I", "i", "İ", "ı"])).toEqual([
      { source: "οι", rows: 1 },
      { source: "οί", rows: 1 },
      { source: "I", rows: 2 },
      { source: "İ", rows: 1 },
      { source: "ı", rows: 1 },
    ]);
  });

  it("writes the chosen stable key for variants and leaves out only the chosen cell", async () => {
    const rows = await plannedRows(
      "Name,Frequency\nAna,EVERY MONTH!\nBen,every-month\nCy,Once.only\nDi,N/A",
      [frequency],
    );

    expect(rows.map(({ disposition }) => disposition)).toEqual(
      Array.from({ length: 4 }, () => "proposed"),
    );
    expect(
      rows.map(({ effects }) => effects.map(({ value }) => value)),
    ).toEqual([["Ana", "freq_m"], ["Ben", "freq_m"], ["Cy"], ["Di"]]);
  });

  it("marks a required left-out value as missing and refuses the whole row", async () => {
    await expect(
      plannedRows("Name,Frequency\nAna,Once only", [frequency], true),
    ).resolves.toMatchObject([
      {
        disposition: "needs_correction",
        effects: [],
        problems: [{ code: "missing_value", field: "frequency", column: 2 }],
      },
    ]);
  });

  it("keeps the decision on its own column and ignores a match supplied for plain text", async () => {
    const text = { ...frequency, column: 1, field: "name" };

    const rows = await plannedRows("Name,Frequency\nEvery month,Every month", [
      text,
      frequency,
    ]);

    expect(rows[0]?.effects.map(({ value }) => value)).toEqual([
      "Every month",
      "freq_m",
    ]);
  });

  it("does not pick one of two declarations of the same option column", async () => {
    await expect(
      plannedRows("Name,Frequency\nAna,Every month", [frequency, frequency]),
    ).resolves.toMatchObject([
      {
        disposition: "needs_correction",
        effects: [],
        problems: [{ code: "unknown_option" }],
      },
    ]);
  });

  it.each([
    ["removed option", { ...frequency, optionIds: ["freq_q"] }],
    ["other field", { ...frequency, field: "status" }],
    ["other column", { ...frequency, column: 1 }],
    [
      "conflicting decision",
      {
        ...frequency,
        choices: [
          ...frequency.choices,
          { source: "every-month", optionId: "freq_q" },
        ],
      },
    ],
  ] as const)("rejects an invalid match (%s)", async (_reason, wrong) => {
    await expect(
      plannedRows("Name,Frequency\nAna,Every month", [wrong], true),
    ).resolves.toMatchObject([
      {
        disposition: "needs_correction",
        effects: [],
        problems: [{ code: "unknown_option", field: "frequency" }],
      },
    ]);
  });
});
