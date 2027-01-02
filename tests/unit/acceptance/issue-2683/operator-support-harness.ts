import { randomUUID } from "node:crypto";

import { expect } from "vitest";
import { z } from "zod";

import { readRowId } from "../issue-2681/postgres-result";
import {
  attempt,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
import { fixtureSessionId } from "../shared/provider-session";

import type pg from "pg";
import type { Attempt, Side, Staff } from "../issue-2681/wp8a-rest1-harness";

const answerRows = z.array(z.object({ r: z.unknown() }));

export function answered(result: Attempt) {
  expect(result.ok ? "" : result.message).toBe("");

  return answerRows.parse(result.ok ? result.rows : [])[0]?.r;
}

export async function value(
  db: pg.Client,
  expression: string,
  params: unknown[] = [],
) {
  await role(db, null);
  const { rows } = await db.query(`SELECT (SELECT ${expression}) AS r`, params);

  return answerRows.parse(rows)[0]?.r;
}

export async function login(db: pg.Client) {
  await role(db, null);
  const id = randomUUID();
  const email = uniqueEmail("login");
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [id, email],
  );
  await db.query(
    `UPDATE public.profiles
        SET first_name = 'Robin', last_name = 'Example', full_name = 'Robin Example', email = $2
      WHERE user_id = $1`,
    [id, email],
  );

  return { id };
}

export async function member(
  db: pg.Client,
  side: Side,
  user: string,
  as: "donor" | "missionary" | "admin",
) {
  await role(db, null);

  const { rows } = await db.query(
    `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
     VALUES ($1, $2, $3::authz.membership_role, $4::authz.staff_role, true, $5) RETURNING id`,
    [
      user,
      side.tenant,
      as === "admin" ? "staff" : as,
      as === "admin" ? "finance" : null,
      as === "admin",
    ],
  );

  return readRowId(rows[0]);
}

export async function setting(db: pg.Client) {
  const { A, B } = await seedTwoTenants(db);

  return {
    A,
    B,
    admin: await staff(db, A, "admin"),
    adminB: await staff(db, B, "admin"),
  };
}

export const ALLOWLIST = [
  "contribution_approval_policies",
  "contribution_receipt_delivery_policies",
  "email_send_logs",
  "field_policies",
  "funds",
  "giving_source_codes",
  "legal_entities",
  "posted_gifts",
];

export const grant = z.object({
  grant_id: z.string(),
  tenant_id: z.string(),
  operator_id: z.string(),
  reason: z.string(),
  opened_at: z.string(),
  expires_at: z.string(),
});

export async function operator(db: pg.Client) {
  const { id } = await login(db);
  await db.query(
    `INSERT INTO authz.platform_operators (user_id, added_by, reason)
     VALUES ($1, 'fixture', 'fixture')`,
    [id],
  );

  return id;
}

export interface Selected {
  tenant: string;
  assignment?: string;
}

export async function asUser(
  db: pg.Client,
  user: string,
  sql: string,
  params: unknown[] = [],
  given: { aal?: string; selected?: Selected } = {},
): Promise<Attempt> {
  await role(db, null);

  const session = await fixtureSessionId(
    db,
    "authenticated",
    user,
    given.selected?.tenant,
  );

  const headers = given.selected
    ? {
        "x-asym-tenant": given.selected.tenant,
        "x-asym-assignment": given.selected.assignment,
      }
    : {};

  await db.query(
    `SELECT set_config('request.jwt.claims', $1, true),
            set_config('request.headers', $2, true),
            set_config('app.current_tenant_id', '', true)`,
    [
      JSON.stringify({
        sub: user,
        role: "authenticated",
        session_id: session,
        aal: given.aal ?? "aal2",
      }),
      JSON.stringify(headers),
    ],
  );
  await role(db, "authenticated");
  const result = await attempt(db, sql, params);
  await role(db, null);
  await db.query(
    "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
  );

  return result;
}

export const asAdmin = (who: Staff) => ({
  selected: { tenant: who.tenant, assignment: who.assignment },
});

export const endAsAdmin = async (
  db: pg.Client,
  who: Staff,
  id: string,
  tenant = who.tenant,
) =>
  await asUser(
    db,
    who.user,
    "SELECT public.end_tenant_support_access($1, $2) AS r",
    [tenant, id],
    asAdmin(who),
  );

export const tryOpen = async (
  db: pg.Client,
  user: string,
  tenant: string,
  given: { reason?: string | null; minutes?: number | null; aal?: string } = {},
) =>
  await asUser(
    db,
    user,
    given.minutes === undefined
      ? "SELECT public.open_support_access($1, $2) AS r"
      : "SELECT public.open_support_access($1, $2, $3) AS r",
    [
      tenant,
      given.reason === undefined ? "Receipts are not arriving" : given.reason,
      ...(given.minutes === undefined ? [] : [given.minutes]),
    ],
    { aal: given.aal },
  );

export const open = async (...args: Parameters<typeof tryOpen>) =>
  grant.parse(answered(await tryOpen(...args)));

export const end = async (
  db: pg.Client,
  user: string,
  id: string,
  aal?: string,
) =>
  await asUser(db, user, "SELECT public.end_support_access($1) AS r", [id], {
    aal,
  });

export async function expire(db: pg.Client, id: string) {
  await role(db, null);
  await db.query(
    `UPDATE authz.support_grants
        SET opened_at = opened_at - interval '2 hours',
            expires_at = expires_at - interval '2 hours'
      WHERE id = $1`,
    [id],
  );
}

export const auditOf = async (db: pg.Client, id: string) =>
  await value(
    db,
    `jsonb_agg(jsonb_build_object('action', a.action, 'tenant', a.tenant_id, 'user', a.user_id,
                                  'reason', a.details ->> 'reason') ORDER BY a.action DESC)
       FROM public.audit_logs AS a WHERE a.resource_type = 'support_grant' AND a.resource_id = $1`,
    [id],
  );

export async function readableTables(db: pg.Client) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT c.relname AS name,
            bool_or(a.attname = 'tenant_id') AS of_tenant
       FROM pg_class AS c
       JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
        AND has_any_column_privilege('authenticated', c.oid, 'SELECT')
      GROUP BY c.relname ORDER BY c.relname`,
  );

  return z
    .array(z.object({ name: z.string(), of_tenant: z.boolean() }))
    .parse(rows);
}

export const missing = () => randomUUID();
