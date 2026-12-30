import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { COLUMN_MODES } from "../../../../packages/api/src/admin/imports-migration/column-labels";
import { whyNotClear } from "../../../../packages/api/src/admin/imports-migration/column-modes";
import { importAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import type {
  PeopleField,
  PeopleFieldKind,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { PEOPLE_FIELD_KINDS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { MODE_NAMES } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { DOMAIN } from "../shared/phase-30-sources";
import { discoverProgramSuites } from "../../../../scripts/github/run-realstack-shard.mjs";

const MIGRATION = "20270357469700_al2575_fill_or_ignore.sql";

const REPLACE_MIGRATION = "20270357469900_al2575_replace_values.sql";

const CLEAR_MIGRATION = "20270357469975_al2575_clear_values.sql";

const read = (file: string) => readFileSync(file, "utf-8");

const functionsIn = (sql: string) =>
  [
    ...sql.matchAll(
      /^CREATE (?:OR REPLACE )?FUNCTION tenant_guard\.([a-z_]+)\(/gmu,
    ),
  ].map(([, name]) => name);

const PAGE = "apps/admin/features/data-tools/import-page/";

const pageFiles = readdirSync(PAGE).map((file) => PAGE + file);

describe("#2575 the choices for a column", () => {
  it("are the three of today, by their names, and none makes a blank cell clear", () => {
    expect(COLUMN_MODES).toEqual(["fill_empty", "replace", "ignore"]);
    expect(MODE_NAMES).toEqual({
      fill_empty: "Fill empty only",
      replace: "Replace",
      ignore: "Ignore",
    });

    expect(
      importAnswer.shape.columnModes.unwrap().element.shape.mode.options,
    ).toEqual(COLUMN_MODES);
  });

  it("use no word that people don't know", () => {
    for (const file of [
      ...pageFiles,
      `${DOMAIN}import-words.ts`,
      `${DOMAIN}import-history.ts`,
      `${DOMAIN}outcome-codes.ts`,
    ]) {
      expect(read(file), file).not.toMatch(
        /overwrite|merge mode|upsert|blank means delete/iu,
      );
    }
  });
});

describe("#2575 what a column can clear", () => {
  const CLEARABLE: Readonly<Record<PeopleFieldKind, boolean>> = {
    text: true,
    date: true,
    option: true,
    yes_no: true,
    source_id: false,
    email: false,
    phone: false,
    address: false,
    postal_code: false,
    makes_primary: false,
    makes_current: false,
    tag: false,
    list: false,
    household_id: false,
    household_person: false,
    restriction: false,
    opt_in_date: false,
  };

  it("is only a field that holds one value and isn't needed for a person", () => {
    const column = {
      column: 1,
      header: "Field",
      empty: false,
      field: "field",
      proposed: null,
    };

    const SINGLE = {
      key: "field",
      label: "Field",
      kind: "text",
      cardinality: "single",
      required: false,
    } as const;

    const refusedFor = (field: PeopleField) =>
      whyNotClear(column, [column], [field]);

    expect(
      Object.fromEntries(
        PEOPLE_FIELD_KINDS.map((kind) => [
          kind,
          refusedFor({ ...SINGLE, kind }) === undefined,
        ]),
      ),
    ).toEqual(CLEARABLE);

    for (const field of [
      { ...SINGLE, required: true },
      { ...SINGLE, cardinality: "multiple" as const },
      { ...SINGLE, partOf: "address" },
    ]) {
      expect(refusedFor(field)).toBe("not_clearable");
    }
  });

  it("goes to the owner of People in one place", () => {
    const callers = readdirSync(DOMAIN, { recursive: true, encoding: "utf-8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => /\.clearPersonField\(/u.test(read(DOMAIN + file)));

    expect(callers).toEqual(["row-writer.ts"]);
  });
});

describe("#2575 migration and CI", () => {
  it("lets one command write the choice, and hands it to the check", () => {
    const sql = read(`supabase/migrations/${MIGRATION}`);

    expect(sql).toContain(`Down: rollback_${MIGRATION}`);
    expect(sql.match(/SET column_modes =/gu)).toHaveLength(1);
    const down = read(`supabase/migrations/rollback_${MIGRATION}`);

    for (const direction of [sql, down]) {
      expect(
        [
          ...direction.matchAll(/^CREATE OR REPLACE FUNCTION ([a-z_.]+)\(/gmu),
        ].map(([, name]) => name),
      ).toEqual([
        "tenant_guard.read_data_import_plan",
        "tenant_guard.read_import_plan_chunk",
        "tenant_guard.read_data_import",
      ]);
    }
  });

  it("asks for the right to replace in every step from the choice to the last row, and goes back in one file", () => {
    const sql = read(`supabase/migrations/${REPLACE_MIGRATION}`);

    const replaced = [
      "count_writable_import_people",
      "hold_import",
      "set_data_import_column_mode",
      "count_data_import_people",
      "read_data_import",
      "confirm_data_import",
      "resume_data_import",
      "read_import_job",
      "read_import_chunk",
      "record_data_import_columns",
    ];

    expect(sql).toContain(`Down: rollback_${REPLACE_MIGRATION}`);
    expect(sql.match(/ column_modes = /gu)).toHaveLength(2);
    expect(functionsIn(sql)).toEqual(["import_plan_needs", ...replaced]);

    const down = read(`supabase/migrations/rollback_${REPLACE_MIGRATION}`);

    expect(functionsIn(down)).toEqual(replaced);

    for (const each of [sql, down]) {
      expect(each).toContain(
        "CREATE OR REPLACE FUNCTION private.guard_imports_migration_import()",
      );
    }

    expect(down).toContain(
      "DROP FUNCTION tenant_guard.import_plan_needs(jsonb);",
    );
  });

  it("lets one command write a Clear, asks for its right in every step, and goes back in one file", () => {
    const sql = read(`supabase/migrations/${CLEAR_MIGRATION}`);

    const early = [
      "import_plan_needs",
      "count_writable_import_people",
      "import_history",
    ];

    const late = [
      "count_data_import_people",
      "read_data_import",
      "read_data_import_plan",
      "read_import_plan_chunk",
      "confirm_data_import",
      "resume_data_import",
      "record_import_lost_fields",
      "read_import_chunk",
    ];

    expect(sql).toContain(`Down: rollback_${CLEAR_MIGRATION}`);
    expect(sql.match(/SET column_clears =/gu)).toHaveLength(1);
    expect(functionsIn(sql)).toEqual([
      "import_clears_confirmed",
      ...early,
      "set_data_import_column_clear",
      ...late,
    ]);

    const down = read(`supabase/migrations/rollback_${CLEAR_MIGRATION}`);

    expect(functionsIn(down)).toEqual([...early, ...late]);

    for (const each of [sql, down]) {
      expect(each).toContain(
        "CREATE OR REPLACE FUNCTION private.guard_imports_migration_import()",
      );
    }

    for (const gone of [
      "DROP FUNCTION public.set_data_import_column_clear(",
      "DROP FUNCTION tenant_guard.set_data_import_column_clear(",
      "DROP FUNCTION tenant_guard.import_clears_confirmed(",
      "DROP COLUMN column_clears",
      "DROP COLUMN clear_choice",
    ]) {
      expect(down).toContain(gone);
    }
  });

  it("runs the real-database suite in the integration job", () => {
    expect(discoverProgramSuites()).toContain(
      "tests/unit/acceptance/issue-2575/modes.realstack.acceptance.test.ts",
    );
  });
});
