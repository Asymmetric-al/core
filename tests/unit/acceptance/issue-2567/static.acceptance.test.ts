import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
import { DOMAIN } from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";

const files = readdirSync(DOMAIN).filter((file) => file.endsWith(".ts"));

const readers = (match: RegExp) =>
  files.filter((file) => match.test(readFileSync(DOMAIN + file, "utf-8")));

test("#2567 uses the clean-file reader and existing review pages as the only cell sources", () => {
  expect(readers(/custody\s*\.\s*read\s*\(/u)).toEqual(["import-files.ts"]);

  const migration = readFileSync(
    "supabase/migrations/20270357366646_al2567_plan_edits.sql",
    "utf-8",
  );

  const command = migration.slice(
    migration.indexOf("CREATE FUNCTION tenant_guard.edit_import_problem_rows"),
    migration.indexOf("CREATE FUNCTION tenant_guard.read_import_cell_edits"),
  );

  expect(command).toContain("FROM private.import_review_source");
  expect(command).not.toMatch(
    /(?:FROM|JOIN) public\.imports_migration_staged_rows/u,
  );
  expect(readers(/createReviewRecords\(/u)).toContain("plan-edits.ts");
  expect(readers(/read_import_cell_edits/u)).toEqual([
    "import-plan-records.ts",
  ]);
  expect(readers(/imports_migration_staged_rows/u)).toEqual([]);
});

test("#2567 runs the real correction contract in migrate", () => {
  expect(
    readFileSync(".github/workflows/ci-integration.yml", "utf-8"),
  ).toContain("issue-2567/corrections.realstack.acceptance.test.ts");
  expectRealstackStep("Verify tenant isolation (real stack)", [
    "tests/unit/acceptance/issue-2567/corrections.realstack.acceptance.test.ts",
  ]);
});

test("#2567 writes only with the shared workbook writer and reads guarded review rows", () => {
  const source = readFileSync(`${DOMAIN}row-download.ts`, "utf-8");
  expect(source).toContain('import { writeWorkbook } from "@asym/lib/xlsx"');
  expect(source).toContain("createReviewRecords(");
  expect(source).not.toMatch(
    /quotePrefix|inlineStr|csvSafe|\.replace\(|trigger|formula|encode|\.rpc\(/iu,
  );
});
