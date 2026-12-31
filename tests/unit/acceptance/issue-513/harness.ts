import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { z } from "zod";

import { asServiceWithin } from "../issue-2547/database-world";
import { addPerson } from "../issue-2569/live-people";

export async function organization(db: Client) {
  const id = randomUUID();
  await db.query(
    "insert into public.tenants(id,name,slug) values ($1,'Search',$2)",
    [id, `search-${id}`],
  );

  return id;
}

export async function anchor(db: Client, tenant: string) {
  const { rows } = await db.query(
    "select id from private.crm_duplicate_scans where tenant_id=$1",
    [tenant],
  );

  return z.object({ id: z.guid() }).parse(rows[0]).id;
}

export async function due(db: Client, limit = 100) {
  await db.query("set local role service_role");

  const { rows } = await db.query(
    "select * from public.crm_duplicate_scans_due($1)",
    [limit],
  );

  await db.query("reset role");

  return z
    .array(z.strictObject({ scan_id: z.guid() }))
    .parse(rows)
    .map((row) => row.scan_id);
}

export async function finishExistingSearches(db: Client) {
  await due(db);
  await db.query(
    "update private.crm_duplicate_scans set last_finished_at=now()",
  );
}

export const scan = async (db: Client, id: string, limit = 50) =>
  await asServiceWithin(db, "scan_crm_duplicates", {
    p_scan_id: id,
    p_limit: limit,
  });

export const filed = (
  high = 0,
  possible = 0,
  low = 0,
  more = false,
  crowded = 0,
) => ({
  data: { filed: { high, possible, low }, more, crowded },
});

export async function share(
  db: Client,
  tenant: string,
  party: string,
  email: string,
  daysAgo = 1,
) {
  await db.query(
    "insert into public.crm_shared_mailboxes(tenant_id,party_id,email_normalized,identity,created_at) values ($1,$2,private.crm_email_key($3),$4,now()-$5*interval '1 day')",
    [tenant, party, email, randomUUID(), daysAgo],
  );
}

export const person = {
  name: "Jordan Hale",
  phone: "(650) 555-0100",
  address: { street: "10 Oak", zip: "A1 3BB" },
};

export async function matching(db: Client, tenant: string) {
  const a = await addPerson(db, tenant, person);
  const b = await addPerson(db, tenant, { ...person, phone: "6505550100" });

  return { a, b };
}

export async function candidates(db: Client, tenant: string) {
  const { rows } = await db.query<{
    confidence: string;
    signals: string[];
    status: string;
    a: string;
    b: string;
  }>(
    `select c.confidence,c.signals,c.status, a.party_id as a,b.party_id as b
       from public.donor_merge_candidates c
       join public.donors a on a.id=c.existing_donor_id
       join public.donors b on b.id=c.incoming_donor_id
      where c.tenant_id=$1 order by c.confidence`,
    [tenant],
  );

  return rows;
}

export async function mergeParty(
  db: Client,
  tenant: string,
  id: string,
  survivor: string,
) {
  await db.query(
    "update public.parties set party_kind='person', party_kind_source='staff' where tenant_id=$1 and id in ($2,$3)",
    [tenant, id, survivor],
  );
  await db.query(
    "update public.parties set merged_into_party_id=$3 where tenant_id=$1 and id=$2",
    [tenant, id, survivor],
  );
}
