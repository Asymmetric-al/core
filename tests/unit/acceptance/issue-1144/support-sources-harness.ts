import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import {
  callFieldAccounts,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { creation } from "../issue-1133/support-assignment-harness";
import type { Org } from "../issue-1133/support-assignment-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";

export const TABLE = "private.field_support_sources";

export type Kind = "fund" | "missionary";

export const source = (kind: Kind, id: string, version = 0) => ({
  kind,
  id,
  version,
});

export async function assignmentFor(
  db: Client,
  org: Pick<Org, "entity"> & { finance: FieldAccountCaller },
  label: string,
  first = true,
) {
  const made = await fieldAccountsFor(
    db,
    org.finance,
  ).service.createSupportAssignment(
    creation(org.entity, {
      label,
      confirmCurrency: first,
      currencyVersion: first ? 0 : 1,
    }),
  );

  if (made.outcome !== "applied") {
    throw new Error(made.outcome);
  }

  return made.supportAssignmentId;
}

export const setting = (
  entity: string,
  supportAssignmentId: string | null,
  sources: ReturnType<typeof source>[],
  changes: JsonObject = {},
) => ({
  legalEntityId: entity,
  supportAssignmentId,
  sources,
  commandId: randomUUID(),
  ...changes,
});

export const settingArguments = (
  org: { tenant: string; entity: string },
  supportAssignmentId: string | null,
  sources: ReturnType<typeof source>[],
  changes: JsonObject = {},
) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_support_assignment_id: supportAssignmentId,
  p_sources: sources,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

export const setDirectly = async (
  db: Client,
  who: FieldAccountCaller,
  args: JsonObject,
) => await callFieldAccounts(db, who, "set_field_support_source", args);

export async function linksOf(db: Client, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT target_kind AS kind, COALESCE(fund_id, missionary_id) AS id, version::int AS version,
                support_assignment_id AS counts_for, effective_from = '-infinity' AS from_the_start,
                effective_from = recorded_at AS from_the_save
           FROM private.field_support_sources WHERE tenant_id = $1
          ORDER BY recorded_at, command_line`,
        [tenant],
      )
    ).rows,
  );
}

export async function linkAt(
  db: Client,
  tenant: string,
  target: { kind: Kind; id: string },
  at: string,
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT support_assignment_id AS counts_for
       FROM private.field_support_target_link($1, $2, $3, $4::timestamptz)`,
    [tenant, target.kind, target.id, at],
  );

  return rows[0] === undefined ? undefined : readRow(rows[0]).counts_for;
}

export async function committed<T>(db: Client, run: () => Promise<T>) {
  await db.query("BEGIN");

  try {
    const result = await run();
    await db.query("COMMIT");

    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
