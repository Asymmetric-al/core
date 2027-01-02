import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  importsOf,
  phase30Files,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import { expectProgramSuites } from "../shared/realstack-step";
import { ownRules } from "./own-rules";

const NAME = "20270357364400_al2559_column_overrides.sql";
const ORIGINAL = "20270357313500_al2557_import_records.sql";
const SHARED = "packages/lib/import/";
const CELLS = `${SHARED}cells/`;
const ACCOUNTING_CELLS = "packages/api/src/admin/accounting/file-values.ts";

const sources = repositorySources();

const importsFor = (file: string) =>
  importsOf(sources.get(file) ?? "").map(
    (specifier) => resolve(sources, file, specifier) ?? specifier,
  );

const readsFiles = [...sources.keys()].filter((file) =>
  importsFor(file).some(
    (imported) =>
      imported.startsWith(`${SHARED}text/`) || imported.startsWith(CELLS),
  ),
);

const inScope = [
  ...new Set([
    ...phase30Files(sources).modules,
    ...[...sources.keys()].filter((file) => file.startsWith(SHARED)),
    ...readsFiles,
    ACCOUNTING_CELLS,
  ]),
].filter((file) => !file.startsWith(CELLS));

const DOMAIN = "packages/api/src/admin/imports-migration/";

const WITH_A_REASON = [
  {
    file: "apps/admin/app/(app)/accounting/opening-file.ts",
    rules: "a date or an identifier",
    why: "The file of opening balances is a form of Accounting. Its one date, the end of a restriction, is written as the page gives it out or as a spreadsheet for US books saves it, and it accepts nothing else.",
  },
  {
    file: ACCOUNTING_CELLS,
    rules: "a date or an identifier, leading zeros, months or date formats",
    why: "Bank statements and journals share the accounting reader. It accepts two-digit years, mixed separators and short month names, which #2559 refuses for people.",
  },
  {
    file: `${DOMAIN}column-schemas.ts`,
    rules: "refused identifiers",
    why: "It names the two codes that the shared module answers with.",
  },
  {
    file: `${DOMAIN}import-words.ts`,
    rules: "refused identifiers",
    why: "It holds the sentences for the codes of the shared module.",
  },
  {
    file: `${DOMAIN}outcome-codes.ts`,
    rules: "refused identifiers",
    why: "It holds the sentences for a refused request.",
  },
  {
    file: `${DOMAIN}telemetry.ts`,
    rules: "a date or an identifier",
    why: "It checks the name of a monitor and never sees a cell.",
  },
  {
    file: `${SHARED}text/row.ts`,
    rules: "a date or an identifier",
    why: "It recognizes a row of totals by its amounts and reads no cell for a field.",
  },
  {
    file: `${SHARED}xlsx/formats.ts`,
    rules: "a shortened number, leading zeros",
    why: "It reads the number format of a workbook and counts the digits of a stored number for the marks beside a cell. The value of the cell stays as the file holds it.",
  },
  {
    file: `${SHARED}xlsx/sheet.ts`,
    rules: "a date or an identifier, a shortened number",
    why: "It checks that a number cell of a workbook holds a number, and decides nothing about a field.",
  },
] as const;

describe("#2559 one place decides how a cell is read", () => {
  it("looks at the import modules, the reader and whoever calls the reader", () => {
    expect(inScope).toEqual(
      expect.arrayContaining([
        `${SHARED}text/plan.ts`,
        "packages/api/src/admin/accounting/bank-reading.ts",
        ACCOUNTING_CELLS,
        "packages/api/src/admin/imports-migration/import-files.ts",
        "apps/admin/features/data-tools/import-page/column-rules.tsx",
      ]),
    );
  });

  it.each([
    ["an identifier", String.raw`const ssn = /^\d{3}-\d{2}-\d{4}$/;`],
    ["a date", String.raw`const day = new RegExp("^[0-9]{4}-[0-9]{2}$");`],
    [
      "an identifier in a tagged template",
      "const ssn = new RegExp(String.raw`^\\d{3}-\\d{2}$`, `u`);",
    ],
    [
      "an identifier in a template with parts",
      ["const ssn = new RegExp(String.raw`^\\d{3}$", "{dash}\\d{2}$`);"].join(
        "",
      ),
    ],
    ["a date read by the runtime", "const at = Date.parse(cell);"],
    ["a shortened number", String.raw`const short = /^\d\.\d+e\+\d+$/i;`],
    ["leading zeros", 'const id = cell.replace(/^0+/, "");'],
    ["a blank token", 'const blank = cell === "N/A";'],
    ["a month", 'const months = ["January", "February"];'],
    ["a date format", 'const format = "dd/mm/yyyy";'],
    ["a refused header", 'const refused = ["Social Security", "CVV"];'],
  ])("recognizes a second rule for %s", (_, text) => {
    expect(ownRules("copy.ts", text)).not.toEqual([]);
  });

  it("finds no other rule for cells in any of them", () => {
    const found = inScope.flatMap((file) => {
      const rules = ownRules(file, sources.get(file) ?? "");

      return rules.length === 0 ? [] : [`${file}: ${rules.join(", ")}`];
    });

    expect(found.sort()).toEqual(
      WITH_A_REASON.map(({ file, rules }) => `${file}: ${rules}`).sort(),
    );
  });
});

describe("#2559 the module for cells", () => {
  const own = [...sources.keys()].filter((file) => file.startsWith(CELLS));

  it("reaches nothing outside itself", () => {
    expect(own.length).toBeGreaterThan(5);
    expect(
      own.flatMap(importsFor).filter((imported) => !imported.startsWith(CELLS)),
    ).toEqual([]);
  });

  it("is used through its one entry", () => {
    const passedBy = [...sources.keys()]
      .filter((file) => !file.startsWith(CELLS))
      .flatMap(importsFor)
      .filter(
        (imported) =>
          imported.startsWith(CELLS) && imported !== `${CELLS}index.ts`,
      );

    expect(passedBy).toEqual([]);
  });
});

describe("#2559 migration and CI", () => {
  const read = (file: string) =>
    readFileSync(`supabase/migrations/${file}`, "utf-8");

  const bodyIn = (file: string) => {
    const text = read(file);

    const start = text.indexOf(
      "FUNCTION tenant_guard.record_data_import_columns(",
    );

    return text.slice(start, text.indexOf("\n$$;", start));
  };

  it("names its rollback, which restores the function of #2557", () => {
    expect(read(NAME)).toContain(`Down: rollback_${NAME}`);
    expect(bodyIn(ORIGINAL)).not.toBe("");
    expect(bodyIn(`rollback_${NAME}`)).toBe(bodyIn(ORIGINAL));
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectProgramSuites([
      "tests/unit/acceptance/issue-2559/overrides.realstack.acceptance.test.ts",
    ]);
  });
});
