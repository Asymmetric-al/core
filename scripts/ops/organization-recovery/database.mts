import { Client } from "pg";
import { z } from "zod";

const tableSchema = z.object({
  name: z.string(),
  owner: z.string(),
  key: z.array(z.string()),
  columns: z.array(z.string()),
});

export type Table = z.infer<typeof tableSchema>;

const TABLES = `
  SELECT format('%I.%I', n.nspname, c.relname) AS name,
         CASE WHEN c.oid = 'public.tenants'::regclass THEN 'id' ELSE 'tenant_id' END AS owner,
         coalesce((SELECT array_agg(quote_ident(k.attname) ORDER BY k.attnum)
                     FROM pg_index AS i
                     JOIN pg_attribute AS k ON k.attrelid = i.indrelid AND k.attnum = ANY (i.indkey)
                    WHERE i.indrelid = c.oid AND i.indisprimary), '{}') AS key,
         array_agg(quote_ident(a.attname) ORDER BY a.attnum) FILTER (WHERE a.attgenerated = '') AS columns
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
     AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
     AND c.oid IS DISTINCT FROM to_regclass('private.check_in_drafts')
     AND c.oid IS DISTINCT FROM to_regclass('private.check_in_draft_operations')
   GROUP BY c.oid, n.nspname, c.relname
  HAVING c.oid = 'public.tenants'::regclass
      OR bool_or(a.attname = 'tenant_id' AND a.atttypid = 'uuid'::regtype)
   ORDER BY 1`;

export async function connectDatabase(databaseUrl: string) {
  const db = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10_000,
    application_name: "organization-recovery",
  });

  db.on("error", () => undefined);
  await db.connect();

  async function rows<T>(
    row: z.ZodType<T>,
    sql: string,
    values: unknown[] = [],
  ) {
    const answer = await db.query(sql, values);

    return z.array(row).parse(answer.rows);
  }

  async function inTransaction<T>(
    mode: "READ ONLY" | "READ WRITE",
    work: () => Promise<T>,
    end: "COMMIT" | "ROLLBACK" = "COMMIT",
  ) {
    await db.query(
      mode === "READ ONLY"
        ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
        : "BEGIN",
    );

    try {
      await db.query(
        `SET LOCAL lock_timeout = '10s'; SET LOCAL timezone = 'UTC';
         SET LOCAL datestyle = 'ISO'; SET LOCAL intervalstyle = 'postgres';
         SET LOCAL bytea_output = 'hex'; SET LOCAL extra_float_digits = 1`,
      );

      const result = await work();
      await db.query(end);

      return result;
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  const [session] = await rows(
    z.object({ sees_all: z.boolean(), database: z.string() }),
    `SELECT rolsuper OR rolbypassrls AS sees_all,
            extract(epoch FROM pg_postmaster_start_time()) || ' ' || current_database() AS database
       FROM pg_roles WHERE rolname = current_user`,
  );

  if (!session?.sees_all) {
    await db.end();
    throw new Error("The database login can't read every record.");
  }

  return {
    rows,
    inTransaction,
    database: session.database,
    tables: () => rows(tableSchema, TABLES),
    close: () => db.end(),
  };
}

export type Database = Awaited<ReturnType<typeof connectDatabase>>;
