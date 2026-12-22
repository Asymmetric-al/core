import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  extractDefinedFunctionNames,
  findDestructiveStatements as scanDestructiveStatements,
  hasExpandOnlyAnnotation,
  verifyMigrationExpandOnly,
} from "../../../scripts/verify/migration-expand-only.mjs";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";
import type { WorkflowStep } from "../helpers/workflow-yaml";

const destructiveFindings = z.array(
  z.looseObject({
    kind: z.string(),
    line: z.number().int(),
  }),
);

function findDestructiveStatements(
  ...args: Parameters<typeof scanDestructiveStatements>
) {
  return destructiveFindings.parse(scanDestructiveStatements(...args));
}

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
  writeFileSync(filePath, content, "utf-8");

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
      }),
    ]);
    expect(findings[0]?.detail).toEqual(
      expect.stringContaining("service_role"),
    );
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
      log: (line: string) => {
        logs.push(line);
      },
    });

    expect(result.ok).toBe(true);
    expect(result.skippedBase).toBe(true);
    expect(logs.join("\n")).toContain("definitely-does-not-exist-b1-guard");

    const errors: string[] = [];

    const strictResult = verifyMigrationExpandOnly({
      base: "refs/heads/definitely-does-not-exist-b1-guard",
      requireBase: true,
      error: (line: string) => {
        errors.push(line);
      },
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
      { cwd: repoRoot, encoding: "utf-8" },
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
      }),
    ]);
    expect(findings[0]?.detail).toEqual(
      expect.stringContaining("public.lookup_donor(uuid)"),
    );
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

