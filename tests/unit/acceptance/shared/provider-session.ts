import { randomUUID } from "node:crypto";

import type pg from "pg";

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function prepareProviderSession(
  admin: pg.Client,
  user: string,
  tenant?: string,
) {
  const session = randomUUID();
  // Set up the test's session before switching role. A command's concurrency
  // tests must acquire their own membership locks, after both callers are ready.
  const result = await admin.query<{ recorded: boolean }>(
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
  return { session, recorded: result.rows[0]!.recorded };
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
  if (proofTenant && !recorded)
    throw Error("Could not prepare the proved staff session");
  return session;
}

/** Keep anonymous, service and intentionally missing callers as the fixture supplied them. */
export async function fixtureSessionId(
  admin: pg.Client,
  role: string,
  userId?: string | null,
  proofTenant?: string,
) {
  // Some suites call the human preamble under its invoker role with the person's subject.
  if (
    (role !== "authenticated" && role !== "tenant_guard") ||
    !userId ||
    !uuid.test(userId)
  )
    return undefined;
  return (await prepareProviderSession(admin, userId, proofTenant)).session;
}

/** These provider-backed fixtures create one real sign-in per account. */
export async function proveOnlyProviderSession(
  admin: pg.Client,
  user: string,
  tenant: string,
) {
  const result = await admin.query<{ recorded: boolean }>(
    "select public.record_staff_proof($1,(select id from auth.sessions where user_id=$1),$2,'password') as recorded",
    [user, tenant],
  );
  if (!result.rows[0]?.recorded)
    throw Error("Could not prove the fixture login");
}
