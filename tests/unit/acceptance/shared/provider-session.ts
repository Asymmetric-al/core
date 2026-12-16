import {
  readBoolean,
  readColumn,
  readRows,
} from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";

import type pg from "pg";

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function prepareProviderSession(
  admin: pg.Client,
  user: string,
  tenant?: string,
) {
  const session = randomUUID();

  const result = await admin.query(
    `with provider as (
       insert into auth.sessions(id,user_id,created_at)
       select $1, id, clock_timestamp() from auth.users where id=$2 returning id
     ), staff as (
       insert into private.staff_sessions(session_id,last_seen_at)
       select id,clock_timestamp() from provider where exists (
         select from authz.memberships m join public.tenants t on t.id=m.tenant_id
         where m.user_id=$2 and m.tenant_id=$3 and m.role='staff' and m.is_active
           and m.revoked_at is null and t.status='active'
       ) returning session_id
     ), proof as (
       insert into private.staff_session_proofs(session_id,tenant_id,proved_at,method)
       select session_id,$3,clock_timestamp(),'password' from staff returning session_id
     ) select exists(select from proof) as recorded`,
    [session, user, tenant && uuid.test(tenant) ? tenant : null],
  );

  return {
    session,
    recorded: readBoolean(readColumn(result.rows[0], "recorded")),
  };
}

export async function createProviderSession(
  admin: pg.Client,
  userId: string,
  proofTenant?: string,
): Promise<string> {
  const { session, recorded } = await prepareProviderSession(
    admin,
    userId,
    proofTenant,
  );

  if (proofTenant && !recorded) {
    throw new Error("Could not prepare the proved staff session");
  }

  return session;
}

export async function fixtureSessionId(
  admin: pg.Client,
  role: string,
  userId?: string | null,
  proofTenant?: string,
) {
  const eligible =
    (role === "authenticated" || role === "tenant_guard") &&
    userId !== null &&
    userId !== undefined &&
    userId !== "" &&
    uuid.test(userId);

  return eligible
    ? (await prepareProviderSession(admin, userId, proofTenant)).session
    : undefined;
}

export async function proveOnlyProviderSession(
  admin: pg.Client,
  user: string,
  tenant: string,
) {
  const result = await admin.query(
    "select public.record_staff_proof($1,(select id from auth.sessions where user_id=$1),$2,'password') as recorded",
    [user, tenant],
  );

  if (readRows(result.rows)[0]?.recorded !== true) {
    throw new Error("Could not prove the fixture login");
  }
}
