import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";
import type { Arguments } from "../issue-2552/harness";
import { callAs } from "../issue-2557/real-world";
import { rowsPerTable } from "../issue-620/harness";
import { A, B } from "./harness";

export const start = "2022-01-01T00:00:00+00:00";
export const end = "2023-01-01T00:00:00+00:00";
export const future = "2999-01-01T00:00:00Z";

export const refused = (code: string, personId?: string) =>
  personId
    ? { outcome: "refused", code, personId }
    : { outcome: "refused", code };

export const invalid = refused("value_not_accepted");
export const missingRecord = refused("not_found");
export const closed = refused("record_closed");

export async function staff(db: Client, tenant = A) {
  const { rows } = await db.query(
    `select user_id as "user",id as assignment,tenant_id as tenant
   from authz.memberships where tenant_id=$1 and role='staff' and staff_role='development' and is_active order by created_at,id limit 1`,
    [tenant],
  );

  return z
    .object({ user: z.guid(), assignment: z.guid(), tenant: z.guid() })
    .parse(rows[0]);
}

export async function command(
  db: Client,
  name: string,
  args: Arguments,
  tenant = A,
) {
  const reply = await callAs(db, await staff(db, tenant), name, {
    p_tenant_id: tenant,
    ...args,
  });

  if ("code" in reply) {
    throw new Error(`${name} ${reply.code} ${reply.message}`);
  }

  return reply.data;
}

export async function writesNothing(db: Client, run: () => Promise<void>) {
  const snapshot = async () => {
    const result = await db.query(`select * from (
 ${["parties", "donors", "households", "household_members", "org_profiles", "org_contacts", "crm_person_receipts", "crm_audit_events", "private.crm_audit_values"].map((table) => `select '${table}' as relation,count(*)::int as count,md5(string_agg(to_jsonb(t)::text,',' order by to_jsonb(t)::text)) as contents from ${table} t`).join(" union all ")}
 ) s order by relation`);

    return [result.rows, await rowsPerTable(db, A), await rowsPerTable(db, B)];
  };

  const before = await snapshot();
  await run();
  await expect(snapshot()).resolves.toEqual(before);
}

export const createHousehold = (
  db: Client,
  members: string[],
  values: Arguments = {},
  operation: string = randomUUID(),
  tenant = A,
) =>
  command(
    db,
    "create_crm_household",
    {
      p_operation_id: operation,
      p_household: {
        name: "The family",
        members: members.map((party_id) => ({ party_id })),
        ...values,
      },
    },
    tenant,
  );

export function idOf(reply: unknown, key: string) {
  const id = z
    .uuid()
    .parse(z.record(z.string(), z.unknown()).parse(reply)[key]);

  const added = { outcome: "added", [key]: id };
  expect(reply).toEqual(
    key === "householdId" || key === "organizationId"
      ? { ...added, repeated: false, state: "present" }
      : added,
  );

  return id;
}

export async function audit(
  db: Client,
  id: string,
  operation: string,
  after: Arguments,
  before: Arguments | null = null,
  surface = "crm_record",
  tenant = A,
) {
  const { rows } = await db.query(
    `select operation,resource_type,changed_fields,source_surface,before_snapshot,after_snapshot,actor_kind,actor_profile_id
 from public.crm_audit_events e join private.crm_audit_values v on (e.tenant_id,e.id)=(v.tenant_id,v.event_id)
 where e.tenant_id=$1 and resource_id=$2 and operation=$3 order by e.created_at desc limit 1`,
    [tenant, id, operation],
  );

  expect(rows).toEqual([
    {
      operation,
      resource_type:
        operation.includes("member_") || operation.includes("contact_")
          ? "relationship"
          : "party",
      changed_fields: Object.keys(after).sort(),
      source_surface: surface,
      before_snapshot: before,
      after_snapshot: after,
      actor_kind: "human",
      actor_profile_id: (await staff(db, tenant)).user,
    },
  ]);
}

export async function bindImportedDonor(
  db: Client,
  id: string,
  sealedType:
    | "individual"
    | "church"
    | "foundation"
    | "organization"
    | null = null,
) {
  const owner = await staff(db);
  const batch = randomUUID();
  await db.query(
    `insert into private.import_batches(tenant_id,id,source,request_id,object_key,created_by,actor_id,assignment_id,state,phase)
     values($1::uuid,$2::uuid,'legacy',$3,$1::uuid::text || '/' || $2::uuid::text || '/input.ndjson',$4,$4,$5,'validating','validate')`,
    [A, batch, randomUUID(), owner.user, owner.assignment],
  );
  await db.query(
    "update public.parties set import_batch_id=$2 where tenant_id=$1 and id=$3",
    [A, batch, id],
  );

  const donorRow = await db.query<{ id: string }>(
    "update public.donors set import_batch_id=$2 where tenant_id=$1 and party_id=$3 returning id",
    [A, batch, id],
  );

  expect(donorRow.rowCount).toBe(1);
  const donorId = donorRow.rows[0]?.id;
  expect(donorId).toBeDefined();

  const payload =
    sealedType === null
      ? { kind: "donor", source: "legacy", external_id: donorId, id: donorId }
      : {
          kind: "donor",
          source: "legacy",
          external_id: donorId,
          id: donorId,
          type: sealedType,
        };

  await db.query(
    `insert into private.import_rows(tenant_id,batch_id,row_no,kind,external_id,payload,row_hash)
     values ($1,$2,1,'donor',$3,$4,repeat('a',64))`,
    [A, batch, donorId, payload],
  );
  await db.query(
    "update private.import_batches set state='committed',phase=null,committed_at=now() where tenant_id=$1 and id=$2",
    [A, batch],
  );

  const binding = await db.query(
    `insert into private.import_bindings(tenant_id,source,external_id,kind,row_hash,batch_id,row_no,target_id,party_id)
     select tenant_id,'legacy',id::text,'donor',repeat('a',64),$2,1,id,party_id from donors where tenant_id=$1 and party_id=$3`,
    [A, batch, id],
  );

  expect(binding.rowCount).toBe(1);
}
