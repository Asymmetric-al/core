import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  findDestructiveStatements,
  hasExpandOnlyAnnotation,
  verifyMigrationExpandOnly,
} from "../../../scripts/verify/migration-expand-only.mjs";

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
});
