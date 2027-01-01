import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client as Database } from "pg";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  expense,
  send,
  sentExpense,
  written,
} from "../issue-1184/expense-claim-harness";
import { readRows } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";

type Reviewed = {
  x: string;
  today: string;
  claimant: FieldAccountCaller;
  reviewer: FieldAccountCaller;
};

export async function sentAgain(
  db: Database,
  org: Reviewed,
  earlier: { claimId: string; version: number },
  changes: JsonObject = {},
) {
  const { claimId } = earlier;
  await written(
    db,
    org.claimant,
    expense(org, { claimId, expectedVersion: earlier.version, ...changes }),
  );

  return await send(db, org.claimant, claimId, earlier.version + 1);
}

export async function waiting(
  db: Database,
  org: Reviewed,
  changes: JsonObject = {},
) {
  const claimId = await written(db, org.claimant, expense(org, changes));
  await send(db, org.claimant, claimId, 1);

  return await sentExpense(db, org.reviewer, claimId);
}

export const cardPaid = (
  {
    submissionId,
    claimId,
    version,
  }: { submissionId: string; claimId: string; version: number },
  amountMinor: number,
  changes: JsonObject = {},
) => ({
  submissionId,
  claimId,
  version,
  paidBy: "organization_card",
  status: "posted",
  currency: "usd",
  amountMinor,
  commandId: randomUUID(),
  ...changes,
});

export const find = async (
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) => await fieldAccountsFor(db, who).service.disputeExpensePayer(body);

export async function findings(db: Database, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT f.version::int, f.currency, f.amount_minor::int, f.evidence,
            d.disposition, d.recorded_by, d.recorded_by_assignment_id, d.command_id
       FROM private.expense_card_findings AS f
       JOIN private.expense_decisions AS d USING (tenant_id, claim_id, version, item)
      WHERE f.tenant_id = $1
      ORDER BY d.recorded_at`,
    [tenant],
  );

  return readRows(rows);
}
