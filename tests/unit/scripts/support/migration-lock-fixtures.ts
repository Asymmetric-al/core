import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import { findLockHazards } from "../../../../scripts/lib/migration-locks.mjs";
import { verifyMigrationExpandOnly } from "../../../../scripts/verify/migration-expand-only.mjs";

export const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
export const tempDirs: string[] = [];

export function removeTempDirs() {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function migrationsRepo(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "migration-lock-check-"));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, "supabase", "migrations"), { recursive: true });
  const paths: Record<string, string> = {};

  for (const [name, sql] of Object.entries(files)) {
    paths[name] = path.join(dir, "supabase", "migrations", name);
    writeFileSync(paths[name], sql, "utf-8");
  }

  return { dir, paths };
}

export function verifyNew(sql: string, earlier: Record<string, string> = {}) {
  const name = "20270301010000_new.sql";
  const { dir, paths } = migrationsRepo({ ...earlier, [name]: sql });
  const errors: string[] = [];

  const result = verifyMigrationExpandOnly({
    files: [z.string().parse(paths[name])],
    repoRoot: dir,
    log: () => undefined,
    error: (line: string) => {
      errors.push(line);
    },
  });

  return { result, output: errors.join("\n") };
}

const lockFindings = z.array(
  z.object({
    kind: z.string(),
    table: z.string().nullish(),
  }),
);

export const kinds = (sql: string) =>
  lockFindings
    .parse(findLockHazards(sql))
    .map((finding) => [finding.kind, finding.table]);

export const DONORS = "public.donors";

export const FAILING_FORMS: [string, string, string, number?][] = [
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
    "a foreign key from another table to it, validated in place",
    "ALTER TABLE public.funds ADD CONSTRAINT funds_donor_fk FOREIGN KEY (donor_id) REFERENCES public.donors (id);",
    "CONSTRAINT_VALIDATES_IN_PLACE",
  ],
  [
    "a new column on another table with a default and an inline foreign key to it",
    "ALTER TABLE public.funds ADD COLUMN donor_id uuid DEFAULT '00000000-0000-0000-0000-000000000001' REFERENCES public.donors (id);",
    "CONSTRAINT_VALIDATES_IN_PLACE",
  ],
  [
    "a new column with an inline unique constraint",
    "ALTER TABLE public.donors ADD COLUMN code text UNIQUE;",
    "CONSTRAINT_BUILDS_INDEX",
  ],
  ["LOCK TABLE", "LOCK TABLE public.donors IN SHARE MODE;", "LOCK_TABLE"],
  [
    "LOCK without TABLE, in the default mode",
    "LOCK public.donors;",
    "LOCK_TABLE",
  ],
  [
    "LOCK TABLE in a DO block",
    "DO $$\nBEGIN\n  LOCK TABLE public.donors IN SHARE ROW EXCLUSIVE MODE;\nEND\n$$;",
    "LOCK_TABLE",
  ],
  ["REINDEX TABLE", "REINDEX TABLE public.donors;", "REINDEX_NOT_CONCURRENT"],
  [
    "REINDEX TABLE with options",
    "REINDEX (VERBOSE) TABLE public.donors;",
    "REINDEX_NOT_CONCURRENT",
  ],
  [
    "REINDEX TABLE in a DO block",
    "DO $$ BEGIN REINDEX TABLE public.donors; END $$;",
    "REINDEX_NOT_CONCURRENT",
  ],
  [
    "CLUSTER",
    "CLUSTER public.donors USING donors_pkey;",
    "CLUSTER_REWRITES_TABLE",
  ],
  [
    "CLUSTER with no index named",
    "CLUSTER VERBOSE public.donors;",
    "CLUSTER_REWRITES_TABLE",
  ],
  ["VACUUM FULL", "VACUUM FULL public.donors;", "VACUUM_FULL_REWRITES_TABLE"],
  [
    "VACUUM with the FULL option",
    "VACUUM (FULL, ANALYZE) public.donors (city);",
    "VACUUM_FULL_REWRITES_TABLE",
  ],
  [
    "SET UNLOGGED",
    "ALTER TABLE public.donors SET UNLOGGED;",
    "PERSISTENCE_REWRITES_TABLE",
  ],
  [
    "SET LOGGED",
    "ALTER TABLE IF EXISTS public.donors SET LOGGED;",
    "PERSISTENCE_REWRITES_TABLE",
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
    "an INSERT from a query",
    "INSERT INTO public.donors (id, status) SELECT id, 'active' FROM public.funds;",
    "INSERT_IN_MIGRATION",
  ],
  [
    "an INSERT that updates on conflict",
    "INSERT INTO public.donors (id, status) VALUES ('00000000-0000-0000-0000-000000000001', 'active') ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;",
    "INSERT_IN_MIGRATION",
  ],
  [
    "an INSERT from a query in a common table expression",
    "WITH moved AS (INSERT INTO public.donors (id) SELECT id FROM public.funds RETURNING id) SELECT count(*) FROM moved;",
    "INSERT_IN_MIGRATION",
  ],
  [
    "an INSERT from a query in a DO block",
    "DO $$\nBEGIN\n  INSERT INTO public.donors (id) SELECT id FROM public.funds;\nEND\n$$;",
    "INSERT_IN_MIGRATION",
  ],
  [
    "a function the same file defines and calls, whose body updates it",
    "CREATE FUNCTION public.backfill_donor_status() RETURNS void LANGUAGE sql AS $f$\n  UPDATE public.donors SET status = 'active' WHERE status IS NULL\n$f$;\nSELECT public.backfill_donor_status();",
    "UPDATE_IN_MIGRATION",
  ],
  [
    "a procedure the same file defines and calls, whose body deletes from it",
    "CREATE PROCEDURE public.prune_archived() LANGUAGE plpgsql AS $p$\nBEGIN\n  DELETE FROM public.donors WHERE archived;\nEND\n$p$;\nCALL public.prune_archived();",
    "DELETE_IN_MIGRATION",
  ],
  [
    "a function the same file defines and performs in a DO block",
    "CREATE FUNCTION private.touch_status(p uuid) RETURNS void LANGUAGE plpgsql AS $f$\nBEGIN\n  UPDATE public.donors SET status = 'x' WHERE id = p;\nEND\n$f$;\nDO $$\nBEGIN\n  PERFORM private.touch_status(f.id) FROM public.funds AS f;\nEND\n$$;",
    "UPDATE_IN_MIGRATION",
  ],
  [
    "a DO block whose dynamic statement names it",
    "DO $$\nBEGIN\n  EXECUTE 'UPDATE public.donors SET status = ''active''';\nEND\n$$;",
    "DYNAMIC_SQL_NAMES_LARGE_TABLE",
  ],
  [
    "a DO block whose dynamic statement is a dollar-quoted body",
    "DO $do$\nBEGIN\n  EXECUTE $q$CREATE INDEX donors_city_idx ON public.donors (city)$q$;\nEND\n$do$;",
    "DYNAMIC_SQL_NAMES_LARGE_TABLE",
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
    2,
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
