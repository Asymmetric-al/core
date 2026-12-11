import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  LARGE_TABLES,
  findLockHazards,
  hasLockReviewedAnnotation,
} from "../../../scripts/lib/migration-locks.mjs";
import { verifyMigrationExpandOnly } from "../../../scripts/verify/migration-expand-only.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function migrationsRepo(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "migration-lock-check-"));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, "supabase", "migrations"), { recursive: true });
  const paths: Record<string, string> = {};
  for (const [name, sql] of Object.entries(files)) {
    paths[name] = path.join(dir, "supabase", "migrations", name);
    writeFileSync(paths[name], sql, "utf8");
  }
  return { dir, paths };
}

function verifyNew(sql: string, earlier: Record<string, string> = {}) {
  const name = "20270301010000_new.sql";
  const { dir, paths } = migrationsRepo({ ...earlier, [name]: sql });
  const errors: string[] = [];
  const result = verifyMigrationExpandOnly({
    files: [paths[name]!],
    repoRoot: dir,
    log: () => {},
    error: (line: string) => errors.push(line),
  });
  return { result, output: errors.join("\n") };
}

const kinds = (sql: string) =>
  findLockHazards(sql).map((finding) => [finding.kind, finding.table]);

const DONORS = "public.donors";

const FAILING_FORMS: Array<[string, string, string]> = [
  [
    "a plain index",
    "CREATE INDEX donors_city_idx ON public.donors (city);",
    "INDEX_NOT_CONCURRENT",
  ],
  [
    "a plain unique index",
    "CREATE UNIQUE INDEX donors_code_key ON public.donors (code);",
    "INDEX_NOT_CONCURRENT",
  ],
  [
    "a foreign key validated in place",
    "ALTER TABLE public.donors ADD CONSTRAINT donors_fund_fk FOREIGN KEY (fund_id) REFERENCES public.funds (id) ON DELETE SET NULL;",
    "CONSTRAINT_VALIDATES_IN_PLACE",
  ],
  [
    "a check validated in place",
    "ALTER TABLE public.donors ADD CONSTRAINT donors_total_check CHECK (total_given >= 0);",
    "CONSTRAINT_VALIDATES_IN_PLACE",
  ],
  [
    "a nameless check validated in place",
    "ALTER TABLE public.donors ADD CHECK (total_given >= 0);",
    "CONSTRAINT_VALIDATES_IN_PLACE",
  ],
  [
    "a unique constraint that builds its index",
    "ALTER TABLE public.donors ADD CONSTRAINT donors_code_key UNIQUE (code);",
    "CONSTRAINT_BUILDS_INDEX",
  ],
  [
    "a primary key that builds its index",
    "ALTER TABLE public.donors ADD PRIMARY KEY (id);",
    "CONSTRAINT_BUILDS_INDEX",
  ],
  [
    "a unique constraint whose index only names a tablespace",
    "ALTER TABLE public.donors ADD CONSTRAINT donors_code_key UNIQUE (code) USING INDEX TABLESPACE fast;",
    "CONSTRAINT_BUILDS_INDEX",
  ],
  [
    "an exclusion constraint",
    "ALTER TABLE public.donors ADD CONSTRAINT donors_no_overlap EXCLUDE USING gist (id WITH =);",
    "CONSTRAINT_BUILDS_INDEX",
  ],
  [
    "SET NOT NULL",
    "ALTER TABLE public.donors ALTER COLUMN email SET NOT NULL;",
    "SET_NOT_NULL_SCANS",
  ],
  [
    "SET NOT NULL without the COLUMN keyword",
    "ALTER TABLE public.donors ALTER email SET NOT NULL;",
    "SET_NOT_NULL_SCANS",
  ],
  [
    "a volatile default",
    "ALTER TABLE public.donors ADD COLUMN token uuid DEFAULT gen_random_uuid();",
    "ADD_COLUMN_VOLATILE_DEFAULT",
  ],
  [
    "a volatile default before NOT NULL",
    "ALTER TABLE public.donors ADD COLUMN seen_at timestamptz DEFAULT clock_timestamp() NOT NULL;",
    "ADD_COLUMN_VOLATILE_DEFAULT",
  ],
  [
    "a default computed from an expression",
    "ALTER TABLE public.donors ADD COLUMN code text DEFAULT md5(random()::text);",
    "ADD_COLUMN_VOLATILE_DEFAULT",
  ],
  [
    "a serial column",
    "ALTER TABLE public.donors ADD COLUMN position bigserial;",
    "ADD_COLUMN_VOLATILE_DEFAULT",
  ],
  [
    "an identity column",
    "ALTER TABLE public.donors ADD COLUMN position bigint GENERATED ALWAYS AS IDENTITY;",
    "ADD_COLUMN_VOLATILE_DEFAULT",
  ],
  [
    "a stored generated column",
    "ALTER TABLE public.donors ADD COLUMN email_lower text GENERATED ALWAYS AS (lower(email)) STORED;",
    "ADD_COLUMN_VOLATILE_DEFAULT",
  ],
  [
    "a new column with an inline check",
    "ALTER TABLE public.donors ADD COLUMN score integer CHECK (score >= 0);",
    "CONSTRAINT_VALIDATES_IN_PLACE",
  ],
  [
    "a new column with a default and an inline foreign key",
    "ALTER TABLE public.donors ADD COLUMN fund_id uuid DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES public.funds (id);",
    "CONSTRAINT_VALIDATES_IN_PLACE",
  ],
  [
    "a new column with an inline unique constraint",
    "ALTER TABLE public.donors ADD COLUMN code text UNIQUE;",
    "CONSTRAINT_BUILDS_INDEX",
  ],
  [
    "a top-level UPDATE",
    "UPDATE public.donors SET status = 'active' WHERE status IS NULL;",
    "UPDATE_IN_MIGRATION",
  ],
  [
    "a top-level UPDATE with an alias",
    "UPDATE public.donors AS d SET status = 'active' FROM public.funds f WHERE f.id = d.fund_id;",
    "UPDATE_IN_MIGRATION",
  ],
  [
    "an UPDATE in a common table expression",
    "WITH stale AS (SELECT id FROM public.funds) UPDATE public.donors SET status = 'x' WHERE fund_id IN (SELECT id FROM stale);",
    "UPDATE_IN_MIGRATION",
  ],
  [
    "a top-level DELETE",
    "DELETE FROM public.donors WHERE archived;",
    "DELETE_IN_MIGRATION",
  ],
  [
    "a top-level MERGE",
    "MERGE INTO public.donors d USING public.funds f ON f.id = d.fund_id WHEN MATCHED THEN UPDATE SET status = 'x';",
    "MERGE_IN_MIGRATION",
  ],
  [
    "an UPDATE in a DO block",
    "DO $$\nBEGIN\n  UPDATE public.donors SET status = 'active';\nEND\n$$;",
    "UPDATE_IN_MIGRATION",
  ],
  [
    "a DELETE in a DO block under a condition",
    "DO $migrate$\nBEGIN\n  IF true THEN\n    DELETE FROM public.donors WHERE archived;\n  END IF;\nEND\n$migrate$;",
    "DELETE_IN_MIGRATION",
  ],
  [
    "a foreign key added in a DO block",
    "DO $$\nBEGIN\n  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'donors_fund_fk') THEN\n    ALTER TABLE public.donors ADD CONSTRAINT donors_fund_fk FOREIGN KEY (fund_id) REFERENCES public.funds (id);\n  END IF;\nEND\n$$;",
    "CONSTRAINT_VALIDATES_IN_PLACE",
  ],
  [
    "an index built in a DO block",
    "DO $$ BEGIN CREATE INDEX donors_city_idx ON public.donors (city); END $$;",
    "INDEX_NOT_CONCURRENT",
  ],
  [
    "a concurrent index in a file that opens a transaction",
    "BEGIN;\nCREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);\nCOMMIT;",
    "CONCURRENT_INDEX_IN_TRANSACTION",
  ],
  [
    "a concurrent index in a file that starts a transaction",
    "START TRANSACTION;\nCREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);\nCOMMIT;",
    "CONCURRENT_INDEX_IN_TRANSACTION",
  ],
  [
    "a concurrent index after an unrelated statement",
    "SET lock_timeout = '5s';\nCREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);",
    "CONCURRENT_INDEX_NOT_ALONE",
  ],
  [
    "a concurrent index before an unrelated statement",
    "CREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);\nCOMMENT ON INDEX public.donors_city_idx IS 'city lookups';",
    "CONCURRENT_INDEX_NOT_ALONE",
  ],
  [
    "two concurrent indexes in one file",
    "CREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);\nCREATE INDEX CONCURRENTLY donors_state_idx ON public.donors (state);",
    "CONCURRENT_INDEX_NOT_ALONE",
  ],
  [
    "a concurrent index after the drop of another index",
    "DROP INDEX CONCURRENTLY IF EXISTS public.donors_state_idx;\nCREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);",
    "CONCURRENT_INDEX_NOT_ALONE",
  ],
  [
    "a concurrent index before its own drop",
    "CREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);\nDROP INDEX CONCURRENTLY IF EXISTS public.donors_city_idx;",
    "CONCURRENT_INDEX_NOT_ALONE",
  ],
  [
    "a concurrent index that would keep an invalid leftover",
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS donors_city_idx ON public.donors (city);",
    "CONCURRENT_INDEX_IF_NOT_EXISTS",
  ],
];

