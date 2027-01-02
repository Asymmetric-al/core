import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type * as pg from "pg";
import { z } from "zod";

import { createCrmPeopleOwner } from "../../../../packages/api/src/admin/crm/import-people";
import type { AccessSubject } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import type { PersonValue } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { readColumn } from "../../../fixtures/pg-results";
import { asServiceWithin } from "../issue-2547/database-world";
import { clientOf } from "../issue-2547/harness";
import { addMember, realWorld } from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { personCreated } from "../issue-2586/receipts";
import type { MatchWorld } from "./match-owner-contract";

export interface NewPerson {
  readonly name: string | null;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly address?: JsonObject | null;
  readonly type?: string | null;
  readonly organization?: string;
  readonly status?: string;
}

const partySchema = z.object({ party: z.guid() });

export const partyOf = async (db: pg.Client, tenant: string, name: string) => {
  const { rows } = await db.query(
    "select public.donor_party_for_insert($1, null, $2, null) as party",
    [tenant, name],
  );

  return partySchema.parse(rows[0]).party;
};

export async function addPerson(
  db: pg.Client,
  tenant: string,
  {
    name,
    email = null,
    phone = null,
    address = null,
    type = "individual",
    organization,
    status = "active",
  }: NewPerson,
) {
  const party = await partyOf(db, tenant, name ?? "No name");

  await db.query(
    `insert into public.donors (tenant_id, party_id, name, email, phone, address, type, status, organization)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [tenant, party, name, email, phone, address, type, status, organization],
  );

  return party;
}

export async function mergeInto(
  db: pg.Client,
  tenant: string,
  merged: string,
  survivor: string,
) {
  await db.query(
    `update public.parties set party_kind = 'person', party_kind_source = 'staff'
      where tenant_id = $1 and id in ($2, $3) and party_kind is null`,
    [tenant, merged, survivor],
  );
  await db.query(
    `insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id)
     select $1, m.id, s.id from public.donors m, public.donors s
      where m.tenant_id = $1 and s.tenant_id = $1 and m.party_id = $2 and s.party_id = $3`,
    [tenant, merged, survivor],
  );
}

export async function addImport(
  db: pg.Client,
  tenant: string,
  { user, profile }: { readonly user: string; readonly profile: string },
) {
  const id = randomUUID();
  await db.query(
    "alter table public.imports_migration_imports disable trigger user",
  );
  await db.query(
    `insert into public.imports_migration_imports
       (tenant_id, environment, id, kind, name, status, created_by, file_id, file_name, file_type, file_bytes,
        mapping_version, plan_revision, last_plan_revision, row_count, new_count, needs_fixing_count,
        confirmed_by, confirmed_at, acting_profile_id, acting_needs, file_sha256, plan_sha256,
        schema_version, profile_id, profile_version, mapped_fields, retention_class, started_at)
     values ($1, 'preview', $2, 'people_import', 'File', 'importing', $3, gen_random_uuid(), 'a.csv', 'csv', 1,
             1, 1, 1, 1, 1, 0, $3, now(), $4, '[{"key":"imports.run"}]', repeat('a', 64), repeat('b', 64),
             1, 'csv', '1', '["email"]', 'run_evidence', now())`,
    [tenant, id, user, profile],
  );
  await db.query(
    "alter table public.imports_migration_imports enable trigger user",
  );
  await db.query(
    `insert into public.workflow_dispatch_requests
       (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context, status, dispatched_at)
     values ($1, 'imports-migration', 'workflows/chunk.requested', 'import', $2, $3, '{}', 'dispatched', now())`,
    [tenant, id, `al2569/${id}`],
  );

  return id;
}

export const profileOf = async (db: pg.Client, user: string) => {
  const { rows } = await db.query(
    "select id from public.profiles where user_id = $1",
    [user],
  );

  return z.object({ id: z.guid() }).parse(rows[0]).id;
};

export async function creationOf(db: pg.Client, personId: string) {
  const { rows } = await db.query(
    `select id from public.crm_audit_events
      where resource_type = 'party' and resource_id = $1 order by created_at, id limit 1`,
    [personId],
  );

  return personCreated(personId, z.object({ id: z.guid() }).parse(rows[0]).id);
}

const forget = async (db: pg.Client) =>
  await db.query("select set_config('app.current_tenant_id', '', true)");

export const clientWithin = (
  db: pg.Client,
  { work }: Pick<RealWorld, "work">,
) =>
  clientOf({
    ...work,
    rpc: async (name, args) => {
      const { p_values: values } = args;
      await forget(db);

      const answer = await asServiceWithin(db, name, {
        ...args,
        ...(values !== undefined && { p_values: JSON.stringify(values) }),
      });

      await forget(db);

      return answer;
    },
  });

export const ownerWithin = (db: pg.Client, world: Pick<RealWorld, "work">) =>
  createCrmPeopleOwner(clientWithin(db, world));

export interface LiveWorld extends MatchWorld {
  readonly world: RealWorld;
  readonly tenant: string;
  readonly other: string;
  readonly otherActing: AccessSubject;
  readonly otherImportId: string;
}

export async function liveWorld(db: pg.Client): Promise<LiveWorld> {
  await db.query("begin");
  const world = await realWorld(db);
  const { A: tenant, B: other } = world;

  const subject = (tenantId: string, personId: string): AccessSubject => ({
    tenantId: identifier(tenantId),
    personId: identifier(personId),
  });

  const donor = await addMember(db, tenant, { kind: "donor" });
  const profile = world.personOf(tenant);

  return {
    world,
    tenant,
    other,
    owner: ownerWithin(db, world),
    acting: subject(tenant, profile),
    stranger: subject(tenant, await profileOf(db, donor.user)),
    otherActing: subject(other, world.personOf(other)),
    importId: await addImport(db, tenant, {
      user: world.staffOf(tenant).user,
      profile,
    }),
    otherImportId: await addImport(db, other, {
      user: world.staffOf(other).user,
      profile: world.personOf(other),
    }),
    add: async ({ first, last, email }) =>
      await addPerson(db, tenant, { name: `${first} ${last}`, email }),
    merge: async (personId, survivorId) => {
      await mergeInto(db, tenant, personId, survivorId);
    },
    erase: async (personId) => {
      await db.query(
        "delete from public.donors where tenant_id = $1 and party_id = $2",
        [tenant, personId],
      );
      await db.query("delete from public.parties where id = $1", [personId]);
    },
    archive: async (personId) => {
      await db.query(
        "update public.parties set import_archived_at = now() where id = $1",
        [personId],
      );
    },
    protect: async (personId) => {
      await db.query(
        "update public.parties set security_level = 'restricted', public_alias = 'Alias ' || id::text where id = $1",
        [personId],
      );
    },
    end: async () => {
      await db.query("rollback");
    },
  };
}

export const row = (values: Readonly<Record<string, string | undefined>>) =>
  Object.entries(values).flatMap(([field, value]): readonly PersonValue[] =>
    value === undefined ? [] : [{ field, value }],
  );

export const countOf = async (
  db: pg.Client,
  table: string,
  tenants: readonly string[],
) => {
  const { rows } = await db.query(
    `select count(*)::int as count from ${table} where tenant_id = any ($1::uuid[])`,
    [tenants],
  );

  return z.number().parse(readColumn(rows[0], "count"));
};
