import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client as Database } from "pg";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { readRow } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";

export const ALL_ON = {
  gift: { inApp: true, email: true },
  giftReversal: { inApp: true, email: true },
};

export const ALL_OFF = {
  gift: { inApp: false, email: false },
  giftReversal: { inApp: false, email: false },
};

export const choosing = (
  supportAssignmentId: string,
  membershipId: string,
  changes: JsonObject = {},
) => ({
  supportAssignmentId,
  membershipId,
  expectedVersion: 0,
  updates: ALL_OFF,
  commandId: randomUUID(),
  ...changes,
});

export async function saveUpdates(
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) {
  const saved = await fieldAccountsFor(db, who).service.saveSupportUpdates(
    body,
  );

  if (saved.outcome !== "applied") {
    throw new Error(saved.outcome);
  }

  return saved.version;
}

export async function factsOf(db: Database, tenant: string) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        `SELECT jsonb_build_array(
                  (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id)
                     FROM private.field_support_participants AS p WHERE p.tenant_id = $1),
                  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.participant_id, e.recorded_at)
                     FROM private.field_support_participant_ends AS e WHERE e.tenant_id = $1)) AS "takingPart",
                (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.id)
                   FROM authz.assignment_support_grants AS g WHERE g.tenant_id = $1) AS access,
                (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.legal_entity_id, v.version)
                   FROM private.expense_program_versions AS v WHERE v.tenant_id = $1) AS responsibility,
                (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.membership_id, c.support_assignment_id, c.version)
                   FROM private.field_support_update_choices AS c WHERE c.tenant_id = $1) AS updates,
                jsonb_build_array(
                  (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id)
                     FROM private.field_account_occurrences AS o WHERE o.tenant_id = $1),
                  (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id)
                     FROM private.field_account_entries AS e WHERE e.tenant_id = $1)) AS money`,
        [tenant],
      )
    ).rows[0],
  );
}

type Facts = Awaited<ReturnType<typeof factsOf>>;

export const changedBetween = (before: Facts, after: Facts) =>
  Object.keys(after).filter(
    (fact) => JSON.stringify(after[fact]) !== JSON.stringify(before[fact]),
  );