describe("objects and privileges used by the running release", () => {
  const drops = [
    [
      "DROP_TRIGGER",
      "stamp",
      "DROP TRIGGER IF EXISTS stamp ON public.gifts",
      "CREATE TRIGGER stamp BEFORE INSERT ON public.gifts FOR EACH ROW EXECUTE FUNCTION public.stamp()",
    ],
    [
      "DROP_INDEX",
      "gift_key",
      "DROP INDEX IF EXISTS public.gift_key",
      "CREATE UNIQUE INDEX gift_key ON public.gifts (id)",
    ],
    [
      "DROP_POLICY",
      "read own",
      'DROP POLICY IF EXISTS "read own" ON public.gifts',
      'CREATE POLICY "read own" ON public.gifts USING (true)',
    ],
    [
      "DROP_VIEW",
      "gift_view",
      "DROP VIEW IF EXISTS public.gift_view",
      "CREATE VIEW public.gift_view AS SELECT 1 AS id",
    ],
    [
      "DROP_MATERIALIZED_VIEW",
      "totals",
      "DROP MATERIALIZED VIEW IF EXISTS public.totals",
      "CREATE MATERIALIZED VIEW public.totals AS SELECT 1 AS id",
    ],
    [
      "DROP_TYPE",
      "status",
      "DROP TYPE IF EXISTS public.status",
      "CREATE TYPE public.status AS (id int)",
    ],
    [
      "DROP_SEQUENCE",
      "serial_no",
      "DROP SEQUENCE IF EXISTS public.serial_no",
      "CREATE SEQUENCE public.serial_no",
    ],
    [
      "DROP_SCHEMA",
      "archive",
      "DROP SCHEMA IF EXISTS archive",
      "CREATE SCHEMA archive",
    ],
  ];

  const revokes = [
    [
      "REVOKE_TABLE",
      "gifts",
      "REVOKE SELECT ON TABLE public.gifts FROM authenticated",
      "GRANT SELECT ON public.gifts TO authenticated",
    ],
    [
      "REVOKE_SEQUENCE",
      "serial_no",
      "REVOKE USAGE ON SEQUENCE public.serial_no FROM cms_runtime",
      "GRANT USAGE ON SEQUENCE public.serial_no TO cms_runtime",
    ],
    [
      "REVOKE_SCHEMA",
      "private",
      "REVOKE USAGE ON SCHEMA private FROM tenant_guard",
      "GRANT USAGE ON SCHEMA private TO tenant_guard",
    ],
  ];

  function checkFile(sql: string, earlier?: string) {
    const root = mkdtempSync(path.join(os.tmpdir(), "expand-objects-"));
    tempDirs.push(root);
    const dir = path.join(root, "supabase", "migrations");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "20270301010000_new.sql");

    if (earlier) {
      writeFileSync(path.join(dir, "20270201010000_old.sql"), earlier);
    }

    writeFileSync(file, sql);
    const errors: string[] = [];

    const result = verifyMigrationExpandOnly({
      repoRoot: root,
      files: [file],
      log: () => {},
      error: (message: string) => {
        errors.push(message);
      },
    });

    return { ...result, errors: errors.join("\n") };
  }

  it.each([...drops, ...revokes])(
    "reports %s with its object and line, and accepts either expand header independently",
    (kind, name, action) => {
      const sql = `-- a migration\n\n${action};`;
      const failed = checkFile(sql);
      expect(failed.ok).toBe(false);
      expect(failed.violations).toMatchObject([{ kind, line: 3 }]);
      expect(failed.violations[0]?.detail).toEqual(
        expect.stringContaining(name),
      );
      expect(failed.errors).toContain(`.sql:3 [${kind}]`);
      expect(failed.errors).toContain("CONTRACT-MIGRATION:");
      expect(failed.errors).toContain("EXPAND-EXCEPTION:");
      expect(
        checkFile(
          `-- EXPAND-EXCEPTION: unused since release 10 issue=AL-2671\n${sql}`,
        ).ok,
      ).toBe(true);
      expect(
        checkFile(
          `-- CONTRACT-MIGRATION: after-release=11 issue=AL-2671\n${sql}`,
        ).ok,
      ).toBe(true);
      expect(
        checkFile(`-- LOCK-REVIEWED: issue=AL-2671 empty table\n${sql}`).ok,
      ).toBe(false);
    },
  );

  it.each([...drops, ...revokes])(
    "allows a later matching restoration of %s in the transaction",
    (_kind, _name, action, restore) => {
      expect(
        findDestructiveStatements(`BEGIN; ${action}; ${restore}; COMMIT;`),
      ).toEqual([]);
    },
  );

  it.each(drops)(
    "allows removing a fresh object for %s",
    (_kind, _name, action, create) => {
      expect(findDestructiveStatements(`${create}; ${action};`)).toEqual([]);
    },
  );

  it.each([...drops, ...revokes])(
    "ignores inert %s and never credits a restoration in a definition, string, comment or skipped branch",
    (kind, _name, action, restore) => {
      const inert = (statement: string) =>
        [
          `-- ${statement};`,
          `/* ${statement}; */`,
          `SELECT '${statement};', $text$${statement};$text$;`,
          `CREATE FUNCTION public.later() RETURNS void LANGUAGE plpgsql AS $fn$ BEGIN ${statement}; END $fn$;`,
          `CREATE PROCEDURE public.later_too() LANGUAGE sql BEGIN ATOMIC SELECT 1; ${statement}; END;`,
        ].join("\n");

      expect(findDestructiveStatements(inert(action))).toEqual([]);
      const guarded = `DO $$ BEGIN IF false THEN ${restore}; END IF; END $$;`;
      expect(
        findDestructiveStatements(`${action};\n${inert(restore)}\n${guarded}`),
      ).toMatchObject([{ kind, line: 1 }]);
    },
  );

  it.each([...drops, ...revokes])(
    "does not undo %s across commits or through a rollback to a savepoint",
    (kind, _name, action, restore) => {
      for (const tail of [
        `END; BEGIN; ${restore};`,
        `SAVEPOINT s; ${restore}; ROLLBACK TO s;`,
      ]) {
        expect(
          findDestructiveStatements(`BEGIN; ${action}; ${tail} COMMIT;`),
        ).toMatchObject([{ kind, line: 1 }]);
      }
    },
  );

  it.each([
    "anon",
    "authenticated",
    "service_role",
    "tenant_guard",
    "cms_runtime",
    "postgres",
  ])("protects table access exercised by %s", (role) => {
    const findings = findDestructiveStatements(
      `REVOKE UPDATE ON public.gifts FROM PUBLIC, "${role}" CASCADE;`,
    );

    expect(findings).toMatchObject([{ kind: "REVOKE_TABLE" }]);
    expect(findings[0]?.detail).toEqual(expect.stringContaining(role));
  });

  it("ignores PUBLIC alone, migration-only roles and other kinds of grant", () => {
    expect(
      findDestructiveStatements(`
      REVOKE ALL PRIVILEGES ON SCHEMA cms FROM PUBLIC, cms_owner;
      REVOKE SELECT ON public.gifts FROM PUBLIC, "Authenticated";
      REVOKE USAGE ON TYPE public.status FROM authenticated;
      REVOKE USAGE ON SEQUENCE public.serial_no FROM PUBLIC;
      REVOKE EXECUTE ON FUNCTION public.review() FROM PUBLIC;
    `),
    ).toEqual([]);
  });

  it("distinguishes initial permissions on fresh objects from permissions on existing or replaced ones", () => {
    const sql = [
      "CREATE TABLE public.drafts (id int);",
      "REVOKE ALL ON public.drafts FROM anon, authenticated;",
      "CREATE SEQUENCE public.n;",
      "REVOKE USAGE ON SEQUENCE public.n FROM service_role;",
      "CREATE SCHEMA archive;",
      "REVOKE USAGE ON SCHEMA archive FROM anon;",
      "CREATE TABLE IF NOT EXISTS public.gifts (id int);",
      "REVOKE ALL ON public.gifts FROM authenticated;",
      "DROP SEQUENCE public.counter; CREATE SEQUENCE public.counter;",
      "REVOKE SELECT ON SEQUENCE public.counter FROM tenant_guard;",
      "CREATE SCHEMA IF NOT EXISTS private;",
      "REVOKE CREATE ON SCHEMA private FROM tenant_guard;",
    ].join("\n");

    expect(findDestructiveStatements(sql)).toMatchObject([
      { kind: "REVOKE_TABLE", line: 8 },
      { kind: "REVOKE_SEQUENCE", line: 10 },
      { kind: "REVOKE_SCHEMA", line: 12 },
    ]);
  });

  it("does not reuse proof after moving a new object or after rolling back its creation", () => {
    const sql = [
      "CREATE TABLE public.t (id int); ALTER TABLE public.t SET SCHEMA other;",
      "ALTER TABLE old.t SET SCHEMA public;",
      "REVOKE SELECT ON public.t FROM authenticated;",
      "BEGIN; SAVEPOINT s; CREATE SEQUENCE public.n; ROLLBACK TO s;",
      "REVOKE SELECT ON SEQUENCE public.n FROM service_role; COMMIT;",
      "CREATE VIEW public.v AS SELECT 1; ALTER VIEW public.v RENAME TO v2;",
      "ALTER VIEW public.old RENAME TO v; DROP VIEW public.v;",
    ].join("\n");

    expect(findDestructiveStatements(sql)).toMatchObject([
      { kind: "REVOKE_TABLE", line: 3 },
      { kind: "REVOKE_SEQUENCE", line: 5 },
      { kind: "DROP_VIEW", line: 7 },
    ]);
  });

  it("discards rolled-back changes and keeps committed findings across chained transactions", () => {
    const sql = [
      "BEGIN; DROP VIEW public.v; REVOKE INSERT ON public.t FROM anon; ROLLBACK;",
      "BEGIN; DROP VIEW public.v; COMMIT AND CHAIN;",
      "CREATE VIEW public.v AS SELECT 1; ROLLBACK;",
      "REVOKE SELECT ON public.t FROM authenticated;",
      "CREATE INDEX CONCURRENTLY t_key ON public.t (id);",
      "GRANT SELECT ON public.t TO authenticated;",
    ].join("\n");

    expect(findDestructiveStatements(sql)).toMatchObject([
      { kind: "DROP_VIEW", line: 2 },
      { kind: "REVOKE_TABLE", line: 4 },
    ]);
  });

  it("requires the grant option when that was the privilege removed", () => {
    const revoke =
      "REVOKE GRANT OPTION FOR SELECT ON public.t FROM authenticated;";

    const grant = "GRANT SELECT ON public.t TO authenticated";
    expect(findDestructiveStatements(`${revoke + grant};`)).toMatchObject([
      { kind: "REVOKE_TABLE" },
    ]);
    expect(
      findDestructiveStatements(`${revoke + grant} WITH GRANT OPTION;`),
    ).toEqual([]);
  });

  it("matches a grant by exact role, target, column and privilege and only after the revoke", () => {
    const sql = [
      "GRANT UPDATE ON public.a TO authenticated;",
      "REVOKE SELECT, UPDATE ON public.a, public.b FROM authenticated, service_role;",
      "GRANT ALL ON TABLE public.b TO authenticated, service_role;",
      "GRANT SELECT ON public.a TO authenticated WITH GRANT OPTION;",
      "GRANT ALL PRIVILEGES ON public.a TO service_role;",
      "GRANT UPDATE ON internal.a TO authenticated;",
      "GRANT UPDATE (id) ON public.a TO authenticated;",
      "REVOKE SELECT (amount, id) ON public.gifts FROM tenant_guard;",
      "GRANT SELECT (id) ON public.gifts TO tenant_guard;",
    ].join("\n");

    const findings = findDestructiveStatements(sql);

    expect(findings).toMatchObject([
      {
        kind: "REVOKE_TABLE",
        line: 2,
      },
      {
        kind: "REVOKE_TABLE",
        line: 8,
      },
    ]);
    expect(findings[0]?.detail).toMatch(/UPDATE.*public\.a.*authenticated/);
    expect(findings[1]?.detail).toMatch(/amount.*public\.gifts.*tenant_guard/);
  });

  it("distinguishes schema-wide grants, ALL privileges and names containing delimiters", () => {
    const sql = [
      "REVOKE ALL ON ALL TABLES IN SCHEMA cms FROM cms_runtime;",
      "GRANT SELECT ON ALL TABLES IN SCHEMA cms TO cms_runtime;",
      "REVOKE USAGE ON ALL SEQUENCES IN SCHEMA cms FROM cms_runtime;",
      "GRANT USAGE ON SEQUENCE cms.id TO cms_runtime;",
      'REVOKE UPDATE ON TABLE public."gift FROM a,b" FROM anon;',
      'GRANT UPDATE ON public."gift FROM a,b" TO anon;',
    ].join("\n");

    expect(findDestructiveStatements(sql)).toMatchObject([
      { kind: "REVOKE_TABLE", line: 1 },
      { kind: "REVOKE_SEQUENCE", line: 3 },
    ]);
  });

  it("matches triggers and policies by relation as well as name, preserving quoted identity", () => {
    const sql = [
      'DROP TRIGGER "Stamp" ON public.gifts;',
      'CREATE TRIGGER "Stamp" BEFORE INSERT ON other.gifts EXECUTE FUNCTION public.f();',
      "CREATE TRIGGER stamp BEFORE INSERT ON public.gifts EXECUTE FUNCTION public.f();",
      'DROP POLICY "own" ON public.gifts;',
      "CREATE POLICY own ON public.pledges USING (true);",
      'DROP TRIGGER "a""b" ON "public".gifts;',
      'CREATE CONSTRAINT TRIGGER "a""b" AFTER INSERT ON PUBLIC.gifts FOR EACH ROW EXECUTE FUNCTION public.f();',
    ].join("\n");

    expect(findDestructiveStatements(sql)).toMatchObject([
      { kind: "DROP_TRIGGER", line: 1 },
      { kind: "DROP_POLICY", line: 4 },
    ]);
  });

  it("judges every name, deriving an index schema from its table and keeping view kinds distinct", () => {
    const sql = [
      'DROP TYPE public.a, public."a,b" RESTRICT;',
      "CREATE TYPE public.a AS (id int);",
      "DROP INDEX IF EXISTS app.city, app.code;",
      "CREATE INDEX city ON public.gifts (city);",
      "CREATE INDEX code ON app.gifts (code);",
      "DROP MATERIALIZED VIEW public.gifts;",
      "CREATE VIEW public.gifts AS SELECT 1;",
    ].join("\n");

    const findings = findDestructiveStatements(sql);

    expect(findings).toMatchObject([
      { kind: "DROP_TYPE", line: 1 },
      {
        kind: "DROP_INDEX",
        line: 3,
      },
      { kind: "DROP_MATERIALIZED_VIEW", line: 6 },
    ]);
    expect(findings[0]?.detail).toEqual(expect.stringContaining('"a,b"'));
    expect(findings[1]?.detail).toEqual(expect.stringContaining("app.city"));
  });

  it("rejects uncertain creation, lost proof and a second drop of a restored object", () => {
    const sql = [
      "CREATE OR REPLACE VIEW public.v AS SELECT 1;",
      "DROP VIEW public.v;",
      "CREATE VIEW public.v AS SELECT 1;",
      "DROP VIEW public.v;",
      "CREATE SCHEMA IF NOT EXISTS app;",
      "DROP SCHEMA app;",
      "BEGIN; CREATE SEQUENCE public.n; ROLLBACK;",
      "DROP SEQUENCE public.n;",
      "CREATE INDEX IF NOT EXISTS city ON public.gifts (city);",
      "DROP INDEX public.city;",
      "CREATE INDEX IF NOT EXISTS city ON public.gifts (city);",
      "DROP VIEW public.previous; SET search_path = other; CREATE VIEW previous AS SELECT 1;",
    ].join("\n");

    expect(
      findDestructiveStatements(sql).map(({ kind, line }) => [kind, line]),
    ).toEqual([
      ["DROP_VIEW", 4],
      ["DROP_SCHEMA", 6],
      ["DROP_SEQUENCE", 8],
      ["DROP_INDEX", 10],
      ["DROP_VIEW", 12],
    ]);
  });

  it("reads direct destructive commands in an executing DO block", () => {
    expect(
      findDestructiveStatements(
        "DO $go$ BEGIN\n DROP TRIGGER stamp ON public.gifts;\n REVOKE SELECT ON public.gifts FROM anon;\n END $go$;",
      ),
    ).toMatchObject([
      { kind: "DROP_TRIGGER", line: 2 },
      { kind: "REVOKE_TABLE", line: 3 },
    ]);
  });

  it("accepts straight-line replacements in a DO block and ignores recovery actions behind guards", () => {
    expect(
      findDestructiveStatements(`DO $$ BEGIN
      DROP VIEW public.v; CREATE VIEW public.v AS SELECT 1;
      REVOKE SELECT ON public.t FROM anon; GRANT SELECT ON public.t TO anon;
    END $$;`),
    ).toEqual([]);
    expect(
      findDestructiveStatements(`DROP VIEW public.v; DO $$ BEGIN
      IF true THEN RETURN; END IF;
      CREATE VIEW public.v AS SELECT 1;
    END $$;`),
    ).toMatchObject([{ kind: "DROP_VIEW" }]);
  });

  it("distinguishes SQL from quoted text and a trigger's EXECUTE clause from control flow", () => {
    expect(
      findDestructiveStatements(`
      DROP VIEW public.v;
      DO $$ BEGIN PERFORM "BEGIN CREATE VIEW public.v AS"; END $$;
      DROP TRIGGER stamp ON public.gifts;
      DO $$ BEGIN
        CREATE TRIGGER stamp BEFORE INSERT ON public.gifts EXECUTE FUNCTION public.f();
      END $$;
      DROP SCHEMA "authorization"; CREATE SCHEMA AUTHORIZATION anon;
    `),
    ).toMatchObject([
      { kind: "DROP_VIEW", line: 2 },
      { kind: "DROP_SCHEMA", line: 8 },
    ]);
  });

  it("does not let an explicit transaction repair an earlier unwrapped statement", () => {
    expect(
      findDestructiveStatements(
        "REVOKE SELECT ON public.t FROM anon; BEGIN; GRANT SELECT ON public.t TO anon; COMMIT;",
      ),
    ).toMatchObject([{ kind: "REVOKE_TABLE" }]);
  });

  it("does not trade an existing unique index for another table or a non-unique index", () => {
    const prior = "CREATE UNIQUE INDEX gift_key ON public.gifts (id);";
    const drop = "DROP INDEX public.gift_key;";

    for (const create of [
      "CREATE UNIQUE INDEX gift_key ON public.pledges (id);",
      "CREATE INDEX gift_key ON public.gifts (id);",
    ]) {
      expect(checkFile(drop + create, prior).violations).toMatchObject([
        { kind: "DROP_INDEX" },
      ]);
    }

    expect(checkFile(drop + prior, prior).ok).toBe(true);
  });

  it("requires review of CASCADE even if the named objects or privileges return", () => {
    const sql = [
      "DROP SCHEMA IF EXISTS archive CASCADE; CREATE SCHEMA archive;",
      "DROP VIEW public.a, public.b CASCADE;",
      "CREATE VIEW public.a AS SELECT 1; CREATE VIEW public.b AS SELECT 1;",
      "REVOKE SELECT ON public.t FROM authenticated CASCADE;",
      "GRANT SELECT ON public.t TO authenticated;",
    ].join("\n");

    const findings = checkFile(sql).violations;

    expect(findings).toMatchObject([
      {
        kind: "DROP_SCHEMA",
        line: 1,
      },
      {
        kind: "DROP_VIEW",
        line: 2,
      },
      {
        kind: "DROP_VIEW",
        line: 2,
      },
      { kind: "REVOKE_TABLE", line: 4 },
    ]);
    expect(findings[0]?.detail).toEqual(expect.stringContaining("CASCADE"));
    expect(findings[1]?.detail).toEqual(expect.stringContaining("public.a"));
    expect(findings[2]?.detail).toEqual(expect.stringContaining("public.b"));
    expect(
      checkFile(
        `-- EXPAND-EXCEPTION: retire dependencies issue=AL-2671\n${sql}`,
      ).ok,
    ).toBe(true);
    expect(
      findDestructiveStatements(
        'DROP SCHEMA "cascade" RESTRICT; CREATE SCHEMA "cascade";',
      ),
    ).toEqual([]);
  });

  it.each(["VIEW", "MATERIALIZED VIEW"])(
    "preserves earlier access when rebuilding a %s and only credits grants on the rebuilt relation",
    (kind) => {
      const create = `CREATE ${kind} tenant_guard.anchors AS SELECT 1 AS id;`;

      const grant =
        "GRANT SELECT ON TABLE tenant_guard.anchors TO service_role;";

      const earlier = create + grant;
      const rebuild = `DROP ${kind} tenant_guard.anchors;\n${create}`;

      for (const sql of [
        rebuild,
        grant + rebuild,
        rebuild + grant.replace("tenant_guard.", "public."),
        rebuild + grant.replace("service_role", "authenticated"),
        rebuild + grant.replace("SELECT", "SELECT (id)"),
        `${rebuild}DO $$ BEGIN IF false THEN ${grant} END IF; END $$;`,
        `BEGIN; ${rebuild} SAVEPOINT s; ${grant} ROLLBACK TO s; COMMIT;`,
        `BEGIN; ${rebuild} COMMIT; ${grant}`,
        rebuild + grant + rebuild,
      ]) {
        const { violations } = checkFile(sql, earlier);

        expect(violations, sql).toMatchObject([
          {
            kind: `DROP_${kind.replace(" ", "_")}`,
          },
        ]);
        expect(violations[0]?.detail, sql).toEqual(
          expect.stringContaining("tenant_guard.anchors"),
        );
      }

      expect(checkFile(rebuild + grant, earlier).ok).toBe(true);
      expect(
        checkFile(rebuild, earlier.replaceAll("tenant_guard.", "public.")).ok,
      ).toBe(true);
    },
  );

  it("accounts for schema-wide access, owner scope and conditional grants on prior views", () => {
    const view = "CREATE VIEW app.v AS SELECT 1 AS id;";
    const rebuild = `DROP VIEW app.v;${view}`;
    const grant = "GRANT SELECT ON app.v TO authenticated;";
    const bulk = "GRANT SELECT ON ALL TABLES IN SCHEMA app TO authenticated;";

    for (const earlier of [
      view,
      view + bulk,
      `${view}ALTER VIEW app.v OWNER TO tenant_guard;`,
      `SET ROLE tenant_guard;${view}RESET ROLE;`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA app GRANT SELECT ON TABLES TO authenticated;${
        view
      }`,
      `${view}DO $$ BEGIN IF ready THEN ${grant} END IF; END $$;`,
    ]) {
      expect(checkFile(rebuild, earlier).violations, earlier).toMatchObject([
        { kind: "DROP_VIEW", line: 1 },
      ]);
    }

    expect(checkFile(rebuild + grant, view + bulk).ok).toBe(true);
    expect(
      checkFile(
        rebuild + grant,
        view +
          grant +
          bulk.replace("app", "other").replace("authenticated", "anon"),
      ).ok,
    ).toBe(true);
    expect(
      checkFile(
        rebuild + grant,
        `${view + grant}ALTER VIEW app.v OWNER TO tenant_guard;`,
      ).ok,
    ).toBe(false);
  });

  it("honors each earlier column and grant option independently on a replacement", () => {
    const create = "CREATE VIEW app.v AS SELECT 1 AS id, 2 AS n;";

    const prior = `${create}GRANT SELECT (id, n) ON app.v TO authenticated WITH GRANT OPTION;`;

    const sql = `DROP VIEW app.v;${
      create
    }GRANT SELECT (id) ON app.v TO authenticated WITH GRANT OPTION;`;

    expect(
      checkFile(`${sql}GRANT SELECT (n) ON app.v TO authenticated;`, prior).ok,
    ).toBe(false);
    expect(
      checkFile(
        `${sql}GRANT SELECT (n) ON app.v TO authenticated WITH GRANT OPTION;`,
        prior,
      ).ok,
    ).toBe(true);
  });

  it("keeps possible earlier DO index builds scoped by relation and uniqueness", () => {
    const create = "CREATE UNIQUE INDEX gift_key ON app.gifts (id);";
    const earlier = `DO $guard$ DECLARE ready boolean; BEGIN IF ready THEN ${create} END IF; END $guard$;`;
    const drop = "DROP INDEX app.gift_key;";

    for (const replacement of [
      create.replace("gifts", "pledges"),
      create.replace("UNIQUE ", ""),
      create.replace("(id)", "(other_id)"),
      create.replace("(id)", "(id) WHERE active"),
    ]) {
      expect(checkFile(drop + replacement, earlier).violations).toMatchObject([
        { kind: "DROP_INDEX", line: 1 },
      ]);
    }

    expect(checkFile(drop + create, earlier).ok).toBe(true);
    expect(
      checkFile(drop + create, earlier.replace("app.gifts", "other.pledges"))
        .ok,
    ).toBe(true);
    expect(
      checkFile(drop + create, earlier + earlier.replace("gifts", "pledges"))
        .ok,
    ).toBe(false);
    expect(
      checkFile(
        drop + create,
        `CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ${create.replace("gifts", "pledges")} END $$;`,
      ).ok,
    ).toBe(true);
  });

  it.each(["COMMIT", "COMMIT AND CHAIN"])(
    "reports the interval of lost access across %s inside DO",
    (boundary) => {
      const sql = [
        "DO $$ BEGIN",
        "  REVOKE SELECT ON public.t FROM anon;",
        "  DROP VIEW public.v;",
        `  ${boundary};`,
        "  CREATE VIEW public.v AS SELECT 1;",
        "  GRANT SELECT ON public.t TO anon;",
        "END $$;",
      ].join("\n");

      expect(findDestructiveStatements(sql)).toMatchObject([
        { kind: "REVOKE_TABLE", line: 2 },
        { kind: "DROP_VIEW", line: 3 },
      ]);
      expect(
        findDestructiveStatements(sql.replace(boundary, "ROLLBACK")),
      ).toEqual([]);
      expect(
        findDestructiveStatements(sql.replace(boundary, "PERFORM 'COMMIT'")),
      ).toEqual([]);
    },
  );

  it("rolls uncertain drops and cascades back with their transaction or savepoint", () => {
    const changes =
      "SET LOCAL search_path = app; DROP INDEX gift_key; DROP SCHEMA archive CASCADE;";

    expect(findDestructiveStatements(`BEGIN; ${changes} ROLLBACK;`)).toEqual(
      [],
    );
    expect(
      findDestructiveStatements(
        `BEGIN; SAVEPOINT s; ${changes} ROLLBACK TO s; COMMIT;`,
      ),
    ).toEqual([]);
    expect(
      findDestructiveStatements(`BEGIN; ${changes} COMMIT;`),
    ).toMatchObject([{ kind: "DROP_INDEX" }, { kind: "DROP_SCHEMA" }]);
  });

  it("does not discard a revoke on a conditional rollback or undo a prior DO commit", () => {
    const revoke = "REVOKE SELECT ON app.t FROM anon;";
    expect(
      findDestructiveStatements(
        `DO $$ BEGIN ${revoke} IF ready THEN ROLLBACK; END IF; END $$;`,
      ),
    ).toMatchObject([{ kind: "REVOKE_TABLE" }]);
    expect(
      findDestructiveStatements(
        `DO $$ BEGIN ${revoke} COMMIT; DROP VIEW app.v; ROLLBACK; END $$;`,
      ),
    ).toMatchObject([{ kind: "REVOKE_TABLE" }]);
  });

  it.each(["VIEW", "MATERIALIZED VIEW"])(
    "recognizes initial %s permissions without excusing revokes on replacements",
    (kind) => {
      const create = `CREATE ${kind} app.v AS SELECT 1;`;
      const revoke = "REVOKE ALL ON TABLE app.v FROM service_role;";
      expect(findDestructiveStatements(create + revoke)).toEqual([]);
      expect(
        findDestructiveStatements(`DROP ${kind} app.v; ${create} ${revoke}`),
      ).toMatchObject([{ kind: "REVOKE_TABLE" }]);
      expect(
        findDestructiveStatements(create + revoke.replace("app.v", "other.v")),
      ).toMatchObject([{ kind: "REVOKE_TABLE" }]);
    },
  );

  it("does not assume CREATE OR REPLACE or IF NOT EXISTS introduced a fresh view", () => {
    expect(
      findDestructiveStatements(
        [
          "CREATE OR REPLACE VIEW app.v AS SELECT 1;",
          "CREATE MATERIALIZED VIEW IF NOT EXISTS app.m AS SELECT 1;",
          "REVOKE SELECT ON app.v, app.m FROM authenticated;",
        ].join("\n"),
      ),
    ).toMatchObject([{ kind: "REVOKE_TABLE" }, { kind: "REVOKE_TABLE" }]);
  });

  it("allows only an isolated concurrent retry for an index absent from earlier migrations", () => {
    const drop = "DROP INDEX CONCURRENTLY IF EXISTS public.gift_key;";

    const build =
      "CREATE UNIQUE INDEX CONCURRENTLY gift_key ON public.gifts (id);";

    const pair = drop + build;
    expect(checkFile(pair).ok).toBe(true);
    expect(checkFile(build + drop).violations).toEqual([]);
    const guarded = build.replace("CONCURRENTLY", "CONCURRENTLY IF NOT EXISTS");
    expect(checkFile(guarded + drop).violations).toMatchObject([
      { kind: "DROP_INDEX" },
    ]);
    expect(checkFile(drop + guarded).violations).toMatchObject([
      { kind: "DROP_INDEX" },
    ]);
    const prior = "CREATE UNIQUE INDEX gift_key ON public.gifts (id);";
    expect(checkFile(pair, prior).violations).toMatchObject([
      { kind: "DROP_INDEX", line: 1 },
    ]);

    for (const sql of [
      `${drop}SELECT 1;${build}`,
      drop + build.replace("public.", "app."),
      drop + build.replace("CONCURRENTLY", ""),
      drop.replace("IF EXISTS", "") + build,
    ]) {
      expect(checkFile(sql).violations).toMatchObject([{ kind: "DROP_INDEX" }]);
    }
  });
});

function makeGitFixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "migration-expand-push-"));
  tempDirs.push(dir);

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();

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
      { cwd: repoRoot, encoding: "utf-8" },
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
      error: (line: string) => {
        errors.push(line);
      },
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
        error: (line: string) => {
          errors.push(line);
        },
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
    const step1 = steps[0];
    assert.isDefined(step1);
    expect(step1.env?.MIGRATION_EXPAND_ONLY_PUSHED_FROM).toBe(
      `\${{ github.event_name == 'push' && github.ref == 'refs/heads/develop' && (github.event.before || 'missing-before') || '' }}`,
    );
    const step2 = steps[0];
    assert.isDefined(step2);
    expect(step2.run).toBe(
      "bun run verify:migration-expand-only -- --require-base",
    );
  });
});

describe("AL-2671 FR-27: an expand header waives findings it names, never unseen", () => {
  const TEMPORARY_CREATE = [
    "BEGIN;",
    "SET LOCAL lock_timeout = '5s';",
    "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
    "SET LOCAL ROLE tenant_guard;",
    "CREATE OR REPLACE FUNCTION tenant_guard.touch() RETURNS integer",
    "LANGUAGE sql AS $$ SELECT 1 $$;",
    "RESET ROLE;",
    "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
    "COMMIT;",
  ];

  function runFile(sql: string, earlier?: string) {
    const root = mkdtempSync(path.join(os.tmpdir(), "expand-waived-"));
    tempDirs.push(root);
    const dir = path.join(root, "supabase", "migrations");
    mkdirSync(dir, { recursive: true });

    if (earlier) {
      writeFileSync(path.join(dir, "20270201010000_old.sql"), earlier);
    }

    const file = path.join(dir, "20270301010000_new.sql");
    writeFileSync(file, sql);
    const logs: string[] = [];
    const errors: string[] = [];

    const result = verifyMigrationExpandOnly({
      repoRoot: root,
      files: [file],
      log: (line: string) => {
        logs.push(line);
      },
      error: (line: string) => {
        errors.push(line);
      },
    });

    return {
      result: z
        .looseObject({
          ok: z.boolean(),
          violations: z.array(z.looseObject({ kind: z.string() })),
          waived: z.array(
            z.looseObject({
              kind: z.string(),
              line: z.number().int(),
              detail: z.string(),
            }),
          ),
        })
        .parse(result),
      file,
      logs: logs.join("\n"),
      errors: errors.join("\n"),
    };
  }

  it.each([
    "-- EXPAND-EXCEPTION: the reader moved to v2 in release 12 issue=AL-2671",
    "-- CONTRACT-MIGRATION: after-release=12 issue=AL-2671",
  ])(
    "still finds every destructive statement under %s and prints each with its line as waived",
    (header) => {
      const sql = [
        header,
        ...TEMPORARY_CREATE.slice(0, -1),
        "DROP FUNCTION public.old_reader(uuid);",
        "ALTER TABLE public.gifts DROP COLUMN legacy_note;",
        "COMMIT;",
      ].join("\n");

      const { result, file, logs, errors } = runFile(sql);

      expect(result.ok).toBe(true);
      expect(errors).toBe("");
      expect(result.violations).toEqual([]);
      expect(result.waived).toMatchObject([
        { kind: "DROP_FUNCTION", line: 10 },
        { kind: "DROP_COLUMN", line: 11 },
      ]);
      expect(logs).toContain(header.slice(3));
      expect(logs).toContain(
        `${file}:10 [DROP_FUNCTION] DROP FUNCTION public.old_reader(uuid) (waived)`,
      );
      expect(logs).toContain(
        `${file}:11 [DROP_COLUMN] ALTER TABLE public.gifts DROP COLUMN legacy_note (waived)`,
      );
    },
  );

  it("reports the same statements as violations once the header is gone", () => {
    const sql = [
      "-- a migration",
      ...TEMPORARY_CREATE.slice(0, -1),
      "DROP FUNCTION public.old_reader(uuid);",
      "ALTER TABLE public.gifts DROP COLUMN legacy_note;",
      "COMMIT;",
    ].join("\n");

    const { result } = runFile(sql);

    expect(result.ok).toBe(false);
    expect(result.waived).toEqual([]);
    expect(result.violations).toMatchObject([
      { kind: "DROP_FUNCTION", line: 10 },
      { kind: "DROP_COLUMN", line: 11 },
    ]);
  });

  it("accepts, with no header, a schema privilege granted and revoked in one transaction to a role that did not hold it", () => {
    expect(findDestructiveStatements(TEMPORARY_CREATE.join("\n"))).toEqual([]);
    expect(
      findDestructiveStatements(TEMPORARY_CREATE.join("\n"), {
        earlierSql: [
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;\nREVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        ],
      }),
    ).toEqual([]);

    const { result, logs } = runFile(
      `-- a migration\n${TEMPORARY_CREATE.join("\n")}`,
    );

    expect(result.ok).toBe(true);
    expect(result.waived).toEqual([]);
    expect(logs).not.toContain("(waived)");
  });

  it.each([
    [
      "an earlier migration left the privilege granted",
      TEMPORARY_CREATE,
      ["GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;"],
    ],
    [
      "an earlier migration granted every schema privilege",
      TEMPORARY_CREATE,
      ["GRANT ALL ON SCHEMA tenant_guard TO tenant_guard;"],
    ],
    [
      "an earlier transaction of the same file granted it",
      [
        "BEGIN; GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard; COMMIT;",
        ...TEMPORARY_CREATE,
      ],
      [],
    ],
    [
      "the revoke undoes an earlier grant in the same transaction before the re-grant",
      [
        "BEGIN;",
        "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        ...TEMPORARY_CREATE.slice(1),
      ],
      ["GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;"],
    ],
    [
      "the grant and the revoke are in different transactions",
      [
        "BEGIN; GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard; COMMIT;",
        "BEGIN; REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard; COMMIT;",
      ],
      [],
    ],
    [
      "the revoke takes more than was granted",
      TEMPORARY_CREATE.map((line) =>
        line.replace("REVOKE CREATE", "REVOKE ALL"),
      ),
      [],
    ],
    [
      "the revoke names another role",
      TEMPORARY_CREATE.map((line) =>
        line.replace("FROM tenant_guard", "FROM authenticated"),
      ),
      [],
    ],
    [
      "the revoke names another schema",
      TEMPORARY_CREATE.map((line) =>
        line.replace(
          "REVOKE CREATE ON SCHEMA tenant_guard",
          "REVOKE CREATE ON SCHEMA private",
        ),
      ),
      [],
    ],
    [
      "the revoke cascades",
      TEMPORARY_CREATE.map((line) =>
        line.replace("FROM tenant_guard;", "FROM tenant_guard CASCADE;"),
      ),
      [],
    ],
    [
      "the grant may have been skipped",
      [
        "BEGIN;",
        "DO $$ BEGIN IF now() > '2000-01-01' THEN GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard; END IF; END $$;",
        "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        "COMMIT;",
      ],
      [],
    ],
    [
      "an earlier revoke of the privilege was rolled back",
      [
        "BEGIN;",
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "REVOKE USAGE ON SCHEMA private FROM authenticated;",
        "COMMIT;",
      ],
      [
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "BEGIN; REVOKE USAGE ON SCHEMA private FROM authenticated; ROLLBACK;",
      ],
    ],
    [
      "an earlier revoke of the privilege was undone by ROLLBACK TO SAVEPOINT",
      [
        "BEGIN;",
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "REVOKE USAGE ON SCHEMA private FROM authenticated;",
        "COMMIT;",
      ],
      [
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "BEGIN; SAVEPOINT s; REVOKE USAGE ON SCHEMA private FROM authenticated; ROLLBACK TO SAVEPOINT s; COMMIT;",
      ],
    ],
    [
      "an earlier revoke of the privilege was undone by ABORT or a DO-block ROLLBACK",
      [
        "BEGIN;",
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "REVOKE USAGE ON SCHEMA private FROM authenticated;",
        "COMMIT;",
      ],
      [
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "BEGIN; REVOKE USAGE ON SCHEMA private FROM authenticated; ABORT;",
        "DO $$ BEGIN REVOKE USAGE ON SCHEMA private FROM authenticated; ROLLBACK; END $$;",
      ],
    ],
    [
      "an earlier revoke of the privilege sits inside an unclosed transaction",
      [
        "BEGIN;",
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "REVOKE USAGE ON SCHEMA private FROM authenticated;",
        "COMMIT;",
      ],
      [
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "BEGIN; REVOKE USAGE ON SCHEMA private FROM authenticated;",
      ],
    ],
    [
      "a bare grant and revoke run outside any transaction",
      [
        "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
        "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
      ],
      [],
    ],
    [
      "the role is postgres, which owns schemas it created and holds built-in schema privileges",
      [
        "BEGIN;",
        "GRANT CREATE ON SCHEMA private TO postgres;",
        "REVOKE CREATE ON SCHEMA private FROM postgres;",
        "COMMIT;",
      ],
      ["CREATE SCHEMA private;"],
    ],
    [
      "the schema is platform-managed and may already carry platform grants",
      [
        "BEGIN;",
        "GRANT USAGE ON SCHEMA auth TO authenticated;",
        "REVOKE USAGE ON SCHEMA auth FROM authenticated;",
        "COMMIT;",
      ],
      [],
    ],
    [
      "the schema is net, which is platform-managed",
      [
        "BEGIN;",
        "GRANT USAGE ON SCHEMA net TO authenticated;",
        "REVOKE USAGE ON SCHEMA net FROM authenticated;",
        "COMMIT;",
      ],
      [],
    ],
    [
      "the schema is supabase_functions, which is platform-managed",
      [
        "BEGIN;",
        "GRANT USAGE ON SCHEMA supabase_functions TO authenticated;",
        "REVOKE USAGE ON SCHEMA supabase_functions FROM authenticated;",
        "COMMIT;",
      ],
      [],
    ],
    [
      "an earlier migration granted the privilege on a schema later renamed to the target",
      [
        "BEGIN;",
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "REVOKE USAGE ON SCHEMA private FROM authenticated;",
        "COMMIT;",
      ],
      [
        "CREATE SCHEMA old_private; GRANT USAGE ON SCHEMA old_private TO authenticated;",
        "ALTER SCHEMA old_private RENAME TO private;",
      ],
    ],
    [
      "the same file renamed a schema before the grant and revoke pair",
      [
        "ALTER SCHEMA old_private RENAME TO private;",
        "BEGIN;",
        "GRANT USAGE ON SCHEMA private TO authenticated;",
        "REVOKE USAGE ON SCHEMA private FROM authenticated;",
        "COMMIT;",
      ],
      [
        "CREATE SCHEMA old_private; GRANT USAGE ON SCHEMA old_private TO authenticated;",
      ],
    ],
    [
      "the same transaction renamed a schema between the grant and revoke",
      [
        "BEGIN;",
        "GRANT USAGE ON SCHEMA old_private TO authenticated;",
        "ALTER SCHEMA old_private RENAME TO private;",
        "REVOKE USAGE ON SCHEMA private FROM authenticated;",
        "COMMIT;",
      ],
      ["CREATE SCHEMA old_private;"],
    ],
    [
      "an earlier migration made the role the schema owner",
      [
        "BEGIN;",
        "GRANT CREATE ON SCHEMA custom_app TO tenant_guard;",
        "REVOKE CREATE ON SCHEMA custom_app FROM tenant_guard;",
        "COMMIT;",
      ],
      ["CREATE SCHEMA custom_app AUTHORIZATION tenant_guard;"],
    ],
    [
      "the same file transferred schema ownership to the role before the revoke",
      [
        "ALTER SCHEMA custom_app OWNER TO tenant_guard;",
        "BEGIN;",
        "GRANT USAGE ON SCHEMA custom_app TO tenant_guard;",
        "REVOKE USAGE ON SCHEMA custom_app FROM tenant_guard;",
        "COMMIT;",
      ],
      ["CREATE SCHEMA custom_app;"],
    ],
    [
      "the same transaction granted the privilege, transferred schema ownership to the role, and then revoked it",
      [
        "BEGIN;",
        "GRANT CREATE ON SCHEMA custom_app TO tenant_guard;",
        "ALTER SCHEMA custom_app OWNER TO tenant_guard;",
        "REVOKE CREATE ON SCHEMA custom_app FROM tenant_guard;",
        "COMMIT;",
      ],
      ["CREATE SCHEMA custom_app;"],
    ],
  ])("still reports the revoke when %s", (_case, lines, earlierSql) => {
    expect(
      findDestructiveStatements(lines.join("\n"), { earlierSql }),
    ).toMatchObject([{ kind: "REVOKE_SCHEMA" }]);
  });

  it("still waives a temporary schema grant and revoke when an earlier migration renamed an ungranted schema to the target", () => {
    expect(
      findDestructiveStatements(
        [
          "BEGIN;",
          "GRANT USAGE ON SCHEMA private TO authenticated;",
          "REVOKE USAGE ON SCHEMA private FROM authenticated;",
          "COMMIT;",
        ].join("\n"),
        {
          earlierSql: [
            "CREATE SCHEMA old_private;",
            "ALTER SCHEMA old_private RENAME TO private;",
          ],
        },
      ),
    ).toEqual([]);
  });

  it("still reports a table privilege granted and revoked in one transaction, since default privileges the migrations do not show may have held it", () => {
    expect(
      findDestructiveStatements(
        "BEGIN; GRANT SELECT ON public.gifts TO authenticated; REVOKE SELECT ON public.gifts FROM authenticated; COMMIT;",
      ),
    ).toMatchObject([{ kind: "REVOKE_TABLE" }]);
  });

  it("on the repository, no annotated migration waives the temporary tenant_guard CREATE grant any more, and the files whose header covered only that waive nothing", () => {
    const dir = path.join(repoRoot, "supabase", "migrations");

    const annotated = readdirSync(dir)
      .filter((name) => /^\d{14}_.+\.sql$/.test(name))
      .filter((name) =>
        hasExpandOnlyAnnotation(readFileSync(path.join(dir, name), "utf-8")),
      )
      .map((name) => path.join("supabase", "migrations", name));

    expect(annotated.length).toBeGreaterThanOrEqual(46);

    const result = z
      .looseObject({
        violations: z.array(z.unknown()),
        waived: z.array(
          z.looseObject({
            file: z.string(),
            kind: z.string(),
            detail: z.string(),
          }),
        ),
      })
      .parse(
        verifyMigrationExpandOnly({
          repoRoot,
          files: annotated,
          log: () => {},
          error: () => {},
        }),
      );

    expect(result.violations).toEqual([]);
    expect(
      result.waived.filter(
        (finding) =>
          finding.detail === "REVOKE CREATE ON tenant_guard FROM tenant_guard",
      ),
    ).toEqual([]);

    const waiving = new Set(
      result.waived.map((finding) => path.basename(finding.file).slice(0, 14)),
    );

    for (const version of [
      "20270160010000",
      "20270161010000",
      "20270167010000",
      "20270169010000",
      "20270174010000",
      "20270175010000",
      "20270202010000",
      "20270210010000",
      "20270215010000",
      "20270218010000",
      "20270223010000",
      "20270230010000",
      "20270231010000",
      "20270232010000",
      "20270233010000",
      "20270234010000",
      "20270235010000",
      "20270240010000",
      "20270243010000",
      "20270251010000",
      "20270254010000",
    ]) {
      expect(waiving.has(version), version).toBe(false);
    }

    for (const version of [
      "20270146010000",
      "20270250010000",
      "20270250020000",
      "20270250040000",
    ]) {
      expect(waiving.has(version), version).toBe(true);
    }
  }, 120_000);
});
