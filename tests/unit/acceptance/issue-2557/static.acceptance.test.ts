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

const NAME = "20270357313500_al2557_import_records.sql";
const PLAN = "packages/lib/import/text/plan.ts";
const sources = repositorySources();
const modules = [...phase30Files(sources).modules];

const callersOf = (...names: string[]) =>
  [...sources].flatMap(([file, text]) => {
    let calls = false;

    const visit = (node: ts.Node) => {
      calls ||=
        ts.isCallExpression(node) &&
        names.includes(calledName(node.expression));
      ts.forEachChild(node, visit);
    };

    visit(parse(file, text));

    return calls ? [file] : [];
  });

describe("#2557 one plan builder", () => {
  it("is the shared one, asked by one import module and the bank statement reader", () => {
    expect(sources.get(PLAN)).toContain("export async function planInParts");
    expect(
      callersOf("planInParts", "buildPlan").filter((file) => file !== PLAN),
    ).toEqual([
      "packages/api/src/admin/accounting/bank-reading.ts",
      `${DOMAIN}import-files.ts`,
    ]);
  });

  it("reaches the first importer's code from no Phase 30 module", () => {
    expect(modules).toContain(`${DOMAIN}import-commands.ts`);
    expect(
      modules.filter((file) =>
        /import_batches|import-batch|\/imports\/(?!migration)/.test(
          sources.get(file) ?? "",
        ),
      ),
    ).toEqual([]);
  });
});

describe("#2557 owners", () => {
  it("are not connected yet, so no file can be taken in", () => {
    expect(LIVE_IMPORT_OWNERS).toBeUndefined();
  });
});

describe("#2557 migration and CI", () => {
  const sql = readFileSync(`supabase/migrations/${NAME}`, "utf-8");

  it("names its rollback, which drops the six tables", () => {
    expect(sql).toContain(`Down: rollback_${NAME}`);

    const rollback = readFileSync(
      `supabase/migrations/rollback_${NAME}`,
      "utf-8",
    );

    const created = [...sql.matchAll(/^CREATE TABLE (\S+) \($/gm)].map(
      ([, table]) => table,
    );

    expect(created).toHaveLength(6);
    expect(created.filter((table) => !rollback.includes(`${table}`))).toEqual(
      [],
    );
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2557/import-records.realstack.acceptance.test.ts",
    ]);
  });
});
