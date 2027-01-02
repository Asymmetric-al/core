import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { plantSchedule } from "../issue-1217/records-harness";
import {
  begun,
  prepared,
  scope,
  workedThrough,
} from "../issue-1219/opening-shadow-harness";
import type { OwnScope, ShadowOrg } from "../issue-1219/opening-shadow-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";

export const START = "20270357366982_al1221_start_field_accounts.sql";

export async function sampleSchedules(db: Client) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT purpose FROM private.field_records_purposes
      WHERE purpose NOT IN ('expense_program','expense_claim','reimbursement_payment',
                            'reimbursement_package','support_publication','support_notice_choice')`,
  );

  for (const row of rows) {
    await plantSchedule(db, readText(readRow(row).purpose));
  }
}

export async function review(
  db: Client,
  org: OwnScope,
  manifestId: string,
  shadowId: string,
  version: number,
) {
  const sealed = await fieldAccountsFor(
    db,
    org.finance,
  ).service.prepareReadiness({
    ...scope(org),
    manifestId,
    shadowId,
    expectedVersion: version,
    commandId: randomUUID(),
  });

  if (sealed.outcome !== "applied") {
    throw new Error(`Could not seal the review: ${JSON.stringify(sealed)}`);
  }

  return {
    ...scope(org),
    readinessId: sealed.readinessId,
    readinessSha256: sealed.readinessSha256,
    commandId: randomUUID(),
  };
}

export async function reviewed(db: Client, org: OwnScope) {
  const opening = await prepared(db, org);
  const shadowId = await begun(db, org, opening);
  const result = await workedThrough(db, org, shadowId);

  if (result.outcome !== "finished") {
    throw new Error("The comparison did not finish");
  }

  const command = await review(db, org, opening.manifestId, shadowId, 0);

  return { opening, shadowId, command };
}

export async function startFacts(db: Client, org: ShadowOrg) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT (SELECT count(*)::int FROM private.field_account_starts WHERE tenant_id = $1) AS starts,
            (SELECT count(*)::int FROM public.audit_logs WHERE tenant_id = $1 AND action = 'field_accounts_started') AS audits,
            (SELECT count(*)::int FROM private.field_account_occurrences WHERE tenant_id = $1) AS occurrences,
            (SELECT count(*)::int FROM private.field_account_gift_work WHERE tenant_id = $1) AS queued,
            (SELECT count(*)::int FROM private.field_account_closes WHERE tenant_id = $1) AS closes,
            (SELECT count(*)::int FROM private.field_account_opening_shadow_results WHERE tenant_id = $1) AS comparisons,
            (SELECT count(*)::int FROM private.field_account_opening_shadow_gifts WHERE tenant_id = $1) AS working,
            (SELECT count(*)::int FROM private.field_account_opening_shadow_lines WHERE tenant_id = $1) AS lines,
            (SELECT started_at IS NOT NULL FROM private.field_accounts_started_at($1,$2,'usd')) AS active,
            (SELECT manifest_id FROM private.field_account_opening($1,$2,'usd')) AS manifest,
            (SELECT captured_cursor::int FROM private.field_account_opening($1,$2,'usd')) AS cursor,
            (SELECT jsonb_object_agg(field_account_id, amount_minor)
               FROM private.field_account_opening_positions($1,$2,'usd')) AS positions,
            private.field_account_opening_faults($1,$2,'usd',true) AS faults`,
    [org.tenant, org.entity],
  );

  return readRow(rows[0]);
}
