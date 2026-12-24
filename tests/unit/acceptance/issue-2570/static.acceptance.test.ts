import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { HELD_ROW_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import {
  calledName,
  DOMAIN,
  parse,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";

const NAME = "20270357373000_al2570_held_rows.sql";
const REVIEW_PLAN = "20270357360500_al2561_review_plan.sql";

const readMigration = (name: string) =>
  readFileSync(`supabase/migrations/${name}`, "utf-8");

const sql = readMigration(NAME);
const rollback = readMigration(`rollback_${NAME}`);
const sources = repositorySources();
const modules = [...phase30Files(sources).modules];

const callersOf = (name: string) =>
  modules.filter((file) => {
    let calls = false;

    const visit = (node: ts.Node) => {
      calls ||=
        ts.isCallExpression(node) && calledName(node.expression) === name;
      ts.forEachChild(node, visit);
    };

    visit(parse(file, sources.get(file) ?? ""));

    return calls;
  });

const REPLACED = ["record_import_plan_rows", "read_import_plan_chunk"];

const functionIn = (text: string, name: string) =>
  new RegExp(
    `CREATE (?:OR REPLACE )?(FUNCTION tenant_guard\\.${name}\\([\\s\\S]*?\\n\\$\\$;)`,
  ).exec(text)?.[1] ?? "";

describe("#2570 the hold rule", () => {
  it("is asked in one place, by the check", () => {
    expect(callersOf("holdRows")).toEqual([`${DOMAIN}import-plan-job.ts`]);

    for (const port of [
      "staffAmong",
      "deceasedAmong",
      "auditRestrictedMatches",
    ]) {
      expect(callersOf(port), port).toEqual([`${DOMAIN}hold-rule.ts`]);
    }
  });

  it("has its words in one place, and names no protection in them", () => {
    expect(HELD_ROW_WORDS).toBe(
      "Held for review: someone who can see the matching records will review these rows. Nothing has changed for them.",
    );
    expect(
      modules.filter((file) =>
        (sources.get(file) ?? "").includes("someone who can see the matching"),
      ),
    ).toEqual([`${DOMAIN}import-words.ts`]);
    expect(HELD_ROW_WORDS).not.toMatch(
      /block|fail|quarantin|restrict|protect|staff|deceased/i,
    );
  });
});

describe("#2570 migration and CI", () => {
  it("stores no reason for a hold", () => {
    const table =
      /CREATE TABLE public\.imports_migration_held_rows \([\s\S]*?\n\);/.exec(
        sql,
      )?.[0] ?? "";

    expect(
      [...table.matchAll(/^ {2}([a-z_]+) /gm)].map(([, column]) => column),
    ).toEqual([
      "tenant_id",
      "environment",
      "import_id",
      "plan_revision",
      "row_number",
      "record_id",
      "record_revision",
      "state",
      "prepared_by",
      "held_at",
      "retention_class",
    ]);
  });

  it("names its rollback, which takes away what is new and restores the earlier functions", () => {
    expect(sql).toContain(`Down: rollback_${NAME}`);
    expect(rollback).toContain(
      "DROP TABLE public.imports_migration_held_rows;",
    );
    expect(rollback).toContain(
      "DROP FUNCTION private.guard_imports_migration_held_row();",
    );

    for (const name of REPLACED) {
      const earlier = functionIn(readMigration(REVIEW_PLAN), name);

      expect(earlier, name).toContain("v_lease");
      expect(functionIn(rollback, name), name).toBe(earlier);
      expect(functionIn(sql, name), name).not.toBe(earlier);
    }
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2570/held.realstack.acceptance.test.ts",
    ]);
  });
});
