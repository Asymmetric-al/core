import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { COLUMN_MODES } from "../../../../packages/api/src/admin/imports-migration/column-labels";
import { importAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { MODE_NAMES } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { DOMAIN } from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";

const MIGRATION = "20270357469700_al2575_fill_or_ignore.sql";

const read = (file: string) => readFileSync(file, "utf-8");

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
    for (const file of [...pageFiles, `${DOMAIN}import-words.ts`]) {
      expect(read(file), file).not.toMatch(
        /overwrite|merge mode|upsert|blank means delete/iu,
      );
    }
  });
});

describe("#2575 migration and CI", () => {
  it("lets one command write the choice, and hands it to the check", () => {
    const sql = read(`supabase/migrations/${MIGRATION}`);

    expect(sql).toContain(`Down: rollback_${MIGRATION}`);
    expect(sql.match(/SET column_modes =/gu)).toHaveLength(1);
    expect(
      [...sql.matchAll(/^CREATE OR REPLACE FUNCTION ([a-z_.]+)\(/gmu)].map(
        ([, name]) => name,
      ),
    ).toEqual([
      "tenant_guard.read_import_plan_chunk",
      "tenant_guard.read_data_import",
    ]);
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2575/modes.realstack.acceptance.test.ts",
    ]);
  });
});