describe("the large-table list", () => {
  it("gives every table a reason that says what makes it grow", () => {
    expect(Object.keys(LARGE_TABLES).length).toBeGreaterThanOrEqual(15);
    for (const [table, reason] of Object.entries(LARGE_TABLES)) {
      expect(table, table).toMatch(/^public\.[a-z_]+$/);
      expect(String(reason).split(/\s+/).length, table).toBeGreaterThan(3);
    }
  });

  it("names only tables the migration chain creates and never drops or renames", () => {
    const grep = (pattern: string) => {
      const found = spawnSync(
        "git",
        [
          "grep",
          "-h",
          "-i",
          "-o",
          "-E",
          pattern,
          "--",
          ":(glob)supabase/migrations/[0-9]*.sql",
        ],
        { cwd: repoRoot, encoding: "utf8" },
      );
      expect(found.status, found.stderr).toBeLessThanOrEqual(1);
      return found.stdout.split("\n").filter(Boolean);
    };
    const tableOf = (line: string) => {
      const name = line
        .trim()
        .split(/\s+/)
        .at(-1)!
        .replace(/"/g, "")
        .replace(/\($/, "")
        .toLowerCase();
      return name.includes(".") ? name : `public.${name}`;
    };
    const created = new Set(
      grep(
        String.raw`^\s*CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?[A-Za-z_."]+`,
      ).map(tableOf),
    );
    const dropped = new Set(
      grep(String.raw`^\s*DROP\s+TABLE\s+(IF\s+EXISTS\s+)?[A-Za-z_."]+`).map(
        tableOf,
      ),
    );
    const renamed = grep(
      String.raw`^\s*ALTER\s+TABLE\s+(IF\s+EXISTS\s+)?(ONLY\s+)?[A-Za-z_."]+\s+RENAME\s+TO\b`,
    ).map((line) => tableOf(line.replace(/\s+RENAME\s+TO$/i, "")));
    expect(created.size).toBeGreaterThan(100);
    for (const table of Object.keys(LARGE_TABLES)) {
      expect(created.has(table), `${table} is created`).toBe(true);
      expect(dropped.has(table), `${table} is dropped`).toBe(false);
      expect(renamed, `${table} is renamed`).not.toContain(table);
    }
  });
});

describe("the lock check on a large table", () => {
  it.each(FAILING_FORMS)("fails %s", (_case, sql, kind) => {
    expect(kinds(sql)).toEqual([[kind, DONORS]]);
  });

  it.each(FAILING_FORMS)(
    "passes %s on a table that is not on the list",
    (_case, sql) => {
      expect(kinds(sql.replaceAll("public.donors", "public.funds"))).toEqual(
        [],
      );
    },
  );

  it.each(FAILING_FORMS)(
    "passes %s on the table the same file creates",
    (_case, sql) => {
      const created =
        "CREATE TABLE public.donors (id uuid, city text, code text, email text, status text, fund_id uuid, total_given bigint, archived boolean);\n";
      expect(kinds(created + sql)).toEqual([]);
    },
  );

  it("still judges a table the file names in CREATE TABLE IF NOT EXISTS, which already exists", () => {
    expect(
      kinds(
        "CREATE TABLE IF NOT EXISTS public.donors (id uuid);\nCREATE INDEX donors_city_idx ON public.donors (city);",
      ),
    ).toEqual([["INDEX_NOT_CONCURRENT", DONORS]]);
    expect(
      kinds(
        "CREATE TABLE IF NOT EXISTS public.donor_notes (id uuid, donor_id uuid);\nCREATE INDEX donor_notes_donor_idx ON public.donor_notes (donor_id);",
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "a function body",
      (sql: string) =>
        `CREATE FUNCTION public.f() RETURNS void LANGUAGE plpgsql AS $body$\nBEGIN\n  ${sql}\nEND\n$body$;`,
    ],
    [
      "a trigger function body",
      (sql: string) =>
        `CREATE OR REPLACE FUNCTION public.f() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN ${sql} RETURN NEW; END $fn$;`,
    ],
    [
      "line comments",
      (sql: string) =>
        sql
          .split("\n")
          .map((line) => `-- ${line}`)
          .join("\n"),
    ],
    ["a block comment", (sql: string) => `/* ${sql} */`],
    [
      "a nested block comment",
      (sql: string) => `/* outer /* ${sql} */ still a comment */`,
    ],
  ])("passes every form inside %s", (_case, wrap) => {
    for (const [, sql] of FAILING_FORMS)
      expect(kinds(wrap(sql)), sql).toEqual([]);
  });

  it("passes every form inside a string literal", () => {
    for (const [, sql] of FAILING_FORMS) {
      const quoted = sql.replace(/'/g, "''");
      expect(kinds(`SELECT '${quoted}';`), sql).toEqual([]);
      expect(kinds(`SELECT E'${quoted}';`), sql).toEqual([]);
      expect(
        kinds(`COMMENT ON TABLE public.donors IS '${quoted}';`),
        sql,
      ).toEqual([]);
    }
  });

  it("passes an UPDATE and a DELETE in a SQL-standard function body, which run when the function is called", () => {
    expect(
      kinds(
        [
          "CREATE FUNCTION public.touch_donors() RETURNS void LANGUAGE sql",
          "BEGIN ATOMIC",
          "  UPDATE public.donors SET status = CASE WHEN archived THEN 'archived' ELSE status END;",
          "  DELETE FROM public.donors WHERE false;",
          "END;",
          "REVOKE ALL ON FUNCTION public.touch_donors() FROM PUBLIC;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it.each([
    ["public.donors", "CREATE INDEX donors_city_idx ON public.donors (city);"],
    ["unqualified", "CREATE INDEX donors_city_idx ON donors (city);"],
    ["quoted", 'CREATE INDEX donors_city_idx ON "donors" (city);'],
    [
      "quoted and qualified",
      'CREATE INDEX donors_city_idx ON public."donors" (city);',
    ],
    [
      "both parts quoted",
      'CREATE INDEX donors_city_idx ON "public"."donors" (city);',
    ],
    ["upper case", "CREATE INDEX DONORS_CITY_IDX ON PUBLIC.DONORS (CITY);"],
    ["ON ONLY", "CREATE INDEX donors_city_idx ON ONLY public.donors (city);"],
    [
      "IF NOT EXISTS",
      "CREATE INDEX IF NOT EXISTS donors_city_idx ON public.donors (city);",
    ],
    ["no index name", "CREATE INDEX ON public.donors (city);"],
    [
      "a method",
      "CREATE INDEX donors_tags_idx ON public.donors USING gin (tags);",
    ],
    [
      "ALTER TABLE ONLY",
      "ALTER TABLE ONLY public.donors ADD CONSTRAINT donors_total_check CHECK (total_given >= 0);",
    ],
    [
      "ALTER TABLE IF EXISTS ONLY",
      "ALTER TABLE IF EXISTS ONLY donors ALTER COLUMN email SET NOT NULL;",
    ],
    [
      "a quoted ALTER TABLE",
      'ALTER TABLE "public"."donors" ADD COLUMN IF NOT EXISTS token uuid DEFAULT gen_random_uuid();',
    ],
    ["UPDATE ONLY", "UPDATE ONLY donors SET status = 'x';"],
    ["DELETE FROM ONLY", 'DELETE FROM ONLY "donors" WHERE archived;'],
  ])("names the table when it is written %s", (_case, sql) => {
    expect(findLockHazards(sql).map((finding) => finding.table)).toEqual([
      DONORS,
    ]);
  });

  it('does not take "Donors" in quotes, another table, for public.donors', () => {
    expect(
      kinds('CREATE INDEX donors_city_idx ON public."Donors" (city);'),
    ).toEqual([]);
  });

  it("reports each finding on the line its statement starts", () => {
    const findings = findLockHazards(
      [
        "-- header",
        "BEGIN;",
        "SET LOCAL lock_timeout = '5s';",
        "",
        "CREATE INDEX donors_city_idx",
        "  ON public.donors (city);",
        "DO $$",
        "BEGIN",
        "  PERFORM 1;",
        "  UPDATE public.posted_gifts",
        "     SET memo = NULL;",
        "END",
        "$$;",
        "ALTER TABLE public.audit_logs ALTER COLUMN action SET NOT NULL, ADD COLUMN id2 uuid DEFAULT gen_random_uuid();",
        "COMMIT;",
      ].join("\n"),
    );
    expect(findings.map((f) => [f.line, f.kind, f.table])).toEqual([
      [5, "INDEX_NOT_CONCURRENT", "public.donors"],
      [10, "UPDATE_IN_MIGRATION", "public.posted_gifts"],
      [14, "SET_NOT_NULL_SCANS", "public.audit_logs"],
      [14, "ADD_COLUMN_VOLATILE_DEFAULT", "public.audit_logs"],
    ]);
  });
});

describe("the safe forms the rule names", () => {
  it("passes a concurrent index alone in its file", () => {
    expect(
      kinds(
        "CREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);",
      ),
    ).toEqual([]);
    expect(
      kinds(
        "-- Builds the city index without blocking writes.\nCREATE UNIQUE INDEX CONCURRENTLY donors_code_key ON public.donors (code);\n",
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "public.donors_city_idx",
      "CREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);",
    ],
    [
      "donors_city_idx",
      "CREATE INDEX CONCURRENTLY donors_city_idx ON donors (city);",
    ],
    [
      '"donors_city_idx"',
      "CREATE INDEX CONCURRENTLY IF NOT EXISTS donors_city_idx ON public.donors (city);",
    ],
  ])(
    "passes a concurrent index preceded only by DROP INDEX CONCURRENTLY IF EXISTS %s",
    (dropped, create) => {
      expect(
        kinds(`DROP INDEX CONCURRENTLY IF EXISTS ${dropped};\n${create}`),
      ).toEqual([]);
    },
  );

  it("passes constraints added NOT VALID, their later validation, and a unique constraint over a built index", () => {
    expect(
      kinds(
        [
          "BEGIN;",
          "ALTER TABLE public.donors ADD CONSTRAINT donors_fund_fk FOREIGN KEY (fund_id) REFERENCES public.funds (id) NOT VALID;",
          "ALTER TABLE public.donors ADD CONSTRAINT donors_total_check CHECK (total_given >= 0) NOT VALID;",
          "ALTER TABLE public.donors VALIDATE CONSTRAINT donors_other_fk;",
          "ALTER TABLE public.donors ADD CONSTRAINT donors_code_key UNIQUE USING INDEX donors_code_key;",
          "ALTER TABLE public.donors ADD CONSTRAINT donors_pkey PRIMARY KEY USING INDEX donors_id_key;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it.each([
    "DEFAULT 0",
    "DEFAULT -1.5",
    "DEFAULT 'pending'",
    "DEFAULT E'pending'",
    "DEFAULT '{}'::jsonb",
    "DEFAULT ARRAY[]::text[]",
    "DEFAULT 'a'::character varying(10)",
    "DEFAULT CAST('0' AS integer)",
    "DEFAULT interval '1 day'",
    "DEFAULT (false)",
    "DEFAULT NULL",
    "DEFAULT true NOT NULL",
    "NOT NULL DEFAULT 'x'",
    "DEFAULT now()",
    "DEFAULT pg_catalog.now()",
    "DEFAULT CURRENT_TIMESTAMP",
    "DEFAULT CURRENT_DATE NOT NULL",
    "REFERENCES public.funds (id)",
    "REFERENCES public.funds (id) ON DELETE SET NULL",
    "",
  ])("passes a new column with %s", (clause) => {
    expect(
      kinds(`ALTER TABLE public.donors ADD COLUMN extra text ${clause};`),
    ).toEqual([]);
  });

  it("passes rows changed through a function call and other statements that only name the table", () => {
    expect(
      kinds(
        [
          "SELECT public.backfill_donors_in_batches(1000);",
          "INSERT INTO public.donors (id) SELECT gen_random_uuid() WHERE false ON CONFLICT (id) DO UPDATE SET status = 'x';",
          "CREATE TRIGGER donors_touch BEFORE UPDATE ON public.donors FOR EACH ROW EXECUTE FUNCTION public.touch();",
          "GRANT SELECT, UPDATE, DELETE ON public.donors TO service_role;",
          "ALTER TABLE public.donors ENABLE ROW LEVEL SECURITY;",
          "ALTER TABLE public.donors DROP CONSTRAINT IF EXISTS donors_old_check;",
          "ALTER TABLE public.donors ALTER COLUMN email DROP NOT NULL;",
          "ALTER TABLE public.donors ALTER COLUMN status SET DEFAULT gen_random_uuid()::text;",
          "COMMENT ON COLUMN public.donors.status IS 'UPDATE public.donors SET x = 1';",
          "CREATE POLICY donors_read ON public.donors FOR SELECT USING (true);",
          "DO $$ BEGIN PERFORM 1 FROM public.donors FOR UPDATE; END $$;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});

describe("SET NOT NULL behind a validated check", () => {
  const ADD_CHECK =
    "ALTER TABLE public.donors ADD CONSTRAINT donors_email_not_null CHECK (email IS NOT NULL) NOT VALID;\n";
  const VALIDATE =
    "ALTER TABLE public.donors VALIDATE CONSTRAINT donors_email_not_null;\n";
  const SET_NOT_NULL =
    "ALTER TABLE public.donors ALTER COLUMN email SET NOT NULL;\n";

  it("passes when the same file validates the check first", () => {
    expect(kinds(ADD_CHECK + VALIDATE + SET_NOT_NULL)).toEqual([]);
  });

  it("passes when an earlier migration added and validated the check", () => {
    const { result, output } = verifyNew(SET_NOT_NULL, {
      "20270201010000_add_check.sql": ADD_CHECK,
      "20270202010000_validate_check.sql": VALIDATE,
    });
    expect(output).toBe("");
    expect(result.ok).toBe(true);
  });

  it("passes when an earlier migration added the check and this one validates it", () => {
    const { result } = verifyNew(VALIDATE + SET_NOT_NULL, {
      "20270201010000_add_check.sql": ADD_CHECK,
    });
    expect(result.ok).toBe(true);
  });

  it.each([
    [
      "the check was never validated",
      { "20270201010000_add_check.sql": ADD_CHECK },
      SET_NOT_NULL,
    ],
    [
      "the check is on another column",
      {
        "20270201010000_add_check.sql": ADD_CHECK.replace(
          "(email IS",
          "(phone IS",
        ),
      },
      VALIDATE + SET_NOT_NULL,
    ],
    [
      "the check is on another table",
      {
        "20270201010000_add_check.sql": ADD_CHECK.replaceAll(
          "public.donors",
          "public.parties",
        ),
      },
      VALIDATE + SET_NOT_NULL,
    ],
    [
      "the check says more than IS NOT NULL",
      {
        "20270201010000_add_check.sql": ADD_CHECK.replace(
          "(email IS NOT NULL)",
          "(email IS NOT NULL OR archived)",
        ),
      },
      VALIDATE + SET_NOT_NULL,
    ],
    [
      "the check was dropped",
      {
        "20270201010000_add_check.sql": ADD_CHECK + VALIDATE,
        "20270202010000_drop.sql":
          "ALTER TABLE public.donors DROP CONSTRAINT IF EXISTS donors_email_not_null;\n",
      },
      SET_NOT_NULL,
    ],
    [
      "the validation comes after SET NOT NULL",
      { "20270201010000_add_check.sql": ADD_CHECK },
      SET_NOT_NULL + VALIDATE,
    ],
  ])("fails when %s", (_case, earlier, sql) => {
    const { result } = verifyNew(sql, earlier);
    expect(result.ok).toBe(false);
    expect(result.lockViolations.map((v) => v.kind)).toEqual([
      "SET_NOT_NULL_SCANS",
    ]);
  });
});

describe("the LOCK-REVIEWED header", () => {
  const VALID =
    "-- LOCK-REVIEWED: issue=AL-2671 the table is empty until the production rebuild\n";

  it.each(FAILING_FORMS)(
    "lets a reviewed file through for %s",
    (_case, sql) => {
      expect(hasLockReviewedAnnotation(VALID + sql)).toBe(true);
      const { result } = verifyNew(VALID + sql);
      expect(result.lockViolations).toEqual([]);
      expect(result.ok).toBe(true);
    },
  );

  it.each([
    ["no reason", "-- LOCK-REVIEWED: issue=AL-2671\n"],
    [
      "no issue",
      "-- LOCK-REVIEWED: the table is empty until the production rebuild\n",
    ],
    [
      "an issue key of another form",
      "-- LOCK-REVIEWED: issue=2671 the table is empty\n",
    ],
    ["nothing", "-- LOCK-REVIEWED:\n"],
  ])("does not count a header with %s, and says so", (_case, header) => {
    for (const [, sql] of FAILING_FORMS) {
      expect(hasLockReviewedAnnotation(header + sql), sql).toBe(false);
      const { result, output } = verifyNew(header + sql);
      expect(result.ok, sql).toBe(false);
      expect(result.lockViolations.length, sql).toBeGreaterThan(0);
      expect(output, sql).toContain("LOCK-REVIEWED line does not count");
    }
  });

  it("counts only a header among the comments before the first statement", () => {
    const sql =
      "-- Adds a city index.\n" +
      VALID +
      "CREATE INDEX donors_city_idx ON public.donors (city);\n";
    expect(hasLockReviewedAnnotation(sql)).toBe(true);
    const late =
      "CREATE INDEX donors_city_idx ON public.donors (city);\n" + VALID;
    expect(hasLockReviewedAnnotation(late)).toBe(false);
    expect(verifyNew(late).output).toContain(
      "LOCK-REVIEWED line does not count",
    );
  });

  it("is not the expand-only exception, and neither header stands in for the other", () => {
    const expand =
      "-- EXPAND-EXCEPTION: rebuild the index issue=AL-2671\nCREATE INDEX donors_city_idx ON public.donors (city);\n";
    expect(verifyNew(expand).result.ok).toBe(false);
    const reviewed = VALID + "ALTER TABLE public.donors DROP COLUMN legacy;\n";
    const { result } = verifyNew(reviewed);
    expect(result.ok).toBe(false);
    expect(result.violations.map((v) => v.kind)).toEqual(["DROP_COLUMN"]);
    expect(result.lockViolations).toEqual([]);
  });
});

describe("the lock check in the migration lint", () => {
  it("fails a new migration and names the file, the line, the kind, the table and both ways out", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "migration-lock-cli-"));
    tempDirs.push(dir);
    const file = path.join(dir, "20270301010000_city_index.sql");
    writeFileSync(
      file,
      "-- Adds a city index.\nCREATE INDEX donors_city_idx ON public.donors (city);\n",
    );
    const cli = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, "scripts/verify/migration-expand-only.mjs"),
        "--files",
        file,
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain(
      `${file}:2 [INDEX_NOT_CONCURRENT] public.donors`,
    );
    expect(cli.stderr).toContain("CREATE INDEX CONCURRENTLY");
    expect(cli.stderr).toContain("DROP INDEX CONCURRENTLY IF EXISTS");
    expect(cli.stderr).toContain("-- LOCK-REVIEWED: issue=AL-#### <reason>");
    expect(cli.stderr).toContain('supabase/AGENTS.md, "Locks on large tables"');
  });

  it("judges only the new migrations and reports both checks' findings together", () => {
    const { result, output } = verifyNew(
      "BEGIN;\nALTER TABLE public.donors DROP COLUMN legacy;\nUPDATE public.donors SET status = 'x';\nCOMMIT;\n",
      {
        "20270201010000_old.sql":
          "CREATE INDEX donors_city_idx ON public.donors (city);\n",
      },
    );
    expect(result.ok).toBe(false);
    expect(result.checkedFiles).toBe(1);
    expect(result.violations.map((v) => [v.line, v.kind])).toEqual([
      [2, "DROP_COLUMN"],
    ]);
    expect(
      result.lockViolations.map((v) => [
        path.basename(v.file),
        v.line,
        v.kind,
        v.table,
      ]),
    ).toEqual([["20270301010000_new.sql", 3, "UPDATE_IN_MIGRATION", DONORS]]);
    expect(output).toContain("[DROP_COLUMN]");
    expect(output).toContain("[UPDATE_IN_MIGRATION] public.donors");
  });

  it("passes a new migration on the safe forms and says it checked it", () => {
    const logs: string[] = [];
    const { dir, paths } = migrationsRepo({
      "20270301010000_city_index.sql":
        "DROP INDEX CONCURRENTLY IF EXISTS public.donors_city_idx;\nCREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);\n",
    });
    const result = verifyMigrationExpandOnly({
      files: Object.values(paths),
      repoRoot: dir,
      log: (line: string) => logs.push(line),
      error: (line: string) => logs.push(line),
    });
    expect(result.ok).toBe(true);
    expect(result.lockViolations).toEqual([]);
    expect(logs.join("\n")).toContain("0 lock findings");
  });

  it("fails the existing concurrent-index migration's shape if it were new, which only age lets through", () => {
    const sql = execFileSync(
      "git",
      [
        "show",
        "HEAD:supabase/migrations/20260704140000_donor_matching_merge_candidates.sql",
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(findLockHazards(sql).map((f) => [f.line, f.kind])).toEqual([
      [13, "CONCURRENT_INDEX_NOT_ALONE"],
      [13, "CONCURRENT_INDEX_IF_NOT_EXISTS"],
      [16, "CONCURRENT_INDEX_NOT_ALONE"],
      [16, "CONCURRENT_INDEX_IF_NOT_EXISTS"],
    ]);
  });
});
