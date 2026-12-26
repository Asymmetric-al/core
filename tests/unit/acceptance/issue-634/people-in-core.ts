import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import {
  MATCHES,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { fileOf } from "../issue-2561/people";

export interface CorePerson {
  readonly id?: string;
  readonly name?: string | null;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly type?: string | null;
  readonly organization?: string | null;
  readonly address?: JsonObject | null;
  readonly level?: string;
  readonly doNotContact?: boolean;
}

export async function addPeople(
  db: Client,
  tenant: string,
  people: readonly CorePerson[],
): Promise<readonly string[]> {
  const rows = people.map((person) => ({
    level: "standard",
    name: "Ana Reyes",
    email: null,
    phone: null,
    type: "individual",
    organization: null,
    address: null,
    doNotContact: false,
    ...person,
    id: person.id ?? randomUUID(),
  }));

  const given = JSON.stringify(rows);

  await db.query(
    `insert into public.parties (id, tenant_id, display_name, security_level, public_alias)
     select id, $1, coalesce(name, 'Nobody'), level,
            case when level in ('restricted', 'high_risk') then 'Quiet Helper' end
       from jsonb_to_recordset($2::jsonb) as p (id uuid, name text, level text)`,
    [tenant, given],
  );
  await db.query(
    `insert into public.donors (tenant_id, party_id, name, email, phone, type, organization, address, do_not_contact)
     select $1, id, name, email, phone, type, organization, address, "doNotContact"
       from jsonb_to_recordset($2::jsonb)
         as p (id uuid, name text, email text, phone text, type text, organization text, address jsonb, "doNotContact" boolean)`,
    [tenant, given],
  );

  return rows.map(({ id }) => id);
}

export async function linkLogin(
  db: Client,
  tenant: string,
  party: string,
  user: string,
) {
  await db.query(
    "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
    [tenant, user, party],
  );
}

export async function mergeAway(
  db: Client,
  tenant: string,
  merged: readonly string[],
  surviving: string,
) {
  await db.query(
    `insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id)
     select $1, gone.id, stays.id
       from public.donors as gone, public.donors as stays
      where gone.party_id = any ($2::uuid[]) and stays.party_id = $3`,
    [tenant, merged, surviving],
  );
}

export async function runningCheck(world: World) {
  await turnOn(world);
  const s = stage(world);

  const confirmed = saved(
    await s.commands.confirmColumns(s.caller(), {
      ...target(await toColumns(s, fileOf(["Fresh"]), 1)),
      columns: MATCHES,
    }),
  );

  await startCheck(s, target(confirmed));

  return { s, importId: confirmed.id };
}
