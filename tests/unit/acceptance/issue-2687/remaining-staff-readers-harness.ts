import { randomUUID } from "node:crypto";

import type pg from "pg";

import { linkLogin } from "../issue-1133/people-harness";
import { role } from "../issue-2681/wp8a-rest1-harness";

export type Protection = {
  level: "standard" | "sensitive" | "restricted" | "high_risk";
  alias: string | null;
  unpublished: boolean;
};

export async function protectedPerson(
  db: pg.Client,
  tenant: string,
  user: string,
  { level, alias, unpublished }: Protection,
) {
  const party = randomUUID();
  await role(db, null);
  await db.query(
    `insert into public.parties (id, tenant_id, display_name, security_level, security_level_source, public_alias, do_not_publish, party_kind, party_kind_source)
     values ($1, $2, 'Party Record Name', $3, 'manual', $4, $5, 'person', 'staff')`,
    [party, tenant, level, alias, unpublished],
  );
  await linkLogin(db, tenant, user, party);

  return party;
}

export async function withholdLogin(
  db: pg.Client,
  tenant: string,
  user: string,
) {
  await role(db, null);
  await db.query(
    "insert into private.withheld_logins (tenant_id, user_id) values ($1, $2)",
    [tenant, user],
  );
}
