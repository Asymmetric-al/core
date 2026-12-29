import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { expect } from "vitest";
import { asRole } from "../issue-2674/harness";
import {
  callers,
  fixtureIds as id,
  seedPrivateRecords,
} from "../issue-2677/private-reads-fixture";
import type { CallerName } from "../issue-2677/private-reads-fixture";
import { migrated } from "../issue-570/harness";

export { fixtureIds as id } from "../issue-2677/private-reads-fixture";

export { household, party } from "../issue-570/harness";

export const tenant = id.organization;
export const otherTenant = id.otherOrganization;

export const literal = (value: string | null) =>
  value === null ? "null" : `'${value.replaceAll("'", "''")}'`;

export const textArray = (values: string[] | null) =>
  values === null
    ? "null::text[]"
    : `array[${values.map(literal).join(",")}]::text[]`;

export function pairsSql(
  options: {
    tenantId?: string;
    donorId?: string | null;
    confidence?: string[] | null;
    kinds?: string[] | null;
    afterRank?: number | null;
    afterCreatedAt?: string | null;
    afterId?: string | null;
    limit?: number;
  } = {},
) {
  return `select * from public.crm_duplicate_pairs(
    ${literal(options.tenantId ?? tenant)}::uuid,
    ${literal(options.donorId ?? null)}::uuid,
    ${textArray(options.confidence ?? null)},
    ${textArray(options.kinds ?? null)},
    ${options.afterRank === undefined || options.afterRank === null ? "null::smallint" : `${options.afterRank}::smallint`},
    ${literal(options.afterCreatedAt ?? null)}::timestamptz,
    ${literal(options.afterId ?? null)}::uuid,
    ${options.limit ?? 50}
  )`;
}

export function pairSql(pairId: string, tenantId = tenant) {
  return `select public.crm_duplicate_pair(${literal(tenantId)}::uuid, ${literal(pairId)}::uuid) as pair`;
}

export async function createDonor(
  db: Client,
  options: {
    tenantId?: string;
    name?: string;
    kind?: "person" | "org" | null;
    orgType?: string | null;
    email?: string | null;
    phone?: string | null;
    mobile?: string | null;
    workPhone?: string | null;
    address?: Record<string, string> | null;
    website?: string | null;
    lifecycle?: "active" | "inactive" | "archived" | "deceased";
    securityLevel?: "standard" | "sensitive" | "restricted" | "high_risk";
    publicAlias?: string | null;
    kindSource?: "staff" | "import" | "ministry" | "donor_type" | null;
    importBatchId?: string | null;
  } = {},
) {
  const org = options.tenantId ?? tenant;
  const kind = options.kind === undefined ? "person" : options.kind;
  const partyId = randomUUID();
  const donorId = randomUUID();
  const name = options.name ?? `Person ${donorId.slice(0, 8)}`;
  const level = options.securityLevel ?? "standard";

  const alias =
    options.publicAlias ??
    (level === "restricted" || level === "high_risk"
      ? "Protected alias"
      : null);

  const kindSource = kind === null ? null : (options.kindSource ?? "staff");

  await db.query(
    `insert into public.parties (
       id, tenant_id, display_name, party_kind, party_kind_source,
       lifecycle_status, security_level, security_level_source, public_alias, import_batch_id
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      partyId,
      org,
      name,
      kind,
      kindSource,
      options.lifecycle ?? "active",
      level,
      level === "standard" ? "unreviewed_default" : "manual",
      alias,
      options.importBatchId ?? null,
    ],
  );

  if (kind === "org" && options.orgType) {
    await db.query(
      "insert into public.org_profiles (tenant_id, id, org_type) values ($1, $2, $3)",
      [org, partyId, options.orgType],
    );
  }

  await db.query(
    `insert into public.donors (
       id, tenant_id, party_id, name, email, phone, mobile, work_phone,
       address, website, import_batch_id
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
    [
      donorId,
      org,
      partyId,
      name,
      options.email ?? null,
      options.phone ?? null,
      options.mobile ?? null,
      options.workPhone ?? null,
      options.address ? JSON.stringify(options.address) : null,
      options.website ?? null,
      options.importBatchId ?? null,
    ],
  );

  return { donorId, partyId, name };
}

export async function createPair(
  db: Client,
  options: {
    id?: string;
    tenantId?: string;
    existingDonorId: string;
    incomingDonorId: string | null;
    confidence?: "high" | "possible" | "low";
    status?: "open" | "resolved_merged" | "resolved_rejected";
    signals?: unknown;
    createdAt?: string;
  },
) {
  const pairId = options.id ?? randomUUID();

  await db.query(
    `insert into public.donor_merge_candidates (
       id, tenant_id, existing_donor_id, incoming_donor_id, confidence, status, signals, created_at
     ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, coalesce($8::timestamptz, now()))`,
    [
      pairId,
      options.tenantId ?? tenant,
      options.existingDonorId,
      options.incomingDonorId,
      options.confidence ?? "possible",
      options.status ?? "open",
      JSON.stringify(
        options.signals ?? ["people_search", "same_phone", "same_name"],
      ),
      options.createdAt ?? null,
    ],
  );

  return pairId;
}

export function duplicatesWorld() {
  const { db, rollback } = migrated();
  const as = asRole(db, id);

  function run(sql: string, who: CallerName = "administrator") {
    return as("authenticated", callers[who], sql);
  }

  async function read(sql: string, who: CallerName = "administrator") {
    const result = await run(sql, who);
    expect(result.code, result.message).toBeNull();

    return result.rows;
  }

  const setup = (work: () => Promise<void>) =>
    rollback(async () => {
      await seedPrivateRecords(db);
      await db.query(
        "delete from public.donor_merge_candidates where tenant_id = $1",
        [tenant],
      );
      await db.query(
        "update public.parties set party_kind='person', party_kind_source='staff' where tenant_id=$1 and party_kind is null",
        [tenant],
      );
      await work();
    });

  return { db, read, run, setup };
}

export async function limitToCrm(db: Client) {
  await db.query(
    `create or replace function authz.assignment_capabilities(p_assignment_id uuid)
         returns text[] language sql stable parallel safe set search_path=''
         as $$ select array['admin.crm.manage'] $$`,
  );
}
