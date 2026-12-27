import type { Client } from "pg";

import {
  readColumn,
  readInteger,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const PLATFORM_SCHEMAS = [
  "pg_catalog",
  "information_schema",
  "auth",
  "storage",
  "realtime",
  "extensions",
  "vault",
  "graphql",
  "graphql_public",
  "net",
  "supabase_functions",
  "supabase_migrations",
];

const BATCH = 100;

export async function foreignKeyOrphans(db: Client) {
  const checks = readRows(
    (
      await db.query(
        `SELECT pg_catalog.format(
                  'SELECT %L AS key, pg_catalog.count(*)::int AS rows FROM %s AS child
                    WHERE %s AND NOT EXISTS (SELECT 1 FROM %s AS parent WHERE %s)',
                  pg_catalog.format('%s.%I', c.conrelid::regclass, c.conname),
                  c.conrelid::regclass, k.present, c.confrelid::regclass, k.matched
                ) AS sql
           FROM pg_catalog.pg_constraint AS c
           JOIN pg_catalog.pg_namespace AS n ON n.oid = c.connamespace
           CROSS JOIN LATERAL (
             SELECT pg_catalog.string_agg(pg_catalog.format('child.%I IS NOT NULL', a.attname), ' AND ') AS present,
                    pg_catalog.string_agg(pg_catalog.format('parent.%I = child.%I', b.attname, a.attname), ' AND ') AS matched
               FROM unnest(c.conkey, c.confkey) AS pair(child, parent)
               JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.conrelid AND a.attnum = pair.child
               JOIN pg_catalog.pg_attribute AS b ON b.attrelid = c.confrelid AND b.attnum = pair.parent
           ) AS k
          WHERE c.contype = 'f' AND c.convalidated AND NOT (n.nspname = ANY($1::text[]))
          ORDER BY c.oid`,
        [PLATFORM_SCHEMAS],
      )
    ).rows,
  ).map((row) => readText(readColumn(row, "sql")));

  const orphans: { key: string; rows: number }[] = [];

  for (let from = 0; from < checks.length; from += BATCH) {
    const { rows } = await db.query(
      `SELECT * FROM (${checks.slice(from, from + BATCH).join(" UNION ALL ")}) AS checked WHERE rows > 0`,
    );

    orphans.push(
      ...readRows(rows).map((row) => ({
        key: readText(readColumn(row, "key")),
        rows: readInteger(readColumn(row, "rows")),
      })),
    );
  }

  return { checked: checks.length, orphans };
}
