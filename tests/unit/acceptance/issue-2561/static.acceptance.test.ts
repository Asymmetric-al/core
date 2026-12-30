import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { LIVE_IMPORT_OWNERS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import {
  calledName,
  DOMAIN,
  parse,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";
import ts from "typescript";

const NAME = "20270357360500_al2561_review_plan.sql";
const PLAN_JOB = `${DOMAIN}import-plan-job.ts`;
const MATCHED_PLAN = `${DOMAIN}matched-plan.ts`;

const sql = readFileSync(`supabase/migrations/${NAME}`, "utf-8");
const rollback = readFileSync(`supabase/migrations/rollback_${NAME}`, "utf-8");
const sources = repositorySources();
const modules = [...phase30Files(sources).modules];

const namesCalledIn = (file: string) => {
  const names = new Set<string>();

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      names.add(calledName(node.expression) ?? "");
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, sources.get(file) ?? ""));

  return names;
};

const callersOf = (name: string) =>
  modules.filter((file) => namesCalledIn(file).has(name));

describe("#2561 the check of an import", () => {
  it("asks for matches in the job and validates through the shared planner", () => {
    expect(callersOf("match")).toEqual([PLAN_JOB]);
    expect(namesCalledIn(PLAN_JOB)).toContain("validated");
    expect(callersOf("validate")).toEqual([MATCHED_PLAN]);
  });

  it("never asks an owner to write", () => {
    expect(namesCalledIn(PLAN_JOB)).not.toContain("apply");
    expect(namesCalledIn(MATCHED_PLAN)).not.toContain("apply");
  });

  it("has no live owner and no live matcher", () => {
    expect(LIVE_IMPORT_OWNERS).toBeUndefined();
  });
});

describe("#2561 migration and CI", () => {
  it("names its rollback, which takes away every table, column and new function", () => {
    expect(sql).toContain(`Down: rollback_${NAME}`);

    const tables = [...sql.matchAll(/^CREATE TABLE (\S+) \($/gm)].map(
      ([, table]) => table,
    );

    const columns = [...sql.matchAll(/ADD COLUMN (\w+)/g)].map(
      ([, column]) => column,
    );

    const functions = [
      ...sql.matchAll(/^CREATE FUNCTION ((?:public|tenant_guard)\.\w+)\(/gm),
    ].map(([, name]) => name);

    expect(tables).toEqual(["public.imports_migration_plan_decisions"]);
    expect(columns.length).toBeGreaterThan(0);
    expect(functions).toHaveLength(23);
    expect(
      [...tables, ...functions].filter(
        (name) =>
          !new RegExp(`DROP (?:TABLE|FUNCTION) ${name}\\b`).test(rollback),
      ),
    ).toEqual([]);
    expect(
      columns.filter((column) => !rollback.includes(`DROP COLUMN ${column}`)),
    ).toEqual([]);
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2561/review.realstack.acceptance.test.ts",
    ]);
  });
});
