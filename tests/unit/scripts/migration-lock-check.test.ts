import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import {
  LARGE_TABLES,
  findLockHazards,
} from "../../../scripts/lib/migration-locks.mjs";
import {
  DONORS,
  FAILING_FORMS,
  kinds,
  repoRoot,
} from "./support/migration-lock-fixtures";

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

describe("a foreign key validated in place, judged on both tables", () => {
  const CVIP = "CONSTRAINT_VALIDATES_IN_PLACE";

  it("reports the child and the parent when both are listed", () => {
    expect(
      kinds(
        "ALTER TABLE public.donations ADD CONSTRAINT donations_donor_fk FOREIGN KEY (donor_id) REFERENCES public.donors (id);",
      ),
    ).toEqual([
      [CVIP, "public.donations"],
      [CVIP, DONORS],
    ]);
  });

  it("reports a key from a listed table to itself once", () => {
    expect(
      kinds(
        "ALTER TABLE public.donors ADD CONSTRAINT donors_merged_into_fk FOREIGN KEY (merged_into) REFERENCES public.donors (id);",
      ),
    ).toEqual([[CVIP, DONORS]]);
  });

  it.each([
    ["unqualified", "REFERENCES donors(id)"],
    ["quoted", 'REFERENCES "public"."donors" (id)'],
    ["with a match clause", "REFERENCES public.donors (id) MATCH FULL"],
    ["with no column list", "REFERENCES public.donors ON DELETE CASCADE"],
  ])("names the parent when it is written %s", (_case, references) => {
    expect(
      kinds(
        `ALTER TABLE public.funds ADD CONSTRAINT funds_donor_fk FOREIGN KEY (donor_id) ${references};`,
      ),
    ).toEqual([[CVIP, DONORS]]);
  });

  it("reports the parent of a key added in a DO block", () => {
    expect(
      kinds(
        "DO $$\nBEGIN\n  ALTER TABLE public.funds ADD CONSTRAINT funds_donor_fk FOREIGN KEY (donor_id) REFERENCES public.donors (id);\nEND\n$$;",
      ),
    ).toEqual([[CVIP, DONORS]]);
  });

  it.each([
    [
      "added NOT VALID",
      "ALTER TABLE public.funds ADD CONSTRAINT funds_donor_fk FOREIGN KEY (donor_id) REFERENCES public.donors (id) NOT VALID;",
    ],
    [
      "validated later, which does not block the parent's writes",
      "ALTER TABLE public.funds VALIDATE CONSTRAINT funds_donor_fk;",
    ],
    [
      "on a table the same file creates",
      "CREATE TABLE public.donor_notes (id uuid, donor_id uuid);\nALTER TABLE public.donor_notes ADD CONSTRAINT donor_notes_donor_fk FOREIGN KEY (donor_id) REFERENCES public.donors (id);",
    ],
    [
      "inline in a new column with no default, which PostgreSQL does not validate",
      "ALTER TABLE public.funds ADD COLUMN donor_id uuid REFERENCES public.donors (id);",
    ],
    [
      "inline in CREATE TABLE",
      "CREATE TABLE public.donor_notes (id uuid, donor_id uuid REFERENCES public.donors (id));",
    ],
  ])("passes a key to a listed table %s", (_case, sql) => {
    expect(kinds(sql)).toEqual([]);
  });
});

describe("statements that lock or rewrite a listed table outright", () => {
  it("reports each listed table a LOCK names, and only those", () => {
    expect(
      kinds(
        "LOCK TABLE public.funds, ONLY public.donors *, posted_gifts IN EXCLUSIVE MODE NOWAIT;",
      ),
    ).toEqual([
      ["LOCK_TABLE", DONORS],
      ["LOCK_TABLE", "public.posted_gifts"],
    ]);
  });

  it.each([
    "REINDEX TABLE CONCURRENTLY public.donors;",
    "REINDEX (CONCURRENTLY) TABLE public.donors;",
    "REINDEX (VERBOSE, CONCURRENTLY true) TABLE public.donors;",
    "REINDEX INDEX CONCURRENTLY public.donors_city_idx;",
    "REINDEX SYSTEM;",
    "REINDEX SCHEMA reporting;",
    "VACUUM public.donors;",
    "VACUUM ANALYZE public.donors;",
    "VACUUM (FULL false, ANALYZE) public.donors;",
    "ANALYZE public.donors;",
  ])("passes %s, which does not block writes", (sql) => {
    expect(kinds(sql)).toEqual([]);
  });

  it("judges REINDEX INDEX on the table the same file built the index on", () => {
    expect(
      kinds(
        "CREATE INDEX donors_city_idx ON public.donors (city);\nREINDEX INDEX donors_city_idx;",
      ),
    ).toEqual([
      ["INDEX_NOT_CONCURRENT", DONORS],
      ["REINDEX_NOT_CONCURRENT", DONORS],
    ]);
    expect(
      kinds(
        "CREATE INDEX funds_name_idx ON public.funds (name);\nREINDEX INDEX public.funds_name_idx;",
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "REINDEX INDEX public.donors_city_idx;",
      "index public.donors_city_idx, whose table the file does not name",
    ],
    [
      "REINDEX INDEX funds_name_idx;",
      "index public.funds_name_idx, whose table the file does not name",
    ],
    ["REINDEX SCHEMA public;", "every listed table in schema public"],
    ["REINDEX DATABASE;", "every listed table in the database"],
    ["VACUUM FULL;", "every listed table in the database"],
    ["CLUSTER;", "every table clustered before"],
  ])("fails %s, whose tables the file does not name, closed", (sql, target) => {
    expect(findLockHazards(sql).map((f) => f.table)).toEqual([target]);
  });

  it("judges ALTER COLUMN ... TYPE, which the expand-only exception alone no longer lets through", () => {
    const sql =
      "ALTER TABLE public.donors ALTER COLUMN total_given TYPE numeric(14,2);\n";
    expect(kinds(sql)).toEqual([["COLUMN_TYPE_REWRITES_TABLE", DONORS]]);
    expect(
      kinds(sql.replace("TYPE", "SET DATA TYPE").replace("COLUMN ", "")),
    ).toEqual([["COLUMN_TYPE_REWRITES_TABLE", DONORS]]);
    expect(kinds(sql.replace("public.donors", "public.funds"))).toEqual([]);
    expect(
      kinds(
        "CREATE TABLE public.donors (id uuid, total_given bigint);\n" + sql,
      ),
    ).toEqual([]);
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
