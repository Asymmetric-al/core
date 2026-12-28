import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect } from "vitest";
import { ADMIN_URL } from "../issue-2678/harness";
import { tx } from "../shared/postgres";

export const A = "00000000-0000-0000-0000-000000000001";
export const B = "00000000-0000-0000-0000-000000000002";

export function migrated() {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());
  afterAll(() => db.end());

  return { db, rollback: (run: () => Promise<void>) => tx(db, run) };
}

export async function denied(
  db: Client,
  code: string,
  sql: string,
  params: unknown[] = [],
  constraint?: string,
) {
  await db.query("savepoint refused");

  try {
    await expect(db.query(sql, params), sql).rejects.toMatchObject(
      constraint ? { code, constraint } : { code },
    );
  } finally {
    await db.query("rollback to refused; release savepoint refused");
  }
}

export async function party(
  db: Client,
  kind: string | null = null,
  tenant = A,
) {
  const id = randomUUID();
  await db.query(
    `insert into public.parties(tenant_id,id,display_name,party_kind,party_kind_source)
    values ($1,$2,'Church Ministry',$3,$4)`,
    [tenant, id, kind, kind ? "staff" : null],
  );

  return id;
}

export const worker = `insert into public.missionaries(tenant_id,party_id,legal_entity_id)
    select tenant_id,$1,id from public.legal_entities where tenant_id=$2 limit 1`;

export const donor =
  "insert into public.donors(tenant_id,party_id,type,organization,spouse) values ($1,$2,$3,$4,'Partner')";

export const setKind =
  "update public.parties set party_kind=$2,party_kind_source='staff' where id=$1";

export const joinHousehold = `insert into public.household_members(tenant_id,household_id,member_party_id,started_at,ended_at,role)
 values($1,$2,$3,$4,$5,$6)`;

export async function household(db: Client, tenant = A) {
  const id = await party(db, "household", tenant);
  await db.query("insert into public.households(tenant_id,id) values ($1,$2)", [
    tenant,
    id,
  ]);

  return id;
}

export async function kindOf(db: Client, id: string) {
  return (
    await db.query<Record<string, string | null>>(
      `select party_kind,party_kind_source, org_type,legal_name
    from public.parties p left join public.org_profiles o using(tenant_id,id,party_kind)
    where p.id=$1`,
      [id],
    )
  ).rows;
}
