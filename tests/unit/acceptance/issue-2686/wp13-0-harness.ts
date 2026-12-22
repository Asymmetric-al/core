import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";

import { rpcArgs } from "@asym/database/types";
import type {
  ApplyImportChunkArgs,
  Claim,
  ClaimImportChunkArgs,
  CommitImportArgs,
  IssueImportUploadArgs,
  PurgeImportChunkArgs,
  PurgeReport,
  ReadImportBatchArgs,
  ResumeImportArgs,
  ReverseImportArgs,
  ReverseImportChunkArgs,
  StageImportChunkArgs,
  StartImportDryRunArgs,
  Status,
  Tick,
  Upload,
} from "@asym/database/types";

import {
  isRecord,
  isText,
} from "../../../../packages/api/src/shared/json-coerce";
import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import {
  importClaimSchema,
  importPurgeReportSchema,
  importStatusSchema,
  importTickSchema,
  importUploadSchema,
} from "../../../../packages/api/src/admin/crm/imports/contract";
import { importArgs } from "../../../../packages/api/src/admin/crm/imports/rpc";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import { readRowId } from "../../../fixtures/pg-results";
import { fixtureSessionId } from "../shared/provider-session";

export { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";

export const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

export async function connectImportSuite(db: pg.Client): Promise<void> {
  await db.connect();
  await db.query(
    "SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtextextended('AL-2686 import work queue', 0))",
  );
}

export type SqlResult<T = UnvalidatedFields> =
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

async function runGuardedQuery<T extends pg.QueryResultRow>(
  db: pg.Client,
  sql: string,
  params: unknown[],
): Promise<SqlResult<T>> {
  const sp = `wp13_sp_${randomUUID().slice(0, 8)}`;
  await db.query(`SAVEPOINT ${sp}`);

  try {
    const res = await db.query<T>(sql, params);
    await db.query(`RELEASE SAVEPOINT ${sp}`);

    return { ok: true, rows: res.rows };
  } catch (error) {
    await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
    await db.query(`RELEASE SAVEPOINT ${sp}`);

    const err = isRecord(error) ? error : undefined;
    const message = isText(err?.message) ? err.message : String(error);

    if (error === null || error === undefined) {
      throw new TypeError(
        `Cannot read properties of ${error} (reading 'code')`,
        { cause: error },
      );
    }

    return {
      ok: false,
      code: isText(err?.code) ? err.code : undefined,
      message,
      hint: isText(err?.hint) ? err.hint : undefined,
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

  const assignment = readRowId(
    (
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
       VALUES ($1, $2, $3, $4, true, $5) RETURNING id`,
        [user, tenant, role, staffRole, isTenantAdmin],
      )
    ).rows[0],
  );

  return { user, assignment, tenant, email };
}

export async function addSecondAdminAssignment(
  db: pg.Client,
  actor: ImportActor,
  staffRole: "mobilizer" | "development" | "hr" = "development",
): Promise<ImportActor> {
  await resetRole(db);

  const assignment = readRowId(
    (
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
       VALUES ($1, $2, 'staff', $3, true, true) RETURNING id`,
        [actor.user, actor.tenant, staffRole],
      )
    ).rows[0],
  );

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

  const entity = readRowId(
    (
      await db.query(
        `INSERT INTO public.legal_entities (tenant_id, name, legal_name, country_code, currency)
       VALUES ($1, $2, $2, 'US', 'usd') RETURNING id`,
        [tenant, `WP13 Entity ${label}`],
      )
    ).rows[0],
  );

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

export async function callAsActor<
  T extends pg.QueryResultRow = UnvalidatedFields,
>(
  db: pg.Client,
  actor: ImportActor,
  sql: string,
  params: unknown[] = [],
  headers?: Record<string, string> | null,
  rollbackSetup?: () => Promise<void>,
): Promise<SqlResult<T>> {
  const requestHeaders =
    headers === undefined
      ? {
          "x-asym-tenant": actor.tenant,
          "x-asym-assignment": actor.assignment,
        }
      : headers;

  await resetRole(db);

  const sessionId = await fixtureSessionId(
    db,
    "authenticated",
    actor.user,
    actor.tenant,
  );

  await db.query("BEGIN");

  try {
    await rollbackSetup?.();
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
        requestHeaders === null ? "" : JSON.stringify(requestHeaders),
      ],
    );
    await db.query("SET LOCAL ROLE authenticated");
    const result = await runGuardedQuery<T>(db, sql, params);
    await db.query(rollbackSetup ? "ROLLBACK" : "COMMIT");

    return result;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function callAsService<
  T extends pg.QueryResultRow = UnvalidatedFields,
>(db: pg.Client, sql: string, params: unknown[] = []): Promise<SqlResult<T>> {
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

export async function callAsAnon<
  T extends pg.QueryResultRow = UnvalidatedFields,
>(db: pg.Client, sql: string, params: unknown[] = []): Promise<SqlResult<T>> {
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

export type RpcCallResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      code: string | undefined;
      message: string;
      hint: string | undefined;
    };

function mapRpcRow<T>(
  result: SqlResult<{ r: unknown }>,
  parse: (value: unknown) => T,
): RpcCallResult<T> {
  if (!result.ok) {
    return result;
  }

  return { ok: true, value: parse(result.rows[0]?.r ?? null) };
}

export async function issueImportUploadRpc(
  db: pg.Client,
  actor: ImportActor,
  args: IssueImportUploadArgs,
  headers?: Record<string, string> | null,
  rollbackSetup?: () => Promise<void>,
): Promise<RpcCallResult<Upload>> {
  const built = importArgs.issue_import_upload(args);

  const res = await callAsActor<{ r: unknown }>(
    db,
    actor,
    "SELECT public.issue_import_upload(p_source => $1, p_request_id => $2) AS r",
    [built.p_source, built.p_request_id],
    headers,
    rollbackSetup,
  );

  return mapRpcRow(res, (value) => importUploadSchema.parse(value));
}

export async function startImportDryRunRpc(
  db: pg.Client,
  actor: ImportActor,
  args: StartImportDryRunArgs,
  headers?: Record<string, string> | null,
): Promise<RpcCallResult<Status>> {
  const built = importArgs.start_import_dry_run(args);

  const res = await callAsActor<{ r: unknown }>(
    db,
    actor,
    "SELECT public.start_import_dry_run(p_batch_id => $1) AS r",
    [built.p_batch_id],
    headers,
  );

  return mapRpcRow(res, (value) => importStatusSchema.parse(value));
}

export async function readImportBatchRpc(
  db: pg.Client,
  actor: ImportActor,
  args: ReadImportBatchArgs,
  headers?: Record<string, string> | null,
): Promise<RpcCallResult<Status>> {
  const built = importArgs.read_import_batch(args);

  const res = await callAsActor<{ r: unknown }>(
    db,
    actor,
    "SELECT public.read_import_batch(p_batch_id => $1, p_after => $2) AS r",
    [built.p_batch_id, built.p_after],
    headers,
  );

  return mapRpcRow(res, (value) => importStatusSchema.parse(value));
}

export async function commitImportRpc(
  db: pg.Client,
  actor: ImportActor,
  args: Omit<CommitImportArgs, "p_digest" | "p_expected"> & {
    p_digest: Status["digest"];
    p_expected: Status["expected"];
  },
  headers?: Record<string, string> | null,
): Promise<RpcCallResult<Status>> {
  const { p_digest, p_expected } = args;

  const built =
    p_digest === null || p_expected === null
      ? rpcArgs("commit_import", {
          ...args,
          p_expected: jsonObjectSchema.parse(p_expected),
        })
      : importArgs.commit_import({ ...args, p_digest, p_expected });

  const res = await callAsActor<{ r: unknown }>(
    db,
    actor,
    "SELECT public.commit_import(p_batch_id => $1, p_digest => $2, p_expected => $3::jsonb, p_reason => $4) AS r",
    [
      built.p_batch_id,
      built.p_digest,
      JSON.stringify(built.p_expected),
      built.p_reason,
    ],
    headers,
  );

  return mapRpcRow(res, (value) => importStatusSchema.parse(value));
}

export async function reverseImportRpc(
  db: pg.Client,
  actor: ImportActor,
  args: ReverseImportArgs,
  headers?: Record<string, string> | null,
): Promise<RpcCallResult<Status>> {
  const built = importArgs.reverse_import(args);

  const res = await callAsActor<{ r: unknown }>(
    db,
    actor,
    "SELECT public.reverse_import(p_batch_id => $1, p_action => $2, p_reason => $3) AS r",
    [built.p_batch_id, built.p_action, built.p_reason],
    headers,
  );

  return mapRpcRow(res, (value) => importStatusSchema.parse(value));
}

export async function resumeImportRpc(
  db: pg.Client,
  actor: ImportActor,
  args: ResumeImportArgs,
  headers?: Record<string, string> | null,
): Promise<RpcCallResult<Status>> {
  const built = importArgs.resume_import(args);

  const res = await callAsActor<{ r: unknown }>(
    db,
    actor,
    "SELECT public.resume_import(p_batch_id => $1, p_phase => $2, p_reason => $3) AS r",
    [built.p_batch_id, built.p_phase, built.p_reason],
    headers,
  );

  return mapRpcRow(res, (value) => importStatusSchema.parse(value));
}

export async function claimImportChunkRpc(
  db: pg.Client,
  args: ClaimImportChunkArgs,
  batchId?: string,
): Promise<RpcCallResult<Claim | null>> {
  const built = importArgs.claim_import_chunk(args);

  const res =
    batchId === undefined
      ? await callAsService<{ r: unknown }>(
          db,
          "SELECT public.claim_import_chunk(p_phase => $1) AS r",
          [built.p_phase],
        )
      : await callAsService<{ r: unknown }>(
          db,
          `SELECT tenant_guard.claim_import_chunk(b.tenant_id, $1, b.id) AS r
           FROM tenant_guard.import_batch_anchors AS b WHERE b.id = $2`,
          [built.p_phase, batchId],
        );

  return mapRpcRow(res, (value) =>
    value === null ? null : importClaimSchema.parse(value),
  );
}

export async function stageImportChunkRpc(
  db: pg.Client,
  args: StageImportChunkArgs,
): Promise<RpcCallResult<Tick>> {
  const built = importArgs.stage_import_chunk(args);

  const res = await callAsService<{ r: unknown }>(
    db,
    "SELECT public.stage_import_chunk(p_batch_id => $1, p_attempt => $2, p_offset => $3, p_next => $4, p_rows => $5::jsonb, p_eof => $6) AS r",
    [
      built.p_batch_id,
      built.p_attempt,
      built.p_offset,
      built.p_next,
      JSON.stringify(built.p_rows),
      built.p_eof,
    ],
  );

  return mapRpcRow(res, (value) => importTickSchema.parse(value));
}

export async function applyImportChunkRpc(
  db: pg.Client,
  args: ApplyImportChunkArgs,
): Promise<RpcCallResult<Tick>> {
  const built = importArgs.apply_import_chunk(args);

  const res = await callAsService<{ r: unknown }>(
    db,
    "SELECT public.apply_import_chunk(p_batch_id => $1, p_attempt => $2) AS r",
    [built.p_batch_id, built.p_attempt],
  );

  return mapRpcRow(res, (value) => importTickSchema.parse(value));
}

export async function reverseImportChunkRpc(
  db: pg.Client,
  args: ReverseImportChunkArgs,
): Promise<RpcCallResult<Tick>> {
  const built = importArgs.reverse_import_chunk(args);

  const res = await callAsService<{ r: unknown }>(
    db,
    "SELECT public.reverse_import_chunk(p_batch_id => $1, p_attempt => $2) AS r",
    [built.p_batch_id, built.p_attempt],
  );

  return mapRpcRow(res, (value) => importTickSchema.parse(value));
}

export async function claimImportPurgeRpc(
  db: pg.Client,
): Promise<RpcCallResult<Claim | null>> {
  const res = await callAsService<{ r: unknown }>(
    db,
    "SELECT public.claim_import_purge() AS r",
    [],
  );

  return mapRpcRow(res, (value) =>
    value === null ? null : importClaimSchema.parse(value),
  );
}

export async function reportImportPurgeRpc(
  db: pg.Client,
): Promise<RpcCallResult<PurgeReport>> {
  const res = await callAsService<{ r: unknown }>(
    db,
    "SELECT public.report_import_purge() AS r",
    [],
  );

  return mapRpcRow(res, (value) => importPurgeReportSchema.parse(value));
}

export async function setImportPurgeDeletes(
  db: pg.Client,
  deletes: boolean,
  reason: string,
): Promise<void> {
  await resetRole(db);
  await db.query("SELECT private.set_import_purge_deletes($1, $2)", [
    deletes,
    reason,
  ]);
}

export async function purgeImportChunkRpc(
  db: pg.Client,
  args: PurgeImportChunkArgs,
): Promise<RpcCallResult<Tick>> {
  const built = importArgs.purge_import_chunk(args);

  const res = await callAsService<{ r: unknown }>(
    db,
    "SELECT public.purge_import_chunk(p_batch_id => $1, p_attempt => $2, p_problem => $3) AS r",
    [built.p_batch_id, built.p_attempt, built.p_problem],
  );

  return mapRpcRow(res, (value) => importTickSchema.parse(value));
}
