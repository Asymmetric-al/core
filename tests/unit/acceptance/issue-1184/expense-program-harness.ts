import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client as Database } from "pg";

import type { ExpenseProgramSetup } from "../../../../packages/api/src/field-accounts/expenses/program-answer";
import {
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { supportAssignment } from "../issue-1133/people-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { role, staff } from "../issue-2681/wp8a-rest2a-harness";

export const TABLE = "private.expense_program_versions";
export const ZONE = "America/New_York";

export const RULES = {
  rules_version: 1,
  required: [
    "business_purpose",
    "merchant",
    "incurred_on",
    "amount",
    "currency",
    "paid_by_claimant",
  ],
};

export const NOT_FOUND = { outcome: "not_permitted_or_not_found" };
export const STALE = { outcome: "stale" };

export const REUSED = {
  outcome: "semantic_conflict",
  reason: "command_reused",
};

export const blocked = (reason: string) => ({ outcome: "blocked", reason });
export const NOT_ELIGIBLE = blocked("reviewer_not_eligible");
export const COULD_CLAIM = blocked("reviewer_could_claim");

export const saveArguments = (
  org: { tenant: string; entity: string; reviewer: { assignment: string } },
  startsOn: string,
  changes: JsonObject = {},
) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_expected_version: 0,
  p_expected_time_zone: ZONE,
  p_expected_currency: "usd",
  p_state: "on",
  p_starts_on: startsOn,
  p_reviewer_id: org.reviewer.assignment,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

export type ExpenseOrg = Awaited<ReturnType<typeof expenseOrg>>;

export async function setZone(
  db: Database,
  entity: string,
  zone: string | null,
) {
  await role(db, null);
  await db.query(
    "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
    [entity, zone],
  );
}

export async function confirmEuros(db: Database, entity: string) {
  await role(db, null);
  await db.query(
    `INSERT INTO private.field_account_default_currencies
       (tenant_id, legal_entity_id, version, currency, effective_from,
        confirmed_by, confirmed_by_assignment_id, command_id)
     SELECT tenant_id, legal_entity_id, 2, 'eur', now(),
            confirmed_by, confirmed_by_assignment_id, gen_random_uuid()
       FROM private.field_account_default_currencies
      WHERE legal_entity_id = $1 AND version = 1`,
    [entity],
  );
}

export async function reviewerFor(db: Database, org: { tenant: string }) {
  const who = await staff(db, org, "finance");
  await grantAllEntities(db, who);

  return who;
}

export async function named(db: Database, user: string, name: string | null) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.profiles (id, user_id, display_name) VALUES ($1, $1, $2)
     ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name`,
    [user, name],
  );
}

export async function expenseOrg(db: Database, zone = ZONE) {
  const org = await oneEntityTenant(db);
  await setZone(db, org.entity, zone);
  const reviewer = await reviewerFor(db, org);
  const x = await supportAssignment(db, org, "Assignment X");

  return { ...org, reviewer, x, zone };
}

export async function committedExpenseOrg(
  db: Database,
  quiet: Awaited<ReturnType<typeof oneEntityTenant>>,
  users: string[],
) {
  await db.query("BEGIN");

  try {
    await setZone(db, quiet.entity, ZONE);
    const reviewer = await reviewerFor(db, quiet);
    users.push(reviewer.user);
    await supportAssignment(db, quiet, "Assignment X");
    await db.query("COMMIT");

    return { ...quiet, reviewer };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function dayIn(db: Database, zone: string, plus = 0) {
  await role(db, null);

  return readText(
    readRow(
      (
        await db.query(
          "SELECT ((clock_timestamp() AT TIME ZONE $1)::date + $2::int)::text AS day",
          [zone, plus],
        )
      ).rows[0],
    ).day,
  );
}

export const turningOn = (
  org: { entity: string; reviewer: { assignment: string }; zone?: string },
  startsOn: string,
  changes: JsonObject = {},
) => ({
  legalEntityId: org.entity,
  expectedVersion: 0,
  expectedTimeZone: org.zone ?? ZONE,
  expectedCurrency: "usd",
  state: "on",
  startsOn,
  reviewerId: org.reviewer.assignment,
  commandId: randomUUID(),
  ...changes,
});

export const turningOff = (
  org: { entity: string },
  expectedVersion: number,
  changes: JsonObject = {},
) => ({
  legalEntityId: org.entity,
  expectedVersion,
  state: "off",
  commandId: randomUUID(),
  ...changes,
});

export const save = async (
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) => await fieldAccountsFor(db, who).service.saveExpenseProgram(body);

export async function setupOf(
  db: Database,
  who: FieldAccountCaller,
  legalEntityId?: string,
): Promise<ExpenseProgramSetup> {
  const read = await fieldAccountsFor(db, who).service.readExpenseProgram(
    legalEntityId ? { legalEntityId } : {},
  );

  if (read.outcome !== "found" || read.answer.setup === null) {
    throw new Error(read.outcome);
  }

  return read.answer.setup;
}

export async function storedVersions(db: Database, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT legal_entity_id, version::int, state, starts_on::text, time_zone, currency,
                currency_version::int, rules, reviewer_assignment_id, recorded_by,
                recorded_by_assignment_id, command_id
           FROM private.expense_program_versions WHERE tenant_id = $1 ORDER BY version`,
        [tenant],
      )
    ).rows,
  );
}

