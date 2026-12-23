import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";

import type pg from "pg";

export const OVERRIDES = {
  donations: { intake_format: "'legacy_header'" },
  funds: { fund_kind: "'other'" },
  crm_notes: { visibility: "'standard'", title: "'t'", body: "'b'" },
  support_tickets: {
    queue_id: "'donor_care'",
    channel: "'email'",
    priority: "'normal'",
    status: "'open'",
  },
  support_agents: { email: "'agent@example.org'" },
  support_saved_views: { scope: "'personal'", filter: "'{}'::jsonb" },
  posted_gift_entries: { entry_number: "1" },
} satisfies Record<string, Record<string, string>>;

export function requiredColumn(
  value: unknown,
  textValue: () => string,
): [string, string] {
  const column = readRow(value);
  const name = readText(column.name);
  const typ = readText(column.typ);
  const category = readText(column.cat);

  if (column.kind === "e") {
    return [name, `'${readText(column.label)}'::${typ}`];
  }

  if (typ === "uuid") {
    return [name, "gen_random_uuid()"];
  }

  if (category === "S") {
    return [name, textValue()];
  }

  if (category === "N") {
    return [name, "1"];
  }

  if (category === "B") {
    return [name, "false"];
  }

  if (category === "D") {
    return [name, "now()"];
  }

  return [
    name,
    typ === "jsonb" || typ === "json" || category === "A"
      ? `'{}'::${typ}`
      : "null",
  ];
}

export async function insertRow(
  db: pg.Client,
  table: string,
  given: Record<string, string>,
) {
  const cols = (
    await db.query(
      `select a.attname::text name, format_type(a.atttypid, a.atttypmod) typ, t.typtype::text kind,
              t.typcategory::text cat,
              (select e.enumlabel::text from pg_enum e where e.enumtypid = a.atttypid order by e.enumsortorder limit 1) label
         from pg_attribute a join pg_type t on t.oid = a.atttypid
        where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped
          and a.attnotnull and not a.atthasdef and a.attgenerated = '' and a.attidentity = ''`,
      [`public.${table}`],
    )
  ).rows;

  const values = {
    ...Object.fromEntries(
      cols.map((c: unknown) =>
        requiredColumn(c, () => `'acc2675b-${randomUUID()}'`),
      ),
    ),
    ...Object.entries(OVERRIDES).find(([name]) => name === table)?.[1],
    ...given,
  };

  const names = Object.keys(values);
  await db.query(
    `insert into public.${table} (${names.map((n) => `"${n}"`).join(", ")}) values (${Object.values(values).join(", ")})`,
  );
}

export async function removeTenants(
  db: pg.Client,
  tenants: string[],
  users: string[],
  { logins = true }: { logins?: boolean } = {},
) {
  await db.query("begin");

  try {
    await db.query("set local session_replication_role = replica");

    const tables = readRows(
      (
        await db.query(
          `select format('%I.%I', n.nspname, c.relname) t
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
           join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
          where c.relkind in ('r', 'p') and n.nspname in ('public', 'authz', 'private')`,
        )
      ).rows,
    );

    for (const table of tables) {
      const t = readText(table.t);
      await db.query(`delete from ${t} where tenant_id = any($1::uuid[])`, [
        tenants,
      ]);
    }

    for (const sql of [
      "delete from authz.platform_operators where user_id = any($1::uuid[])",
      "delete from authz.memberships where user_id = any($1::uuid[])",
      "delete from public.profiles where user_id = any($1::uuid[])",
      ...(logins ? ["delete from auth.users where id = any($1::uuid[])"] : []),
    ]) {
      await db.query(sql, [users]);
    }

    await db.query("delete from public.tenants where id = any($1::uuid[])", [
      tenants,
    ]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}
