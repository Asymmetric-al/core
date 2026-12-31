import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client as Database } from "pg";

import { fieldAccountsFor } from "./field-accounts-harness";
import { creation } from "./support-assignment-harness";
import type { Org } from "./support-assignment-harness";
import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { role, worker } from "../issue-2681/wp8a-rest2a-harness";

export const PEOPLE_TABLES = [
  "private.field_support_participants",
  "private.field_support_participant_ends",
  "authz.assignment_support_grants",
] as const;

export const WORKER_NAME = "Rest1 worker";

export type Missionary = Awaited<ReturnType<typeof missionary>>;

export async function partyOf(db: Database, workerId: string) {
  await role(db, null);

  return readText(
    readRow(
      (
        await db.query(
          "SELECT party_id FROM public.missionaries WHERE id = $1",
          [workerId],
        )
      ).rows[0],
    ).party_id,
  );
}

export async function linkLogin(
  db: Database,
  tenant: string,
  user: string,
  party: string,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
     VALUES ($1, $2, $3, 'invitation')`,
    [tenant, user, party],
  );
}

export async function missionary(
  db: Database,
  org: Parameters<typeof worker>[1],
  level: Parameters<typeof worker>[2] = "standard",
) {
  const workerId = await worker(db, org, level);
  const party = await partyOf(db, workerId);
  const who = await signedUp(db, org.tenant, "missionary");
  await linkLogin(db, org.tenant, who.user, party);

  return { ...who, worker: workerId, party };
}

export async function supportAssignment(
  db: Database,
  org: Pick<Org, "entity" | "finance">,
  label: string,
) {
  const { service } = fieldAccountsFor(db, org.finance);
  const listed = await service.listSupportAssignments({});

  const confirmed =
    listed.outcome === "found" &&
    listed.page.legalEntities.some(
      ({ id, confirmedCurrency }) =>
        id === org.entity && confirmedCurrency !== null,
    );

  const made = await service.createSupportAssignment(
    creation(org.entity, {
      label,
      confirmCurrency: !confirmed,
      currencyVersion: confirmed ? 1 : 0,
    }),
  );

  if (made.outcome !== "applied") {
    throw new Error(made.outcome);
  }

  return made.supportAssignmentId;
}

export async function peopleOrg(db: Database) {
  const org = await oneEntityTenant(db);

  return {
    ...org,
    x: await supportAssignment(db, org, "Assignment X"),
    y: await supportAssignment(db, org, "Assignment Y"),
  };
}

export const adding = (
  supportAssignmentId: string,
  workerId: string,
  changes: JsonObject = {},
) => ({
  action: "add",
  supportAssignmentId,
  workerId,
  associate: true,
  giveAccess: true,
  commandId: randomUUID(),
  ...changes,
});

export const ending = (
  supportAssignmentId: string,
  participantId: string,
  changes: JsonObject = {},
) => ({
  action: "end_association",
  supportAssignmentId,
  participantId,
  reason: "no_longer_takes_part",
  commandId: randomUUID(),
  ...changes,
});

export const withdrawing = (
  supportAssignmentId: string,
  membershipId: string,
  grantVersion: string,
  changes: JsonObject = {},
) => ({
  action: "withdraw_access",
  supportAssignmentId,
  membershipId,
  grantVersion,
  commandId: randomUUID(),
  ...changes,
});

export async function effectsOf(db: Database, tenants: string[]) {
  await role(db, null);

  const row = readRow(
    (
      await db.query(
        `SELECT (SELECT count(*)::int FROM private.field_support_participants WHERE tenant_id = ANY($1::uuid[])) AS associations,
                (SELECT count(*)::int FROM private.field_support_participant_ends WHERE tenant_id = ANY($1::uuid[])) AS ends,
                (SELECT count(*)::int FROM authz.assignment_support_grants WHERE tenant_id = ANY($1::uuid[]) AND withdrawn_at IS NULL) AS live,
                (SELECT count(*)::int FROM authz.assignment_support_grants WHERE tenant_id = ANY($1::uuid[]) AND withdrawn_at IS NOT NULL) AS withdrawn,
                (SELECT count(*)::int FROM public.audit_logs WHERE tenant_id = ANY($1::uuid[]) AND action ~ '^field_support_(participant|access)_') AS audits,
                (SELECT count(*)::int FROM public.crm_command_logs WHERE tenant_id = ANY($1::uuid[]) AND action ~ '^field_accounts[.]people[.]') AS receipts`,
        [tenants],
      )
    ).rows[0],
  );

  return Object.fromEntries(
    Object.entries(row).map(([name, count]) => [name, readInteger(count)]),
  );
}

export async function auditsOf(db: Database, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT user_id, action, resource_type, resource_id, details
           FROM public.audit_logs
          WHERE tenant_id = $1 AND action ~ '^field_support_(participant|access)_'
          ORDER BY created_at, action`,
        [tenant],
      )
    ).rows,
  );
}

export async function plantAssociation(
  db: Database,
  org: Pick<Org, "tenant" | "entity" | "finance">,
  supportAssignmentId: string,
  party: string,
  startsAt: string,
  id: string = randomUUID(),
) {
  await role(db, null);

  return readRowId(
    (
      await db.query(
        `INSERT INTO private.field_support_participants
           (tenant_id, legal_entity_id, support_assignment_id, party_id, starts_at,
            command_id, recorded_at, recorded_by, recorded_by_assignment_id, id)
         VALUES ($1, $2, $3, $4, $5, gen_random_uuid(), now(), $6, $7, $8) RETURNING id`,
        [
          org.tenant,
          org.entity,
          supportAssignmentId,
          party,
          startsAt,
          org.finance.user,
          org.finance.assignment,
          id,
        ],
      )
    ).rows[0],
  );
}

export async function plantEnd(
  db: Database,
  org: Pick<Org, "tenant" | "entity" | "finance">,
  supportAssignmentId: string,
  participant: string,
  endsAt: string,
  { reason = "no_longer_takes_part", recordedAt = "now" } = {},
) {
  await role(db, null);
  await db.query(
    `INSERT INTO private.field_support_participant_ends
       (participant_id, tenant_id, legal_entity_id, support_assignment_id, ends_at, reason,
        command_id, recorded_at, recorded_by, recorded_by_assignment_id)
     VALUES ($1, $2, $3, $4, $5, $8, gen_random_uuid(), $9, $6, $7)`,
    [
      participant,
      org.tenant,
      org.entity,
      supportAssignmentId,
      endsAt,
      org.finance.user,
      org.finance.assignment,
      reason,
      recordedAt,
    ],
  );

  return participant;
}

export async function currentGrantVersion(
  db: Database,
  support: string,
  membership: string,
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT grant_version FROM authz.assignment_support_grants
       WHERE support_assignment_id = $1 AND membership_id = $2 AND withdrawn_at IS NULL`,
    [support, membership],
  );

  return readText(readRow(rows[0]).grant_version);
}
