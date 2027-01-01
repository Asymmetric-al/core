import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client as Database } from "pg";

import type {
  ReimbursementSection,
  ReimbursementsAnswer,
} from "../../../../packages/api/src/field-accounts/reimbursements/answer";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  ZONE,
  claimantFor,
  decide,
  expense,
  send,
  sentExpense,
  written,
} from "../issue-1184/expense-claim-harness";
import {
  dayIn,
  expenseOrg,
  plantVersion,
} from "../issue-1184/expense-program-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";

export const PAYMENT_TABLES = [
  "private.reimbursement_packages",
  "private.reimbursement_package_items",
  "private.reimbursement_execution_claims",
  "private.reimbursement_handoff_coverage",
  "private.external_payment_occurrences",
  "private.reimbursement_payment_coverage",
] as const;

export type PayingOrg = {
  tenant: string;
  entity: string;
  x: string;
  today: string;
  claimant: FieldAccountCaller;
  reviewer: FieldAccountCaller;
  finance: FieldAccountCaller;
};

export async function longOpenOrg(db: Database) {
  const org = await expenseOrg(db);
  await plantVersion(db, org, 1, await dayIn(db, ZONE, -30), {
    recorded_at: "2026-02-20T15:00:00Z",
  });

  return {
    ...org,
    today: await dayIn(db, ZONE),
    claimant: await claimantFor(db, org),
  };
}

