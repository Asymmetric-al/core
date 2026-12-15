import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";

import { fixtureSessionId } from "../shared/provider-session";

export { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";

export const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

export type SqlResult<T = Record<string, unknown>> =
  | { ok: true; rows: T[] }
  | {
      ok: false;
      code: string | undefined;
      message: string;
      hint: string | undefined;
    };

export interface ImportActor {
  user: string;
  assignment: string;
  tenant: string;
  email: string;
}

export interface ImportTenantFixture {
  tenant: string;
  entity: string;
  admin: ImportActor;
  secondAdmin: ImportActor;
  finance: ImportActor;
  donor: ImportActor;
}

export interface ImportWorld {
  A: ImportTenantFixture;
  B: ImportTenantFixture;
}

const uniqueEmail = (label: string) =>
  `wp13-${label}-${randomUUID().slice(0, 8)}@example.test`;

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export function chainImportDigest(
  rows: { row_hash: string; body: string }[],
): string {
  let acc: Buffer = Buffer.alloc(32, 0);

  for (const row of rows) {
    const rowHashBytes = Buffer.from(row.row_hash, "hex");

    const bodyHashBytes = createHash("sha256")
      .update(Buffer.from(row.body, "utf-8"))
      .digest();

    acc = createHash("sha256")
      .update(Buffer.concat([acc, rowHashBytes, bodyHashBytes]))
      .digest();
  }

  return acc.toString("hex");
}

export async function resetRole(db: pg.Client): Promise<void> {
  await db.query("RESET ROLE");
}

async function runGuardedQuery<T = Record<string, unknown>>(
  db: pg.Client,
  sql: string,
  params: unknown[],
): Promise<SqlResult<T>> {
  const sp = `wp13_sp_${randomUUID().slice(0, 8)}`;
  await db.query(`SAVEPOINT ${sp}`);

  try {
    const res = await db.query(sql, params);
    await db.query(`RELEASE SAVEPOINT ${sp}`);

    return { ok: true, rows: res.rows as T[] };
  } catch (error) {
    await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
    await db.query(`RELEASE SAVEPOINT ${sp}`);
    const err = error as { code?: string; message?: string; hint?: string };

    return {
      ok: false,
      code: err.code,
      message: err.message ?? String(error),
      hint: err.hint,
    };
  }
}

async function createMember(
  db: pg.Client,
  tenant: string,
  role: "staff" | "donor",
  staffRole:
    | "finance"
    | "mobilizer"
    | "development"
    | "hr"
    | "member_care"
    | null,
  isTenantAdmin: boolean,
  label: string,
): Promise<ImportActor> {
  const user = randomUUID();
  const email = uniqueEmail(label);
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [user, email],
  );

  const assignment = (
    await db.query(
      `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
       VALUES ($1, $2, $3, $4, true, $5) RETURNING id`,
      [user, tenant, role, staffRole, isTenantAdmin],
    )
  ).rows[0]!.id as string;

  return { user, assignment, tenant, email };
}

export async function addSecondAdminAssignment(
  db: pg.Client,
  actor: ImportActor,
  staffRole: "mobilizer" | "development" | "hr" = "development",
): Promise<ImportActor> {
  await resetRole(db);

  const assignment = (
    await db.query(
      `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
       VALUES ($1, $2, 'staff', $3, true, true) RETURNING id`,
      [actor.user, actor.tenant, staffRole],
    )
  ).rows[0]!.id as string;

  return { ...actor, assignment };
}

async function seedTenant(
  db: pg.Client,
  label: string,
): Promise<ImportTenantFixture> {
  const tenant = randomUUID();
  const slug = `wp13-${label}-${tenant.slice(0, 8)}`;
  await db.query(
    `INSERT INTO public.tenants (id, name, slug, status)
     VALUES ($1, $2, $3, 'active')`,
    [tenant, `WP13 Org ${label}`, slug],
  );

  const entity = (
    await db.query(
      `INSERT INTO public.legal_entities (tenant_id, name, legal_name, country_code, currency)
       VALUES ($1, $2, $2, 'US', 'usd') RETURNING id`,
      [tenant, `WP13 Entity ${label}`],
    )
  ).rows[0]!.id as string;

  const admin = await createMember(
    db,
    tenant,
    "staff",
    "finance",
    true,
    `${label}-admin1`,
  );

  const secondAdmin = await createMember(
    db,
    tenant,
    "staff",
    "hr",
    true,
    `${label}-admin2`,
  );

  const finance = await createMember(
    db,
    tenant,
    "staff",
    "finance",
    false,
    `${label}-finance`,
  );

  const donor = await createMember(
    db,
    tenant,
    "donor",
    null,
    false,
    `${label}-donor`,
  );

  return { tenant, entity, admin, secondAdmin, finance, donor };
}

