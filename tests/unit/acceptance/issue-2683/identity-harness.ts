import { createHash, randomUUID } from "node:crypto";

import { expect } from "vitest";
import { z } from "zod";

import { readRowId } from "../issue-2681/postgres-result";
import {
  asCaller,
  attempt,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";

import type pg from "pg";
import type { Attempt, Side } from "../issue-2681/wp8a-rest1-harness";

export const answer = z.record(z.string(), z.unknown());

const answerRows = z.array(z.object({ r: z.unknown() }));

export const said = (result: Attempt) =>
  result.ok ? `succeeded: ${JSON.stringify(result.rows)}` : result.message;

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

export async function authServerColumns(db: pg.Client) {
  await role(db, null);
  await db.query(
    `ALTER TABLE auth.users
       ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
       ADD COLUMN IF NOT EXISTS banned_until timestamptz`,
  );
}

export async function login(db: pg.Client, email = uniqueEmail("login")) {
  await role(db, null);
  const id = randomUUID();
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [id, email],
  );
  await db.query(
    `UPDATE public.profiles
        SET first_name = 'Robin', last_name = 'Example', full_name = 'Robin Example',
            phone = '555-0100', email = $2
      WHERE user_id = $1`,
    [id, email],
  );

  return { id, email };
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

export async function connect(
  db: pg.Client,
  side: Side,
  party: string,
  user: string,
  as: "donor" | "missionary",
) {
  await role(db, null);
  await db.query(
    "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
    [side.tenant, user, party],
  );

  return await member(db, side, user, as);
}

export async function donor(
  db: pg.Client,
  side: Side,
  given: { user?: string; email?: string | null; name?: string } = {},
) {
  await role(db, null);
  const party = randomUUID();
  const name = given.name ?? "Robin Example";
  await db.query(
    `INSERT INTO public.parties (id, tenant_id, display_name, tags, party_kind, party_kind_source)
     VALUES ($1, $2, $3, ARRAY['choir'], 'person', 'staff')`,
    [party, side.tenant, name],
  );

  const { rows } = await db.query(
    `INSERT INTO public.donors
       (tenant_id, party_id, name, email, phone, location, notes, giving_preferences,
        stripe_customer_id, total_given, gift_count)
     VALUES ($1, $2, $3, $4, '555-0101', 'Springfield', 'Met at the fair', '{"likes": "wells"}',
             'cus_identity', 2500, 1)
     RETURNING id`,
    [
      side.tenant,
      party,
      name,
      given.email === undefined ? uniqueEmail("donor") : given.email,
    ],
  );

  const id = readRowId(rows[0]);

  const membership = given.user
    ? await connect(db, side, party, given.user, "donor")
    : null;

  return { party, donor: id, membership };
}

export async function sharesMailbox(
  db: pg.Client,
  side: Side,
  party: string,
  email: string,
) {
  await role(db, null);
  await db.query(
    "INSERT INTO public.crm_shared_mailboxes (tenant_id, party_id, email_normalized, identity) VALUES ($1, $2, $3, $4)",
    [side.tenant, party, email, randomUUID()],
  );
}

export async function setting(db: pg.Client) {
  const { A, B } = await seedTwoTenants(db);
  await authServerColumns(db);
  await db.query(
    "GRANT EXECUTE ON FUNCTION public.erase_person(uuid,uuid,uuid,text), tenant_guard.erase_person(uuid,uuid,uuid,text) TO authenticated",
  );

  return {
    A,
    B,
    admin: await staff(db, A, "admin"),
    adminB: await staff(db, B, "admin"),
  };
}

export type Admin = Awaited<ReturnType<typeof setting>>["admin"];

const ERASE = "SELECT public.erase_person($1, $2, $3, $4) AS r";

export const erase = async (
  db: pg.Client,
  admin: Admin,
  party: string,
  given: { key?: string; reason?: string | null } = {},
) =>
  await asCaller(db, admin, ERASE, [
    admin.tenant,
    party,
    given.key ?? randomUUID(),
    given.reason === undefined ? "They asked us to" : given.reason,
  ]);

export async function asServer(
  db: pg.Client,
  sql: string,
  params: unknown[] = [],
) {
  await role(db, "service_role");
  const result = await attempt(db, sql, params);
  await role(db, null);

  return result;
}

export async function authServerDeletes(db: pg.Client, user: string) {
  await role(db, null);
  await db.query(
    "UPDATE auth.users SET email = md5(id::text), deleted_at = now() WHERE id = $1",
    [user],
  );
}

export async function authServerBans(db: pg.Client, user: string) {
  await role(db, null);
  await db.query(
    "UPDATE auth.users SET banned_until = now() + interval '100 years' WHERE id = $1",
    [user],
  );
}

export async function donorLoginZone(db: pg.Client) {
  await role(db, null);
  await db.query(
    `INSERT INTO private.core_surface_hosts (surface, host, account_zone)
     VALUES ('donor_account', 'donor.identity.example.test', 'give.identity.example.test')
     ON CONFLICT (surface) DO UPDATE SET account_zone = excluded.account_zone`,
  );
}

export async function reserveLogin(db: pg.Client, side: Side, mailbox: string) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    side.tenant,
  ]);

  return String(
    await value(
      db,
      "login_address FROM private.reserve_donor_login($1::uuid, $2)",
      [side.tenant, mailbox],
    ),
  );
}

