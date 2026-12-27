import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import type { Client as Database } from "pg";

import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import { ADMIN_URL, pidOf, role } from "../issue-2681/wp8a-rest2a-harness";

export type Org = Awaited<ReturnType<typeof oneEntityTenant>>;

export const TABLES = [
  "private.field_support_assignments",
  "private.field_accounts",
  "private.field_account_default_currencies",
] as const;

export const NAME = "Ana and Bo, Tirana";

export const creation = (entity: string, changes: JsonObject = {}) => ({
  legalEntityId: entity,
  label: NAME,
  currency: "usd",
  currencyVersion: 0,
  confirmCurrency: true,
  commandId: randomUUID(),
  ...changes,
});

export const creationArguments = (
  org: { tenant: string; entity: string },
  changes: JsonObject = {},
) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_label: NAME,
  p_currency: "usd",
  p_currency_version: 0,
  p_confirm_currency: true,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

export async function effectsOf(db: Database, tenants: string[]) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        `SELECT (SELECT count(*)::int FROM private.field_support_assignments WHERE tenant_id = ANY($1::uuid[])) AS assignments,
                (SELECT count(*)::int FROM private.field_accounts WHERE tenant_id = ANY($1::uuid[])) AS accounts,
                (SELECT count(*)::int FROM private.field_account_default_currencies WHERE tenant_id = ANY($1::uuid[])) AS currencies,
                (SELECT count(*)::int FROM public.audit_logs WHERE tenant_id = ANY($1::uuid[])) AS audits`,
        [tenants],
      )
    ).rows[0],
  );
}

export async function auditsOf(db: Database, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT user_id, action, resource_type, resource_id, details
           FROM public.audit_logs WHERE tenant_id = $1 ORDER BY action`,
        [tenant],
      )
    ).rows,
  );
}

export async function catalogOf(db: Database) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT 'function' AS kind, p.oid::regprocedure::text AS name,
                pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') || p.proowner::regrole::text
                  || coalesce(obj_description(p.oid, 'pg_proc'), '') AS text
           FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname IN ('public', 'private', 'tenant_guard', 'authz') AND p.prokind = 'f'
         UNION ALL
         SELECT 'table', c.oid::regclass::text,
                concat_ws('|', c.relowner::regrole::text, c.relacl::text, c.relrowsecurity, c.relforcerowsecurity,
                  obj_description(c.oid, 'pg_class'),
                  (SELECT string_agg(concat_ws(' ', a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull), ',' ORDER BY a.attnum)
                     FROM pg_attribute AS a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped))
           FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
          WHERE n.nspname = 'private' AND c.relkind = 'r'
         UNION ALL
         SELECT 'constraint', k.conrelid::regclass::text || '.' || k.conname, pg_get_constraintdef(k.oid)
           FROM pg_constraint AS k JOIN pg_namespace AS n ON n.oid = k.connamespace
          WHERE n.nspname = 'private'
         UNION ALL
         SELECT 'index', i.indexrelid::regclass::text, pg_get_indexdef(i.indexrelid)
           FROM pg_index AS i JOIN pg_class AS c ON c.oid = i.indrelid JOIN pg_namespace AS n ON n.oid = c.relnamespace
          WHERE n.nspname = 'private'
         UNION ALL
         SELECT 'trigger', t.tgrelid::regclass::text || '.' || t.tgname, pg_get_triggerdef(t.oid) || t.tgenabled::text
           FROM pg_trigger AS t JOIN pg_class AS c ON c.oid = t.tgrelid JOIN pg_namespace AS n ON n.oid = c.relnamespace
          WHERE n.nspname = 'private' AND NOT t.tgisinternal
         UNION ALL
         SELECT 'policy', p.schemaname || '.' || p.tablename || '.' || p.policyname,
                concat_ws('|', p.permissive, p.roles::text, p.cmd, p.qual, p.with_check)
           FROM pg_policies AS p WHERE p.schemaname = 'private'
         UNION ALL
         SELECT 'schema', n.nspname, n.nspacl::text FROM pg_namespace AS n
          WHERE n.nspname IN ('public', 'private', 'tenant_guard', 'authz')
          ORDER BY 1, 2`,
      )
    ).rows,
  );
}

export async function withTwoSessions(
  db: Database,
  run: (sessions: {
    org: Org;
    s1: Database;
    s2: Database;
    pid: number;
  }) => Promise<void>,
) {
  const s1 = new Client({ connectionString: ADMIN_URL });
  const s2 = new Client({ connectionString: ADMIN_URL });
  await Promise.all([s1.connect(), s2.connect()]);
  const org = await oneEntityTenant(db);

  try {
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({ org, s1, s2, pid: await pidOf(s2) });
  } finally {
    await Promise.all([s1.end(), s2.end()]);
    await removeTenantsAndLogins(db, {
      tenants: [org.tenant],
      users: [org.finance.user],
    });
  }
}