export async function seedImportWorld(db: pg.Client): Promise<ImportWorld> {
  await resetRole(db);
  const A = await seedTenant(db, "a");
  const B = await seedTenant(db, "b");

  return { A, B };
}

export async function revokeAssignment(
  db: pg.Client,
  assignmentId: string,
): Promise<void> {
  await resetRole(db);
  await db.query(
    "UPDATE authz.memberships SET is_active = false, revoked_at = clock_timestamp() WHERE id = $1",
    [assignmentId],
  );
}

export async function demoteAssignment(
  db: pg.Client,
  assignmentId: string,
): Promise<void> {
  await resetRole(db);
  await db.query(
    "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
    [assignmentId],
  );
}

export async function callAsActor<T = Record<string, unknown>>(
  db: pg.Client,
  actor: ImportActor,
  sql: string,
  params: unknown[] = [],
  headers: Record<string, string> | null = {
    "x-asym-tenant": actor.tenant,
    "x-asym-assignment": actor.assignment,
  },
): Promise<SqlResult<T>> {
  await resetRole(db);

  const sessionId = await fixtureSessionId(
    db,
    "authenticated",
    actor.user,
    actor.tenant,
  );

  await db.query("BEGIN");

  try {
    await db.query(
      `SELECT pg_catalog.set_config('request.jwt.claims', $1, true),
              pg_catalog.set_config('request.jwt.claim.sub', '', true),
              pg_catalog.set_config('request.headers', $2, true),
              pg_catalog.set_config('app.current_tenant_id', '', true)`,
      [
        JSON.stringify({
          session_id: sessionId,
          sub: actor.user,
          role: "authenticated",
        }),
        headers ? JSON.stringify(headers) : "",
      ],
    );
    await db.query("SET LOCAL ROLE authenticated");
    const result = await runGuardedQuery<T>(db, sql, params);
    await db.query("COMMIT");

    return result;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function callAsService<T = Record<string, unknown>>(
  db: pg.Client,
  sql: string,
  params: unknown[] = [],
): Promise<SqlResult<T>> {
  await resetRole(db);
  await db.query("BEGIN");

  try {
    await db.query(
      `SELECT pg_catalog.set_config('request.jwt.claims', '', true),
              pg_catalog.set_config('request.jwt.claim.sub', '', true),
              pg_catalog.set_config('request.headers', '', true),
              pg_catalog.set_config('app.current_tenant_id', '', true)`,
    );
    await db.query("SET LOCAL ROLE service_role");
    const result = await runGuardedQuery<T>(db, sql, params);
    await db.query("COMMIT");

    return result;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function callAsAnon<T = Record<string, unknown>>(
  db: pg.Client,
  sql: string,
  params: unknown[] = [],
): Promise<SqlResult<T>> {
  await resetRole(db);
  await db.query("BEGIN");

  try {
    await db.query(
      `SELECT pg_catalog.set_config('request.jwt.claims', '', true),
              pg_catalog.set_config('request.jwt.claim.sub', '', true),
              pg_catalog.set_config('request.headers', '', true),
              pg_catalog.set_config('app.current_tenant_id', '', true)`,
    );
    await db.query("SET LOCAL ROLE anon");
    const result = await runGuardedQuery<T>(db, sql, params);
    await db.query("COMMIT");

    return result;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function setImportsEnabled(
  db: pg.Client,
  enabled: boolean,
): Promise<void> {
  await resetRole(db);
  await db.query(`
    CREATE OR REPLACE FUNCTION tenant_guard.import_enabled()
    RETURNS BOOLEAN
    LANGUAGE sql
    STABLE
    PARALLEL SAFE
    SECURITY INVOKER
    SET search_path = ''
    AS $$
      SELECT ${enabled ? "TRUE" : "FALSE"};
    $$;
    ALTER FUNCTION tenant_guard.import_enabled() OWNER TO postgres;
    REVOKE ALL ON FUNCTION tenant_guard.import_enabled() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
    GRANT EXECUTE ON FUNCTION tenant_guard.import_enabled() TO tenant_guard;
  `);
}

export async function deactivateTestBatches(
  db: pg.Client,
  tenantIds: string[],
): Promise<void> {
  if (tenantIds.length === 0) {
    return;
  }

  await resetRole(db);
  await db.query(
    `UPDATE private.import_batches
        SET state = 'paused',
            lease_until = NULL,
            next_at = NULL,
            problem = COALESCE(problem, 'test_teardown')
      WHERE tenant_id = ANY($1::uuid[])
        AND state IN ('validating', 'committing', 'reversing')`,
    [tenantIds],
  );
}