export async function owedFor(db: Database, claimId: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT o.id
       FROM private.reimbursement_obligations AS o
       JOIN private.approved_expense_snapshots AS s ON s.id = o.approved_snapshot_id
      WHERE s.claim_id = $1`,
    [claimId],
  );

  return readText(readRow(rows[0]).id);
}

export async function approvedExpense(
  db: Database,
  org: PayingOrg,
  changes: JsonObject = {},
  who = org.claimant,
) {
  const claimId = await written(db, who, expense(org, changes));
  await send(db, who, claimId, 1);
  const { submissionId } = await sentExpense(db, org.reviewer, claimId);
  const decided = await decide(db, org.reviewer, submissionId);

  if (decided.outcome !== "applied") {
    throw new Error(JSON.stringify(decided));
  }

  return { claimId, amountId: await owedFor(db, claimId) };
}

export const preparing = (
  org: { entity: string },
  amountIds: readonly string[],
  changes: JsonObject = {},
) => ({
  legalEntityId: org.entity,
  amountIds: [...amountIds],
  commandId: randomUUID(),
  ...changes,
});

export const prepare = async (
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) => await fieldAccountsFor(db, who).service.prepareReimbursementPackage(body);

export async function prepared(
  db: Database,
  org: PayingOrg,
  amountIds: readonly string[],
) {
  const answer = await prepare(db, org.finance, preparing(org, amountIds));

  if (answer.outcome !== "applied") {
    throw new Error(JSON.stringify(answer));
  }

  return answer.packageId;
}

export const releasing = (
  org: { today: string },
  packageId: string,
  changes: JsonObject = {},
) => ({
  packageId,
  handedTo: "Payroll office",
  method: "sent_file",
  handedOn: org.today,
  reference: null,
  commandId: randomUUID(),
  ...changes,
});

export const release = async (
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) => await fieldAccountsFor(db, who).service.releaseReimbursementPackage(body);

export async function handedOver(
  db: Database,
  org: PayingOrg,
  amountIds: readonly string[],
) {
  const packageId = await prepared(db, org, amountIds);
  const answer = await release(db, org.finance, releasing(org, packageId));

  if (answer.outcome !== "applied") {
    throw new Error(JSON.stringify(answer));
  }

  return packageId;
}

export const paying = (
  org: { today: string },
  amounts: Readonly<Record<string, number>>,
  changes: JsonObject = {},
) => ({
  kind: "payment",
  amounts: Object.entries(amounts).map(([amountId, amountMinor]) => ({
    amountId,
    amountMinor,
  })),
  overpaidMinor: 0,
  happenedOn: org.today,
  reference: `Transfer ${randomUUID().slice(0, 8)}`,
  commandId: randomUUID(),
  ...changes,
});

export const returning = (
  org: { today: string },
  recordId: string,
  amounts: Readonly<Record<string, number>>,
  changes: JsonObject = {},
) => ({
  kind: "return",
  recordId,
  amounts: Object.entries(amounts).map(([amountId, amountMinor]) => ({
    amountId,
    amountMinor,
  })),
  happenedOn: org.today,
  reference: `Returned ${randomUUID().slice(0, 8)}`,
  commandId: randomUUID(),
  ...changes,
});

export const correcting = (recordId: string, changes: JsonObject = {}) => ({
  kind: "correction",
  recordId,
  commandId: randomUUID(),
  ...changes,
});

export const record = async (
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) => await fieldAccountsFor(db, who).service.recordReimbursementPayment(body);

export async function recorded(
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) {
  const answer = await record(db, who, body);

  if (answer.outcome !== "applied") {
    throw new Error(JSON.stringify(answer));
  }

  return answer.recordId;
}

export async function reimbursements(
  db: Database,
  who: FieldAccountCaller,
  section: ReimbursementSection,
  before?: string,
): Promise<ReimbursementsAnswer> {
  const read = await fieldAccountsFor(db, who).service.listReimbursements(
    before ? { section, before } : { section },
  );

  if (read.outcome !== "found") {
    throw new Error(read.outcome);
  }

  return read.answer;
}

export async function togetherWith(
  db: Database,
  who: FieldAccountCaller,
  amountId: string,
): Promise<ReimbursementsAnswer> {
  const read = await fieldAccountsFor(db, who).service.listReimbursements({
    with: amountId,
  });

  if (read.outcome !== "found") {
    throw new Error(read.outcome);
  }

  return read.answer;
}

export async function sectionsOf(
  db: Database,
  who: FieldAccountCaller,
  amountId: string,
) {
  const found: string[] = [];

  for (const section of [
    "attention",
    "ready",
    "waiting",
    "recorded",
  ] as const) {
    const { amounts } = await reimbursements(db, who, section);

    if (amounts.some((one) => one.amountId === amountId)) {
      found.push(section);
    }
  }

  return found;
}

export async function reimbursementOf(
  db: Database,
  who: FieldAccountCaller,
  amountId: string,
) {
  const [section] = await sectionsOf(db, who, amountId);

  if (
    section !== "attention" &&
    section !== "ready" &&
    section !== "waiting" &&
    section !== "recorded"
  ) {
    throw new Error("No section shows this amount");
  }

  const { amounts } = await reimbursements(db, who, section);
  const found = amounts.find((one) => one.amountId === amountId);

  if (!found) {
    throw new Error("The section no longer shows this amount");
  }

  return { section, ...found };
}

export async function packages(
  db: Database,
  who: FieldAccountCaller,
  scope: JsonObject = {},
) {
  const read = await fieldAccountsFor(
    db,
    who,
  ).service.listReimbursementPackages(scope);

  if (read.outcome !== "found") {
    throw new Error(read.outcome);
  }

  return read.answer;
}

export async function paymentRows(db: Database, tenant: string) {
  await role(db, null);
  const counts: number[] = [];

  for (const table of PAYMENT_TABLES) {
    const { rows } = await db.query<{ rows: number }>(
      `SELECT count(*)::int AS rows FROM ${table} WHERE tenant_id = $1`,
      [tenant],
    );

    counts.push(rows[0]?.rows ?? 0);
  }

  return counts;
}

export async function paymentAudits(db: Database, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT user_id, action, resource_type, resource_id, details
           FROM public.audit_logs
          WHERE tenant_id = $1 AND action LIKE 'reimbursement%'
          ORDER BY created_at, action`,
        [tenant],
      )
    ).rows,
  );
}

export const releaseArguments = (
  org: { tenant: string; today: string },
  packageId: string,
  changes: JsonObject = {},
) => ({
  p_tenant_id: org.tenant,
  p_package_id: packageId,
  p_handed_to: "Payroll office",
  p_method: "sent_file",
  p_handed_on: org.today,
  p_reference: null,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

export const paymentArguments = (
  org: { tenant: string; today: string },
  amountId: string,
  changes: JsonObject = {},
) => ({
  p_tenant_id: org.tenant,
  p_kind: "payment",
  p_record_id: null,
  p_amounts: [{ amount_id: amountId, amount_minor: 13_742 }],
  p_overpaid_minor: 0,
  p_happened_on: org.today,
  p_reference: `Transfer ${randomUUID().slice(0, 8)}`,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});
