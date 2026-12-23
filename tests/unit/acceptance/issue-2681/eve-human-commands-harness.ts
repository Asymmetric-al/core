import { readFailure } from "./wp8a-rest1-harness";
import { randomUUID } from "node:crypto";

import { fixtureSessionId } from "../shared/provider-session";

import type pg from "pg";
import { readRowId, readRows } from "./postgres-result";

export { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

export type Answer = {
  ok: boolean;
  rows: ReturnType<typeof readRows>;
  code?: string;
  message?: string;
};

export type Caller = {
  user: string;
  tenant: string;
  assignment: string | null;
  aal?: "aal1" | "aal2";
};

export type CallerKind = "admin" | "staff" | "donor" | "missionary";

export async function inTx<T>(db: pg.Client, fn: () => Promise<T>) {
  await db.query("BEGIN");

  try {
    return await fn();
  } finally {
    await db.query("ROLLBACK");
  }
}

export async function attempt(
  db: pg.Client,
  sql: string,
  params: unknown[] = [],
): Promise<Answer> {
  await db.query("SAVEPOINT eve_human_attempt");

  try {
    const rows = readRows((await db.query(sql, params)).rows);
    await db.query("RELEASE SAVEPOINT eve_human_attempt");

    return { ok: true, rows };
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT eve_human_attempt");
    const e = readFailure(error);

    return { ok: false, rows: [], code: e.code, message: e.message };
  }
}

export async function eveOrg(db: pg.Client, label: string): Promise<string> {
  const tenant = randomUUID();
  await db.query(
    "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, 'eve-human-' || $1::text)",
    [tenant, `Eve human commands ${label}`],
  );

  return tenant;
}

async function login(db: pg.Client, label: string): Promise<string> {
  const user = randomUUID();
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [user, `eve-human-${label}-${user.slice(0, 8)}@example.test`],
  );

  return user;
}

export async function caller(
  db: pg.Client,
  tenant: string,
  kind: CallerKind,
): Promise<Caller & { assignment: string }> {
  const user = await login(db, kind);
  await db.query("UPDATE public.profiles SET tenant_id = $2 WHERE id = $1", [
    user,
    tenant,
  ]);

  const outsideStaff = kind === "donor" || kind === "missionary";

  const assignment = readRowId(
    (
      await db.query(
        outsideStaff
          ? `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
           VALUES ($1, $2, $3, true) RETURNING id`
          : `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, 'staff', $3, true, $4) RETURNING id`,
        outsideStaff
          ? [user, tenant, kind]
          : [
              user,
              tenant,
              kind === "admin" ? "finance" : "development",
              kind === "admin",
            ],
      )
    ).rows[0],
  );

  return { user, tenant, assignment };
}

export async function revoke(db: pg.Client, who: Caller) {
  await db.query(
    `UPDATE authz.memberships
        SET is_active = false, revoked_at = now(), is_tenant_admin = false
      WHERE id = $1`,
    [who.assignment],
  );
}

export async function suspend(db: pg.Client, tenant: string) {
  await db.query(
    "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
    [tenant],
  );
}

export async function onOperatorList(db: pg.Client, who: Caller) {
  await db.query(
    "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'acceptance', 'Eve human commands fixture')",
    [who.user],
  );
}

export async function verifiedOperator(
  db: pg.Client,
  tenant: string,
): Promise<Caller & { assignment: string }> {
  const who = await caller(db, tenant, "admin");
  await onOperatorList(db, who);

  return { ...who, aal: "aal2" };
}

export async function unassignedOperator(
  db: pg.Client,
  tenant: string,
): Promise<Caller> {
  const who: Caller = {
    user: await login(db, "unassigned-operator"),
    tenant,
    assignment: null,
    aal: "aal2",
  };

  await onOperatorList(db, who);

  return who;
}

export type HumanContext = { claims: string; headers: string };

