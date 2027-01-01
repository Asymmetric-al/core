import type { Client } from "pg";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { missionary, supportAssignment } from "../issue-1133/people-harness";
import type { Org } from "../issue-1133/support-assignment-harness";
import { ZONE, claimantFor } from "../issue-1184/expense-claim-harness";
import {
  dayIn,
  save,
  setZone,
  turningOn,
} from "../issue-1184/expense-program-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import { role, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

export const DENIED = { outcome: "not_permitted_or_not_found" } as const;

export const REUSED = {
  outcome: "semantic_conflict",
  reason: "command_reused",
} as const;

export async function giveEntity(db: Client, who: Staff, entity: string) {
  await role(db, null);
  await db.query(
    `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
     VALUES ($1, $2, 'legal_entity', $3)
     ON CONFLICT (tenant_id, assignment_id, legal_entity_id) DO UPDATE SET withdrawn_at = NULL`,
    [who.tenant, who.assignment, entity],
  );
}

export async function takeEntity(db: Client, who: Staff, entity: string) {
  await role(db, null);

  const { rowCount } = await db.query(
    `UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = clock_timestamp()
      WHERE tenant_id = $1 AND assignment_id = $2 AND legal_entity_id = $3 AND withdrawn_at IS NULL`,
    [who.tenant, who.assignment, entity],
  );

  if (rowCount !== 1) {
    throw new Error("This assignment does not hold the legal entity");
  }
}

export async function staffOf(db: Client, org: Org, entity: string) {
  const who = await staff(db, org, "finance");
  await giveEntity(db, who, entity);

  return who;
}

export async function loginsOf(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT DISTINCT user_id FROM authz.memberships WHERE tenant_id = $1",
    [tenant],
  );

  return readRows(rows).map(({ user_id }) => readText(user_id));
}

export type Place = Awaited<ReturnType<typeof placeIn>>;

async function placeIn(
  db: Client,
  org: Org & { reviewer: Staff },
  name: string,
) {
  const { worker } = await missionary(db, org);

  return {
    ...org,
    x: await supportAssignment(db, org, `${name} support`),
    worker,
    fund: await addFund(db, org, `${name} fund`),
  };
}

export async function openForExpenses(db: Client, at: Place) {
  await setZone(db, at.entity, ZONE);
  const today = await dayIn(db, ZONE);
  await save(db, at.finance, turningOn(at, today));

  return { ...at, today, claimant: await claimantFor(db, at) };
}

export async function twoEntities(db: Client, org: Org) {
  const second = await addEntity(db, org.tenant);
  await grantAllEntities(db, org.finance);
  const neighbour = await staffOf(db, org, second);

  return {
    ...org,
    here: await placeIn(db, { ...org, reviewer: org.finance }, "First"),
    there: await placeIn(
      db,
      { ...org, entity: second, reviewer: neighbour },
      "Second",
    ),
    neighbour,
  };
}

export const twoEntityOrg = async (db: Client) =>
  await twoEntities(db, await oneEntityTenant(db));
