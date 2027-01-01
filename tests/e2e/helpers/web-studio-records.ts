import { Client } from "pg";
import { z } from "zod";

export const DB_LIMITS = {
  connectionTimeoutMillis: 10_000,
  statement_timeout: 30_000,
  query_timeout: 30_000,
};

async function readRows(statement: string, parameter: string) {
  const connectionString =
    process.env.PAYLOAD_DATABASE_URI || process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("Expected the Web Studio fixture database");
  }

  const client = new Client({ connectionString, ...DB_LIMITS });

  try {
    await client.connect();
    const result = await client.query(statement, [parameter]);

    return z.array(z.unknown()).parse(result.rows);
  } finally {
    await client.end();
  }
}

export async function storedNavigation(id: string) {
  const rows = await readRows(
    "select label, updated_at from cms.navigation where id = $1",
    id,
  );

  const document = z
    .object({ label: z.string(), updated_at: z.date() })
    .parse(rows[0]);

  return {
    label: document.label,
    updatedAt: document.updated_at.toISOString(),
  };
}

export async function storedMenuItems(id: string) {
  const rows = await readRows(
    "select id, label, page_id as page from cms.navigation_items where _parent_id = $1 order by _order",
    id,
  );

  return z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        page: z.guid().nullable(),
      }),
    )
    .parse(rows);
}

export async function firstPageVersion(id: string) {
  const rows = await readRows(
    "select id from cms._pages_v where parent_id = $1 order by created_at, id limit 1",
    id,
  );

  return z.object({ id: z.string() }).parse(rows[0]).id;
}

export async function preferencesContaining(stamp: string) {
  const rows = await readRows(
    "select key, value from cms.payload_preferences where strpos(value::text, $1) > 0",
    stamp,
  );

  return z
    .array(z.object({ key: z.string().nullable(), value: z.unknown() }))
    .parse(rows);
}
