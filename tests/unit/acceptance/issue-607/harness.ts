import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { z } from "zod";
import { A, party } from "../issue-570/harness";

export const actor = "11111111-1111-1111-1111-111111111111";
export const staff = "22000000-0000-0000-0000-000000000100";
export const start = "2025-01-01T00:00:00Z";

export const insert = `insert into public.crm_relationships
  (tenant_id,from_party_id,to_party_id,relationship_type_id,staff_from,relationship_role,is_primary)
  select tenant_id,$3,$4,id,requires_staff_from,$5,$6 from public.crm_relationship_types where tenant_id=$1 and key=$2`;

export const answer = z.strictObject({
  outcome: z.string(),
  relationshipId: z.uuid().optional(),
  previousRelationshipId: z.uuid().optional(),
});

export function commands(
  db: Client,
  tenant = A,
  profile: string | null = actor,
) {
  async function call(fn: string, args: unknown[], event: string) {
    const params = [tenant, ...args, profile, event, "crm_record"];
    const slots = params.map((_, i) => `$${i + 1}`).join(",");
    await db.query("set local role tenant_guard");
    await db.query("select set_config('app.current_tenant_id',$1,true)", [
      tenant,
    ]);

    const { rows } = await db.query(
      `select tenant_guard.${fn}(${slots}) result`,
      params,
    );

    await db.query("reset role");

    return z.object({ result: answer }).parse(rows[0]).result;
  }

  return {
    add: (
      key: string,
      from: string | null,
      to: string | null,
      role: string | null = null,
      primary = false,
      at: string | null = start,
      event: string = randomUUID(),
    ) =>
      call("add_crm_relationship", [key, from, to, role, primary, at], event),
    end: (id: string, at: string | null = null, event: string = randomUUID()) =>
      call("end_crm_relationship", [id, at], event),
    change: (
      id: string,
      role: string | null,
      primary: boolean | null = null,
      event: string = randomUUID(),
    ) => call("change_crm_relationship_role", [id, role, primary], event),
  };
}

export const added = z.strictObject({
  outcome: z.literal("added"),
  relationshipId: z.uuid(),
});

export async function importedPerson(db: Client) {
  const person = await party(db, "person");
  const donor = randomUUID();
  const email = `${donor}@example.test`;
  const batch = randomUUID();
  await db.query(
    `insert into donors(tenant_id,id,party_id,name,email,type)
     values ($1,$2,$3,'Imported donor',$4,'individual')`,
    [A, donor, person, email],
  );
  await db.query(
    `insert into private.import_batches
       (tenant_id,id,source,request_id,object_key,created_by,actor_id,assignment_id,state,committed_at)
     values ($1::uuid,$2::uuid,'legacy',gen_random_uuid(),$1::uuid::text||'/'||$2::uuid::text||'/input.ndjson',
             $3,$3,gen_random_uuid(),'committed',now())`,
    [A, batch, actor],
  );
  await db.query(
    `insert into private.import_bindings
       (tenant_id,source,external_id,kind,row_hash,batch_id,row_no,target_id,party_id)
     values ($1,'legacy',$2,'donor',repeat('a',64),$3,1,$4,$5)`,
    [A, donor, batch, donor, person],
  );

  return { person, donor, email, batch };
}
