import type pg from "pg";
import {
  readInteger,
  readRow,
  readRows,
  readText,
  readBoolean,
} from "./postgres-result";

const TENANT_SCHEMAS = [
  "public",
  "private",
  "authz",
  "platform",
  "tenant_guard",
];

export async function tenantTables(db: pg.Client) {
  return (
    await db.query(
      `SELECT pg_catalog.format('%I.%I', n.nspname, c.relname) AS name
         FROM pg_catalog.pg_class AS c
         JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p')
          AND NOT c.relispartition
          AND n.nspname = ANY($1::text[])
          AND EXISTS (
                SELECT 1 FROM pg_catalog.pg_attribute AS a
                 WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
              )
        ORDER BY 1`,
      [TENANT_SCHEMAS],
    )
  ).rows.map((row: { name: string }) => row.name);
}

export async function postingPathTables(db: pg.Client) {
  return (
    await db.query(
      `WITH writers AS (
         SELECT p.prosrc
           FROM pg_catalog.pg_proc AS p
           JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname IN ('public', 'private', 'tenant_guard')
            AND p.prosrc ~* '(insert\\s+into|update|delete\\s+from)\\s+(public|private)\\.posted_'
       )
       SELECT DISTINCT pg_catalog.format('%I.%I', pg_catalog.lower(m[1]), pg_catalog.lower(m[2])) AS name
         FROM writers,
              pg_catalog.regexp_matches(
                writers.prosrc,
                '(?:insert\\s+into|update|delete\\s+from)\\s+(public|private)\\.([a-z_0-9]+)',
                'gi'
              ) AS m
        ORDER BY 1`,
    )
  ).rows.map((row: { name: string }) => row.name);
}

export async function removeTenantsAndLogins(
  db: pg.Client,
  { tenants, users }: { tenants: string[]; users: string[] },
) {
  await db.query("BEGIN");

  try {
    await db.query("RESET ROLE");

    if (tenants.length > 0) {
      const tables = await tenantTables(db);

      const guards = readRows(
        (
          await db.query(
            `SELECT pg_catalog.format('%I.%I', n.nspname, c.relname) AS tbl,
                  pg_catalog.quote_ident(t.tgname) AS trigger
             FROM pg_catalog.pg_trigger AS t
             JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
             JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
            WHERE NOT t.tgisinternal
              AND t.tgenabled = 'A'
              AND (t.tgtype & 8) <> 0
              AND pg_catalog.format('%I.%I', n.nspname, c.relname) = ANY($1::text[])`,
            [tables],
          )
        ).rows,
      ).map(({ tbl, trigger }) => ({
        tbl: readText(tbl),
        trigger: readText(trigger),
      }));

      await db.query("SET LOCAL session_replication_role = replica");

      for (const g of guards) {
        await db.query(`ALTER TABLE ${g.tbl} DISABLE TRIGGER ${g.trigger}`);
      }

      for (const table of tables) {
        await db.query(
          `DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`,
          [tenants],
        );
      }

      const storage = readRow(
        (
          await db.query(
            "SELECT to_regclass('storage.objects') IS NOT NULL AS present",
          )
        ).rows[0],
      );

      if (readBoolean(storage.present)) {
        await db.query(
          "DELETE FROM storage.objects WHERE pg_catalog.split_part(name, '/', 1) = ANY($1::text[])",
          [tenants],
        );
      }

      await db.query("DELETE FROM public.tenants WHERE id = ANY($1::uuid[])", [
        tenants,
      ]);

      for (const g of guards) {
        await db.query(
          `ALTER TABLE ${g.tbl} ENABLE ALWAYS TRIGGER ${g.trigger}`,
        );
      }

      await db.query("SET LOCAL session_replication_role = origin");
    }

    if (users.length > 0) {
      await db.query(
        "DELETE FROM authz.platform_operators WHERE user_id = ANY($1::uuid[])",
        [users],
      );
      await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
        users,
      ]);
    }

    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function leftovers(
  db: pg.Client,
  { tenants, users }: { tenants: string[]; users: string[] },
) {
  const counts: Record<string, number> = {};

  for (const table of [...(await tenantTables(db)), "public.tenants"]) {
    const n = readInteger(
      readRow(
        (
          await db.query(
            `SELECT count(*)::int AS n FROM ${table} WHERE ${table === "public.tenants" ? "id" : "tenant_id"} = ANY($1::uuid[])`,
            [tenants],
          )
        ).rows[0],
      ).n,
    );

    if (n > 0) {
      counts[table] = n;
    }
  }

  const objects = readInteger(
    readRow(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM storage.objects WHERE pg_catalog.split_part(name, '/', 1) = ANY($1::text[])",
          [tenants],
        )
      ).rows[0],
    ).n,
  );

  if (objects > 0) {
    counts["storage.objects"] = objects;
  }

  const logins = readInteger(
    readRow(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM auth.users WHERE id = ANY($1::uuid[])",
          [users],
        )
      ).rows[0],
    ).n,
  );

  if (logins > 0) {
    counts["auth.users"] = logins;
  }

  return counts;
}