export const donorLogin = async (db: pg.Client, side: Side, mailbox: string) =>
  await login(db, await reserveLogin(db, side, mailbox));

const claimed = z.array(
  z.object({
    obligation_id: z.string(),
    kind: z.string(),
    user_id: z.string().nullable(),
    target: z.string().nullable(),
    lease: z.string(),
    attempt: z.number(),
  }),
);

export async function claim(
  db: pg.Client,
  kind: string,
  id: string | null = null,
) {
  const result = await asServer(
    db,
    "SELECT * FROM public.claim_identity_obligations(ARRAY[$1], 10, $2)",
    [kind, id],
  );

  expect(result.ok ? "" : result.message).toBe("");

  return claimed.parse(result.ok ? result.rows : []);
}

export const finish = async (
  db: pg.Client,
  work: { obligation_id: string; lease: string },
  error: string | null = null,
) =>
  answered(
    await asServer(
      db,
      "SELECT public.finish_identity_obligation($1, $2, $3) AS r",
      [work.obligation_id, work.lease, error],
    ),
  );

export async function session(db: pg.Client, user: string) {
  await role(db, null);
  const id = randomUUID();
  await db.query(
    "INSERT INTO auth.sessions (id, user_id, created_at) VALUES ($1, $2, clock_timestamp())",
    [id, user],
  );

  return id;
}

export async function asPerson(
  db: pg.Client,
  claims: { sub: string; session_id: string; aal?: string },
  sql: string,
  params: unknown[] = [],
) {
  await role(db, null);
  await db.query(
    `SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', '', true),
            set_config('app.current_tenant_id', '', true)`,
    [JSON.stringify({ role: "authenticated", ...claims })],
  );
  await role(db, "authenticated");
  const result = await attempt(db, sql, params);
  await role(db, null);
  await db.query("SELECT set_config('request.jwt.claims', '', true)");

  return result;
}

const sha = (code: string) => createHash("sha256").update(code).digest();

export const issueCode = async (
  db: pg.Client,
  user: string,
  sessionId: string,
  code: string,
) =>
  answer.parse(
    answered(
      await asServer(db, "SELECT public.issue_closure_code($1, $2, $3) AS r", [
        user,
        sessionId,
        sha(code),
      ]),
    ),
  );

export const proveCode = async (
  db: pg.Client,
  user: string,
  sessionId: string,
  code: string,
) =>
  answered(
    await asServer(db, "SELECT public.prove_closure_code($1, $2, $3) AS r", [
      user,
      sessionId,
      sha(code),
    ]),
  );

export const closeAccount = async (
  db: pg.Client,
  user: string,
  sessionId: string,
) =>
  await asServer(db, "SELECT public.close_account($1, $2) AS r", [
    user,
    sessionId,
  ]);
