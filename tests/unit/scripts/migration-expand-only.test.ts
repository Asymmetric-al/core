import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  extractDefinedFunctionNames,
  findDestructiveStatements,
  hasExpandOnlyAnnotation,
  verifyMigrationExpandOnly,
} from "../../../scripts/verify/migration-expand-only.mjs";
import { loadWorkflowJobs, type WorkflowStep } from "../helpers/workflow-yaml";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempMigration(name: string, content: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "migration-expand-only-"));
  tempDirs.push(dir);
  const filePath = path.join(dir, name);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

describe("migration-expand-only guard", () => {
  it("flags DROP FUNCTION, DROP COLUMN, DROP TABLE, ALTER TABLE RENAME, ALTER COLUMN TYPE, and REVOKE ON FUNCTION", () => {
    const sql = [
      "BEGIN;",
      "DROP FUNCTION public.legacy_reader(uuid);",
      "ALTER TABLE public.profiles DROP COLUMN role;",
      "DROP TABLE public.legacy_staging;",
      "ALTER TABLE public.donors RENAME COLUMN old_name TO new_name;",
      "ALTER TABLE public.funds ALTER COLUMN code TYPE text;",
      "REVOKE EXECUTE ON FUNCTION public.existing_rpc(uuid) FROM authenticated;",
      "REVOKE ALL ON FUNCTION public.existing_worker(uuid) FROM service_role;",
      "COMMIT;",
    ].join("\n");

    const findings = findDestructiveStatements(sql);
    expect(findings.map((f) => f.kind)).toEqual([
      "DROP_FUNCTION",
      "DROP_COLUMN",
      "DROP_TABLE",
      "ALTER_TABLE_RENAME",
      "ALTER_COLUMN_TYPE",
      "REVOKE_FUNCTION_EXECUTE",
      "REVOKE_FUNCTION_EXECUTE",
    ]);
  });

  it("ignores destructive SQL inside -- Down blocks, line comments, block comments, and function bodies", () => {
    const sql = [
      "-- Down begins",
      "-- BEGIN;",
      "-- DROP FUNCTION public.new_reader(uuid);",
      "-- ALTER TABLE public.profiles DROP COLUMN added_col;",
      "-- DROP TABLE public.new_table;",
      "-- REVOKE EXECUTE ON FUNCTION public.new_reader(uuid) FROM authenticated;",
      "-- COMMIT;",
      "-- Down ends",
      "/* DROP TABLE public.commented_out; */",
      "BEGIN;",
      "ALTER TABLE public.profiles ADD COLUMN added_col text;",
      "CREATE FUNCTION public.new_reader(p_id uuid) RETURNS text LANGUAGE sql AS $$",
      "  SELECT 'DROP FUNCTION public.not_real()';",
      "$$;",
      "REVOKE ALL ON FUNCTION public.new_reader(uuid) FROM PUBLIC, anon, authenticated, service_role;",
      "GRANT EXECUTE ON FUNCTION public.new_reader(uuid) TO authenticated;",
      "COMMIT;",
    ].join("\n");

    expect(findDestructiveStatements(sql)).toEqual([]);
  });

  it("allows REVOKE on an existing function when the same migration re-grants EXECUTE to that role", () => {
    const sql = [
      "BEGIN;",
      "CREATE OR REPLACE FUNCTION public.existing_reader(p_id uuid) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
      "REVOKE ALL ON FUNCTION public.existing_reader(uuid) FROM PUBLIC, anon, authenticated, service_role;",
      "GRANT EXECUTE ON FUNCTION public.existing_reader(uuid) TO authenticated, service_role;",
      "COMMIT;",
    ].join("\n");

    expect(findDestructiveStatements(sql)).toEqual([]);
  });

  it("flags REVOKE on an existing function when service_role is revoked and not re-granted", () => {
    const sql = [
      "BEGIN;",
      "CREATE OR REPLACE FUNCTION public.existing_reader(p_id uuid) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
      "REVOKE ALL ON FUNCTION public.existing_reader(uuid) FROM PUBLIC, anon, authenticated, service_role;",
      "GRANT EXECUTE ON FUNCTION public.existing_reader(uuid) TO authenticated;",
      "COMMIT;",
    ].join("\n");

    const findings = findDestructiveStatements(sql);
    expect(findings).toEqual([
      expect.objectContaining({
        kind: "REVOKE_FUNCTION_EXECUTE",
        detail: expect.stringContaining("service_role"),
      }),
    ]);
  });

  it("recognizes valid CONTRACT-MIGRATION and EXPAND-EXCEPTION header annotations and rejects incomplete ones", () => {
    expect(
      hasExpandOnlyAnnotation(
        "-- CONTRACT-MIGRATION: after-release=11 issue=AL-2671\nBEGIN;\nDROP COLUMN x;\nCOMMIT;\n",
      ),
    ).toBe(true);
    expect(
      hasExpandOnlyAnnotation(
        "-- EXPAND-EXCEPTION: revoke unused internal overload issue=AL-2671\nBEGIN;\nCOMMIT;\n",
      ),
    ).toBe(true);
    expect(
      hasExpandOnlyAnnotation(
        "-- CONTRACT-MIGRATION: after-release=11\nBEGIN;\nCOMMIT;\n",
      ),
    ).toBe(false);
    expect(
      hasExpandOnlyAnnotation(
        "BEGIN;\n-- CONTRACT-MIGRATION: after-release=11 issue=AL-2671\nDROP TABLE public.x;\nCOMMIT;\n",
      ),
    ).toBe(false);
  });

  it("verifies explicit --files fixtures for unannotated failures and annotated passes", () => {
    const unannotated = makeTempMigration(
      "20270201010000_drop_col.sql",
      "BEGIN;\nALTER TABLE public.donors DROP COLUMN profile_id;\nCOMMIT;\n",
    );
    const annotated = makeTempMigration(
      "20270201020000_contract_drop.sql",
      "-- CONTRACT-MIGRATION: after-release=11 issue=AL-2678\nBEGIN;\nALTER TABLE public.donors DROP COLUMN profile_id;\nCOMMIT;\n",
    );
    const expandOnly = makeTempMigration(
      "20270201030000_expand_add.sql",
      "-- Down:\n-- DROP TABLE public.new_notes;\nBEGIN;\nCREATE TABLE public.new_notes (id uuid primary key);\nCOMMIT;\n",
    );

    const failResult = verifyMigrationExpandOnly({ files: [unannotated] });
    expect(failResult.ok).toBe(false);
    expect(failResult.violations).toEqual([
      expect.objectContaining({
        file: unannotated,
        kind: "DROP_COLUMN",
      }),
    ]);

    const passResult = verifyMigrationExpandOnly({
      files: [annotated, expandOnly],
    });
    expect(passResult.ok).toBe(true);
    expect(passResult.violations).toEqual([]);
  });

  it("gracefully handles an unavailable base ref without crashing when --require-base is omitted, and fails when --require-base is set", () => {
    const logs: string[] = [];
    const result = verifyMigrationExpandOnly({
      base: "refs/heads/definitely-does-not-exist-b1-guard",
      log: (line: string) => logs.push(line),
    });
    expect(result.ok).toBe(true);
    expect(result.skippedBase).toBe(true);
    expect(logs.join("\n")).toContain("definitely-does-not-exist-b1-guard");

    const errors: string[] = [];
    const strictResult = verifyMigrationExpandOnly({
      base: "refs/heads/definitely-does-not-exist-b1-guard",
      requireBase: true,
      error: (line: string) => errors.push(line),
    });
    expect(strictResult.ok).toBe(false);
    expect(strictResult.skippedBase).toBe(false);
    expect(errors.join("\n")).toContain("--require-base");

    const cli = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, "scripts/verify/migration-expand-only.mjs"),
        "--base",
        "refs/heads/definitely-does-not-exist-b1-guard",
        "--require-base",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(cli.status).not.toBe(0);
    expect(cli.stderr).toContain("--require-base");
  });

  it("allows CREATE OR REPLACE FUNCTION + REVOKE/GRANT for brand-new functions while still flagging revokes on pre-existing functions", () => {
    const sql = `
      CREATE OR REPLACE FUNCTION public.brand_new_helper() RETURNS void LANGUAGE sql AS $$ SELECT NULL; $$;
      REVOKE ALL ON FUNCTION public.brand_new_helper() FROM PUBLIC, anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.brand_new_helper() TO authenticated;
    `;
    expect(
      findDestructiveStatements(sql, { existingFunctions: new Set() }),
    ).toEqual([]);
    expect(
      findDestructiveStatements(sql, {
        existingFunctions: new Set(["public.brand_new_helper()"]),
      }),
    ).toEqual([
      expect.objectContaining({
        kind: "REVOKE_FUNCTION_EXECUTE",
      }),
    ]);
  });

  it("parses PostgreSQL E'...' backslash-escaped literals without swallowing subsequent destructive DDL", () => {
    const sql = [
      "BEGIN;",
      "SELECT E'escaped quote \\' and backslash \\\\';",
      "DROP TABLE public.after_escape_string;",
      "SELECT e'trailing backslash \\\\';",
      "DROP FUNCTION public.after_lowercase_escape(uuid);",
      "SELECT 'ordinary doubled '' quote with trailing backslash \\';",
      "DROP TABLE public.after_ordinary_string;",
      "COMMIT;",
    ].join("\n");

    const findings = findDestructiveStatements(sql);
    expect(findings.map((f) => f.kind)).toEqual([
      "DROP_TABLE",
      "DROP_FUNCTION",
      "DROP_TABLE",
    ]);
  });

  it("detects ALTER TABLE DROP and RENAME without the optional COLUMN keyword while allowing non-column drops", () => {
    const destructiveSql = [
      "BEGIN;",
      "ALTER TABLE public.profiles DROP legacy_role;",
      "ALTER TABLE public.profiles DROP IF EXISTS old_tenant_id CASCADE;",
      "ALTER TABLE public.donors RENAME legacy_name TO display_name;",
      "ALTER TABLE public.funds DROP CONSTRAINT funds_code_check, DROP deprecated_flag;",
      "COMMIT;",
    ].join("\n");

    const findings = findDestructiveStatements(destructiveSql);
    expect(findings.map((f) => f.kind)).toEqual([
      "DROP_COLUMN",
      "DROP_COLUMN",
      "ALTER_TABLE_RENAME",
      "DROP_COLUMN",
    ]);

    const safeSql = [
      "BEGIN;",
      "ALTER TABLE public.funds DROP CONSTRAINT IF EXISTS funds_code_check;",
      "ALTER TABLE public.funds ALTER COLUMN code DROP DEFAULT;",
      "ALTER TABLE public.funds ALTER COLUMN code DROP NOT NULL;",
      "ALTER TABLE public.funds DROP INDEX IF EXISTS idx_legacy;",
      "ALTER TABLE public.funds DROP TRIGGER IF EXISTS trg_legacy;",
      "ALTER TABLE public.funds DROP RULE IF EXISTS rule_legacy;",
      "ALTER TABLE public.funds DROP POLICY IF EXISTS pol_legacy;",
      "ALTER TABLE public.funds ADD COLUMN drop_reason text;",
      "COMMIT;",
    ].join("\n");

    expect(findDestructiveStatements(safeSql)).toEqual([]);
  });

  it("keys new-function revoke exemptions by normalized signature so adding an overload cannot exempt revoking an existing overload", () => {
    const sql = [
      "BEGIN;",
      "CREATE FUNCTION public.lookup_donor(p_id UUID, p_include_archived BOOLEAN DEFAULT false) RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;",
      "REVOKE ALL ON FUNCTION public.lookup_donor(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;",
      "GRANT EXECUTE ON FUNCTION public.lookup_donor(uuid, boolean) TO authenticated;",
      "REVOKE EXECUTE ON FUNCTION public.lookup_donor(uuid) FROM authenticated;",
      "COMMIT;",
    ].join("\n");

    const findings = findDestructiveStatements(sql, {
      existingFunctions: new Set(["public.lookup_donor(uuid)"]),
    });
    expect(findings).toEqual([
      expect.objectContaining({
        kind: "REVOKE_FUNCTION_EXECUTE",
        detail: expect.stringContaining("public.lookup_donor(uuid)"),
      }),
    ]);
  });

  it("finalizes pending revokes at COMMIT and END boundaries so a later transaction cannot cancel an already-committed revoke", () => {
    const acrossCommit = [
      "BEGIN;",
      "REVOKE EXECUTE ON FUNCTION public.existing_reader(uuid) FROM authenticated;",
      "COMMIT;",
      "BEGIN;",
      "GRANT EXECUTE ON FUNCTION public.existing_reader(uuid) TO authenticated;",
      "COMMIT;",
    ].join("\n");

    expect(findDestructiveStatements(acrossCommit)).toEqual([
      expect.objectContaining({
        kind: "REVOKE_FUNCTION_EXECUTE",
        line: 2,
      }),
    ]);

    const acrossEnd = [
      "BEGIN;",
      "REVOKE EXECUTE ON FUNCTION public.existing_reader(uuid) FROM service_role;",
      "END;",
      "BEGIN;",
      "GRANT EXECUTE ON FUNCTION public.existing_reader(uuid) TO service_role;",
      "END;",
    ].join("\n");

    expect(findDestructiveStatements(acrossEnd)).toEqual([
      expect.objectContaining({
        kind: "REVOKE_FUNCTION_EXECUTE",
        line: 2,
      }),
    ]);
  });

  it("reads the END of a SQL-standard function body as part of the function, not as the end of the transaction", () => {
    const sql = [
      "BEGIN;",
      "REVOKE EXECUTE ON FUNCTION public.existing_reader(uuid) FROM authenticated;",
      "CREATE FUNCTION public.helper(p integer) RETURNS integer LANGUAGE sql",
      "BEGIN ATOMIC",
      "  SELECT CASE WHEN p > 0 THEN 1 ELSE 0 END;",
      "  SELECT 2;",
      "END;",
      "GRANT EXECUTE ON FUNCTION public.existing_reader(uuid) TO authenticated;",
      "COMMIT;",
    ].join("\n");

    expect(findDestructiveStatements(sql)).toEqual([]);
    expect(extractDefinedFunctionNames(sql)).toEqual(
      new Set(["public.helper(integer)"]),
    );
  });
});

function makeGitFixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "migration-expand-push-"));
  tempDirs.push(dir);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "fixture");
  git("config", "commit.gpgsign", "false");
  mkdirSync(path.join(dir, "supabase", "migrations"), { recursive: true });
  writeFileSync(
    path.join(dir, "supabase/migrations/20270201010000_expand.sql"),
    "BEGIN;\nCREATE TABLE public.kept (id uuid primary key);\nCOMMIT;\n",
  );
  git("add", ".");
  git("commit", "-q", "-m", "before the push");
  const before = git("rev-parse", "HEAD");
  writeFileSync(
    path.join(dir, "supabase/migrations/20270201020000_contract.sql"),
    "BEGIN;\nALTER TABLE public.kept DROP COLUMN id;\nCOMMIT;\n",
  );
  git("add", ".");
  git("commit", "-q", "-m", "the push");
  return { dir, before };
}

describe("AL-2671 lane A3: migration gate hardening (expand-only)", () => {
  it("N3: fails closed on an ALTER TABLE header it cannot parse, and parses $ in an unquoted name and a doubled quote in a quoted one, so the first action's DROP, RENAME or TYPE is not missed", () => {
    expect(
      findDestructiveStatements(
        "ALTER TABLE public.price$list DROP COLUMN legacy;",
      ).map((f) => f.kind),
    ).toEqual(["DROP_COLUMN"]);
    expect(
      findDestructiveStatements(
        'ALTER TABLE public."odd""name" RENAME COLUMN a TO b;',
      ).map((f) => f.kind),
    ).toEqual(["ALTER_TABLE_RENAME"]);
    expect(
      findDestructiveStatements(
        'ALTER TABLE "odd""name" ALTER COLUMN a TYPE text;',
      ).map((f) => f.kind),
    ).toEqual(["ALTER_COLUMN_TYPE"]);
    expect(
      findDestructiveStatements(
        'ALTER TABLE U&"d\\0061ta" DROP COLUMN legacy;',
      ).map((f) => f.kind),
    ).toEqual(["ALTER_TABLE_UNPARSED"]);
  });

  it.each([
    ["public.f(t)", "p public.t", "public.t"],
    ["public.f(double precision)", "p float", "float"],
    ["public.f(real)", "p float(10)", "float(10)"],
    ["public.f(double precision)", "p float(40)", "float(40)"],
    ["public.f(integer[])", "p integer[][]", "integer[][]"],
    ["public.f(integer[])", "p int4 ARRAY[3][3]", "int4[3][3]"],
  ])(
    "N4 and item 11: CREATE OR REPLACE of the existing %s spelled (%s) is not a new function, so a revoke on it is flagged",
    (existing, parameters, revokeArgs) => {
      const sql = [
        "BEGIN;",
        `CREATE OR REPLACE FUNCTION public.f(${parameters}) RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;`,
        `REVOKE ALL ON FUNCTION public.f(${revokeArgs}) FROM authenticated;`,
        "COMMIT;",
      ].join("\n");
      expect(
        findDestructiveStatements(sql, {
          existingFunctions: new Set([existing]),
        }).map((f) => f.kind),
      ).toEqual(["REVOKE_FUNCTION_EXECUTE"]);
    },
  );

  it("item 13: refuses a savepoint in a transaction that changes a protected EXECUTE grant, since ROLLBACK TO can undo the re-grant and leave the revoke committed", () => {
    const sql = [
      "BEGIN;",
      "SAVEPOINT before_revoke;",
      "REVOKE EXECUTE ON FUNCTION public.existing_reader(uuid) FROM authenticated;",
      "SAVEPOINT after_revoke;",
      "GRANT EXECUTE ON FUNCTION public.existing_reader(uuid) TO authenticated;",
      "ROLLBACK TO SAVEPOINT after_revoke;",
      "COMMIT;",
    ].join("\n");
    expect(findDestructiveStatements(sql).map((f) => [f.kind, f.line])).toEqual(
      [["SAVEPOINT_WITH_PROTECTED_GRANT", 2]],
    );

    const separateTransactions = [
      "BEGIN;",
      "SAVEPOINT only_data;",
      "RELEASE SAVEPOINT only_data;",
      "COMMIT;",
      "BEGIN;",
      "REVOKE EXECUTE ON FUNCTION public.existing_reader(uuid) FROM authenticated;",
      "GRANT EXECUTE ON FUNCTION public.existing_reader(uuid) TO authenticated;",
      "COMMIT;",
    ].join("\n");
    expect(findDestructiveStatements(separateTransactions)).toEqual([]);
  });

  it("accepts a PostgreSQL non-ASCII table identifier and still refuses an unreadable header", () => {
    expect(
      findDestructiveStatements("ALTER TABLE ministère ADD COLUMN note text;"),
    ).toEqual([]);
    expect(
      findDestructiveStatements("ALTER TABLE @ ADD COLUMN note text;").map(
        (f) => f.kind,
      ),
    ).toEqual(["ALTER_TABLE_UNPARSED"]);
    expect(
      findDestructiveStatements(
        "ALTER TABLE ministère ALTER COLUMN été TYPE text;",
      ).map((f) => f.kind),
    ).toEqual(["ALTER_COLUMN_TYPE"]);
  });

  it("distinguishes public domains from catalog argument types", () => {
    const sql = [
      "CREATE FUNCTION public.f(p public.uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;",
      "REVOKE EXECUTE ON FUNCTION public.f(pg_catalog.uuid) FROM authenticated;",
    ].join("\n");
    expect(findDestructiveStatements(sql).map((f) => f.kind)).toEqual([
      "REVOKE_FUNCTION_EXECUTE",
    ]);
  });

  it("permits revoking a new public-domain overload when an explicit catalog overload already exists", () => {
    const existingFunctions = extractDefinedFunctionNames(
      "CREATE FUNCTION public.f(pg_catalog.uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;",
    );
    const sql = [
      "CREATE OR REPLACE FUNCTION public.f(public.uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;",
      "REVOKE EXECUTE ON FUNCTION public.f(public.uuid) FROM authenticated;",
    ].join("\n");
    expect(findDestructiveStatements(sql, { existingFunctions })).toEqual([]);
  });

  it("keeps savepoint and grant observations across repeated transaction starts", () => {
    const sql = [
      "BEGIN;",
      "SAVEPOINT s;",
      "START TRANSACTION;",
      "GRANT EXECUTE ON FUNCTION public.f(uuid) TO authenticated;",
      "COMMIT;",
    ].join("\n");
    expect(findDestructiveStatements(sql).map((f) => f.kind)).toEqual([
      "SAVEPOINT_WITH_PROTECTED_GRANT",
    ]);
  });

  it("item 14: the CLI refuses --files with no path", () => {
    const cli = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, "scripts/verify/migration-expand-only.mjs"),
        "--files",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(cli.status).not.toBe(0);
    expect(cli.stderr).toContain("--files requires at least one path");
  });

  it("item 7: on a push it checks the migrations added since the revision before the push, not the tip against itself", () => {
    const { dir, before } = makeGitFixture();
    const errors: string[] = [];
    const result = verifyMigrationExpandOnly({
      repoRoot: dir,
      requireBase: true,
      env: { MIGRATION_EXPAND_ONLY_PUSHED_FROM: before },
      log: () => {},
      error: (line: string) => errors.push(line),
    });
    expect(result.ok).toBe(false);
    expect(result.checkedFiles).toBe(1);
    expect(result.violations).toEqual([
      expect.objectContaining({
        file: "supabase/migrations/20270201020000_contract.sql",
        kind: "DROP_COLUMN",
      }),
    ]);
  });

  it("item 7: a new branch's all-zero revision, or a revision missing from the checkout, fails closed and says why", () => {
    const { dir } = makeGitFixture();
    for (const [pushedFrom, reason] of [
      ["0".repeat(40), "this push has no revision before it"],
      ["f".repeat(40), "is not in this checkout"],
      ["not-a-revision", "is not a revision"],
      ["missing-before", "develop push is missing its before revision"],
    ]) {
      const errors: string[] = [];
      const result = verifyMigrationExpandOnly({
        repoRoot: dir,
        env: { MIGRATION_EXPAND_ONLY_PUSHED_FROM: pushedFrom },
        log: () => {},
        error: (line: string) => errors.push(line),
      });
      expect(result.ok, pushedFrom).toBe(false);
      expect(errors.join("\n"), pushedFrom).toContain(reason);
    }
  });

  it("item 7: CI passes the push's revision before it to the expand-only step on a push to develop only, since a push to production would check the whole release, which a pull request into production does not", () => {
    const steps = Object.values(loadWorkflowJobs(".github/workflows/ci.yml"))
      .flatMap((job) => job.steps ?? [])
      .filter(
        (step: WorkflowStep) =>
          step.name === "Check new migrations are expand-only",
      );
    expect(steps).toHaveLength(1);
    expect(steps[0]!.env?.MIGRATION_EXPAND_ONLY_PUSHED_FROM).toBe(
      "${{ github.event_name == 'push' && github.ref == 'refs/heads/develop' && (github.event.before || 'missing-before') || '' }}",
    );
    expect(steps[0]!.run).toBe(
      "bun run verify:migration-expand-only -- --require-base",
    );
  });
});
