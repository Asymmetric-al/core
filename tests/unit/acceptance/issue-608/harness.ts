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
import { migrated, household, party } from "../issue-570/harness";

export { fixtureIds as id } from "../issue-2677/private-reads-fixture";

export const tenant = id.organization;
export const giver = id.otherDonorRecord;
export const worker = id.otherWorkerRecord;
export const today = "(now() at time zone 'UTC')::date";

export const literal = (s: string | null) =>
  s === null ? "null" : `'${s.replaceAll("'", "''")}'`;

export function list(
  partyId: string | null,
  options: {
    term?: string;
    types?: string[];
    state?: string;
    sort?: string;
    descending?: boolean;
    value?: string | null;
    key?: string;
    limit?: number;
    tenantId?: string;
  } = {},
) {
  return `select * from public.crm_relationship_list('${options.tenantId ?? tenant}',${literal(partyId)},${literal(options.term ?? null)},
${options.types ? `array[${options.types.map(literal).join(",")}]::text[]` : "null"},${literal(options.state ?? "current")},${literal(options.sort ?? "startedAt")},${options.descending ?? false},
${literal(options.value ?? null)},${literal(options.key ?? null)},${options.limit ?? 50})`;
}

export async function legacy(
  db: Client,
  source = giver,
  target: string | null = worker,
  days = 0,
  anonymous = false,
) {
  const key = randomUUID();

  if (anonymous) {
    await db.query(
      "alter table donations drop constraint donations_identity_inputs_check",
    );
  }

  await db.query(
    `insert into donations (tenant_id,id,donor_id,missionary_id,amount,status,intake_format,gift_date,is_anonymous)
values($1,$2,$3,$4,1234,'completed','legacy_header',${today}-$5::int,$6)`,
    [tenant, key, source, target, days, anonymous || null],
  );

  return key;
}

export async function mergedGiver(
  db: Client,
  ending: "login" | "circle" | "missing",
) {
  const middle = await party(db, "person", tenant);
  const survivor = await party(db, "person", tenant);
  const predecessor = await party(db, "person", tenant);
  const elsewhere = await party(db, "person", id.otherOrganization);
  await db.query(
    "update parties set security_level='restricted',security_level_source='manual',public_alias='Withheld' where id in ($1,$2)",
    [predecessor, elsewhere],
  );
  await db.query("update parties set merged_into_party_id=$1 where id=$2", [
    giver,
    predecessor,
  ]);
  await db.query("update parties set merged_into_party_id=$1 where id=$2", [
    middle,
    giver,
  ]);
  await db.query("update parties set merged_into_party_id=$1 where id=$2", [
    survivor,
    middle,
  ]);

  return async () => {
    if (ending !== "login") {
      await db.query("set local statement_timeout='3s'");
      await db.query("set local session_replication_role=replica");
      await db.query("update parties set merged_into_party_id=$1 where id=$2", [
        ending === "circle" ? middle : randomUUID(),
        survivor,
      ]);
      await db.query("set local session_replication_role=origin");

      return;
    }

    await db.query(
      `insert into account_links(tenant_id,party_id,user_id,linked_via)
       values ($1,$2,$3,'account_claim'),($4,$5,$3,'account_claim')`,
      [tenant, survivor, id.foreignStaff, id.otherOrganization, elsewhere],
    );
  };
}

export async function links(db: Client) {
  const home = await household(db, tenant);
  const org = await party(db, "org", tenant);
  await db.query(
    "insert into org_profiles(tenant_id,id,org_type) values ($1,$2,'school')",
    [tenant, org],
  );
  await db.query(
    "insert into household_members(tenant_id,member_party_id,household_id,role) values ($1,$2,$3,'child')",
    [tenant, giver, home],
  );
  await db.query(
    "insert into org_contacts(tenant_id,contact_party_id,org_party_id) values ($1,$2,$3)",
    [tenant, giver, org],
  );
  await db.query(
    `insert into crm_relationships(tenant_id,from_party_id,to_party_id,relationship_type_id,staff_from,relationship_role)
select tenant_id,$2,$3,id,false,'sibling' from crm_relationship_types where tenant_id=$1 and key='family'`,
    [tenant, giver, worker],
  );

  return { home, org };
}

export function graph() {
  const { db, rollback } = migrated();
  const as = asRole(db, id);

  function run(sql: string, who: CallerName = "care") {
    return as("authenticated", callers[who], sql);
  }

  async function read(sql: string, who: CallerName = "care") {
    const result = await run(sql, who);
    expect(result.code, result.message).toBeNull();

    return result.rows;
  }

  const setup = (work: () => Promise<void>) =>
    rollback(async () => {
      await seedPrivateRecords(db);
      await db.query(
        `update parties set party_kind='person',party_kind_source='staff' where tenant_id=$1 and party_kind is null`,
        [tenant],
      );
      await work();
    });

  return { db, read, run, setup };
}