export async function auditsOf(db: Database, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT user_id, action, resource_type, resource_id, details
           FROM public.audit_logs WHERE tenant_id = $1 AND action LIKE 'expense%'
          ORDER BY (details->>'version')::int`,
        [tenant],
      )
    ).rows,
  );
}

export async function plantVersion(
  db: Database,
  org: ExpenseOrg,
  version: number,
  startsOn: string,
  changes: JsonObject = {},
) {
  const row = {
    state: "on",
    currency: "usd",
    currency_version: 1,
    rules: RULES,
    reviewer: org.reviewer.assignment,
    recorded_at: null,
    ...changes,
  };

  await role(db, null);
  await db.query(
    `INSERT INTO private.expense_program_versions (
       tenant_id, legal_entity_id, version, state, starts_on, time_zone, currency, currency_version,
       rules, reviewer_assignment_id, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
     VALUES ($1, $2, $3, $4, $5, 'America/New_York', $6, $7, $8, $9, COALESCE($12::timestamptz, now()), $10, $11, gen_random_uuid())`,
    [
      org.tenant,
      org.entity,
      version,
      row.state,
      startsOn,
      row.currency,
      row.currency_version,
      row.rules === null ? null : JSON.stringify(row.rules),
      row.reviewer,
      org.finance.user,
      org.finance.assignment,
      row.recorded_at,
    ],
  );
}

export async function versionOn(
  db: Database,
  org: { tenant: string; entity: string },
  day: string,
) {
  await role(db, null);

  const { version } = readRow(
    (
      await db.query(
        "SELECT private.expense_program_version_on($1, $2, $3)::int AS version",
        [org.tenant, org.entity, day],
      )
    ).rows[0],
  );

  return version === null ? null : readInteger(version);
}

export async function environment(db: Database, kind: string | null) {
  await role(db, null);

  if (kind === null) {
    await db.query(
      "ALTER TABLE platform.environment DISABLE TRIGGER environment_marker_forward_only",
    );
    await db.query("DELETE FROM platform.environment");
  } else {
    await db.query("UPDATE platform.environment SET kind = $1", [kind]);
  }
}

export async function moveRight(
  db: Database,
  capability: string,
  bundle = "nobody",
) {
  await role(db, null);

  const { rows } = await db.query<{ body: string }>(
    "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS body",
  );

  const body = rows[0]?.body ?? "";

  const moved = body.replace(
    `('staff_finance', '${capability}')`,
    `('${bundle}', '${capability}')`,
  );

  if (moved === body) {
    throw new Error(`staff_finance does not hold ${capability}`);
  }

  await db.query(moved);
}