export async function humanContext(
  db: pg.Client,
  who: Caller,
  headers: Record<string, string> | null = null,
): Promise<HumanContext> {
  const sessionId = await fixtureSessionId(
    db,
    "authenticated",
    who.user,
    who.tenant,
  );

  return {
    claims: JSON.stringify({
      session_id: sessionId,
      sub: who.user,
      role: "authenticated",
      aal: who.aal || undefined,
    }),
    headers: JSON.stringify(
      headers ?? {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment || undefined,
      },
    ),
  };
}

export async function asHumanInTx(
  client: pg.Client,
  ctx: HumanContext,
  sql: string,
  params: unknown[] = [],
) {
  await client.query(
    `SELECT set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true),
            set_config('app.current_tenant_id', '', true)`,
    [ctx.claims, ctx.headers],
  );
  await client.query("SET LOCAL ROLE authenticated");
  const result = await client.query(sql, params);
  await client.query("RESET ROLE");

  return result;
}

export async function asHumanCommitted(
  client: pg.Client,
  ctx: HumanContext,
  sql: string,
  params: unknown[] = [],
) {
  await client.query("BEGIN");

  try {
    const result = await asHumanInTx(client, ctx, sql, params);
    await client.query("COMMIT");

    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function asCaller(
  db: pg.Client,
  who: Caller,
  sql: string,
  params: unknown[] = [],
  headers: Record<string, string> | null = null,
): Promise<Answer> {
  const ctx = await humanContext(db, who, headers);
  await db.query(
    `SELECT set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true),
            set_config('app.current_tenant_id', '', true)`,
    [ctx.claims, ctx.headers],
  );
  await db.query("SET LOCAL ROLE authenticated");
  const answer = await attempt(db, sql, params);
  await db.query("RESET ROLE");
  await db.query(
    "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
  );

  return answer;
}

export async function asRoleInTx(
  db: pg.Client,
  roleName: "service_role" | "anon" | "authenticated",
  sql: string,
  params: unknown[] = [],
): Promise<Answer> {
  await db.query(`SET LOCAL ROLE ${roleName}`);
  const answer = await attempt(db, sql, params);
  await db.query("RESET ROLE");

  return answer;
}

export async function laneAdminCaller(
  db: pg.Client,
  tenant: string,
  profile: string,
): Promise<Caller & { assignment: string }> {
  const assignment = (
    await db.query<{ id: string }>(
      `SELECT id FROM authz.memberships
        WHERE user_id = $1 AND tenant_id = $2 AND is_active AND is_tenant_admin`,
      [profile, tenant],
    )
  ).rows[0]?.id;

  if (!assignment) {
    throw new Error("the lane administrator has no live row");
  }

  return { user: profile, tenant, assignment };
}

export async function laneOperatorCaller(
  db: pg.Client,
  tenant: string,
  profile: string,
): Promise<Caller & { assignment: string }> {
  const who = await laneAdminCaller(db, tenant, profile);
  await onOperatorList(db, who);

  return { ...who, aal: "aal2" };
}

export async function endSessions(db: pg.Client, who: Caller) {
  await db.query("DELETE FROM auth.sessions WHERE user_id = $1", [who.user]);
}

export async function retentionState(db: pg.Client, tenant: string) {
  const rows = async (sql: string) =>
    readRows((await db.query(sql, [tenant])).rows);

  return {
    artifacts: await rows(
      "SELECT to_jsonb(a) AS row FROM public.eve_replay_artifacts AS a WHERE a.tenant_id = $1 ORDER BY a.id",
    ),
    holds: await rows(
      "SELECT to_jsonb(h) AS row FROM public.eve_retention_holds AS h WHERE h.tenant_id = $1 ORDER BY h.id",
    ),
    lifecycle: await rows(
      "SELECT to_jsonb(l) AS row FROM public.eve_retention_lifecycle_events AS l WHERE l.tenant_id = $1 ORDER BY l.id",
    ),
  };
}
