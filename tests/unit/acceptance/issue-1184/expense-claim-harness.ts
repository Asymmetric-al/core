import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client as Database } from "pg";

import type { OwnExpense } from "../../../../packages/api/src/field-accounts/expenses/claim-answer";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { adding, linkLogin, missionary } from "../issue-1133/people-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import {
  committedExpenseOrg,
  dayIn,
  expenseOrg,
  save,
  turningOn,
} from "./expense-program-harness";
import type { ExpenseOrg } from "./expense-program-harness";

export const ZONE = "America/New_York";

export const CLAIM_TABLES = [
  "private.expense_claims",
  "private.expense_claim_versions",
  "private.expense_claim_items",
  "private.expense_submissions",
  "private.expense_draft_closures",
] as const;

export const DECISION_TABLES = [
  "private.expense_decisions",
  "private.approved_expense_snapshots",
  "private.reimbursement_obligations",
] as const;

export async function claimantFor(
  db: Database,
  org: Parameters<typeof missionary>[1] & Pick<ExpenseOrg, "finance" | "x">,
  supportAssignmentId = org.x,
) {
  const who = await missionary(db, org);

  const added = await fieldAccountsFor(
    db,
    org.finance,
  ).service.saveSupportPerson(adding(supportAssignmentId, who.worker));

  if (added.outcome !== "applied") {
    throw new Error(added.outcome);
  }

  return who;
}

export async function linkDonorLogin(
  db: Database,
  tenant: string,
  user: string,
  party: string,
) {
  await role(db, null);
  const own = randomUUID();
  const mailbox = `${user}@example.test`;
  const address = `${own.replaceAll("-", "")}@donor-login.invalid`;
  await db.query(
    "UPDATE auth.users SET email = $2, email_confirmed_at = now() WHERE id = $1",
    [user, mailbox],
  );
  await db.query(
    `INSERT INTO private.core_surface_hosts (surface, host, account_zone)
     VALUES ('donor_account', 'giving.expenses.example.test', 'expenses.example.test')
     ON CONFLICT (surface) DO UPDATE SET host = excluded.host, account_zone = excluded.account_zone`,
  );
  await db.query(
    "INSERT INTO private.donor_logins (tenant_id, mailbox, login_address) VALUES ($1, $2, $3)",
    [tenant, mailbox, address],
  );
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [own, address],
  );
  await linkLogin(db, tenant, own, party);
}

export const OWN_LOGINS = [
  ["the same login", linkLogin],
  ["a separate donor login", linkDonorLogin],
] as const;

export async function claimOrg(db: Database, zone = ZONE) {
  const org = await expenseOrg(db, zone);
  const today = await dayIn(db, zone);
  await save(db, org.finance, turningOn(org, today));

  return { ...org, today, claimant: await claimantFor(db, org) };
}

export async function committed<T>(db: Database, run: () => Promise<T>) {
  await db.query("BEGIN");

  try {
    const done = await run();
    await db.query("COMMIT");

    return done;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function committedClaims(
  db: Database,
  quiet: Parameters<typeof committedExpenseOrg>[1],
  users: string[],
) {
  const program = await committedExpenseOrg(db, quiet, users);

  return await committed(db, async () => {
    await role(db, null);

    const { rows } = await db.query(
      "SELECT id FROM private.field_support_assignments WHERE tenant_id = $1",
      [program.tenant],
    );

    const org = { ...program, x: readText(readRow(rows[0]).id) };
    const today = await dayIn(db, ZONE);
    await save(db, org.finance, turningOn(org, today));
    const claimant = await claimantFor(db, org);
    users.push(claimant.user);

    return { ...org, today, claimant };
  });
}

export const expense = (
  org: { x: string; today: string },
  changes: JsonObject = {},
) => ({
  supportAssignmentId: org.x,
  expectedVersion: 0,
  incurredOn: org.today,
  merchant: "Corner Hardware",
  businessPurpose: "Tools for the clinic roof",
  currency: "usd",
  amountMinor: 13_742,
  paidByClaimant: true,
  commandId: randomUUID(),
  ...changes,
});

const sending = (
  claimId: string,
  expectedVersion: number,
  changes: JsonObject = {},
) => ({ claimId, expectedVersion, commandId: randomUUID(), ...changes });

export const write = async (
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) => await fieldAccountsFor(db, who).service.saveOwnExpense(body);

export const send = async (
  db: Database,
  who: FieldAccountCaller,
  claimId: string,
  version: number,
  changes: JsonObject = {},
) =>
  await fieldAccountsFor(db, who).service.sendOwnExpense(
    sending(claimId, version, changes),
  );

export const putAway = async (
  db: Database,
  who: FieldAccountCaller,
  claimId: string,
  version: number,
  changes: JsonObject = {},
) =>
  await fieldAccountsFor(db, who).service.putAwayOwnExpense(
    sending(claimId, version, changes),
  );

export async function written(
  db: Database,
  who: FieldAccountCaller,
  body: JsonObject,
) {
  const saved = await write(db, who, body);

  if (saved.outcome !== "applied") {
    throw new Error(JSON.stringify(saved));
  }

  return saved.claimId;
}

export async function ownExpenses(
  db: Database,
  who: FieldAccountCaller,
  before?: string,
) {
  const read = await fieldAccountsFor(db, who).service.listOwnExpenses(
    before ? { before } : {},
  );

  if (read.outcome !== "found") {
    throw new Error(read.outcome);
  }

  return read.answer;
}

export async function ownExpense(
  db: Database,
  who: FieldAccountCaller,
  claimId: string,
): Promise<OwnExpense | undefined> {
  const { expenses } = await ownExpenses(db, who);

  return expenses.find((one) => one.claimId === claimId);
}

export async function sentExpenses(
  db: Database,
  who: FieldAccountCaller,
  before?: string,
) {
  const read = await fieldAccountsFor(db, who).service.listSubmittedExpenses(
    before ? { before } : {},
  );

  if (read.outcome !== "found") {
    throw new Error(read.outcome);
  }

  return read.answer;
}

export async function sentExpense(
  db: Database,
  who: FieldAccountCaller,
  claimId: string,
) {
  const { expenses } = await sentExpenses(db, who);
  const found = expenses.find((one) => one.claimId === claimId);

  if (!found) {
    throw new Error("The reviewer does not see this expense");
  }

  return found;
}

export const decision = (submissionId: string, changes: JsonObject = {}) => ({
  submissionId,
  disposition: "approved",
  commandId: randomUUID(),
  ...changes,
});

export const decide = async (
  db: Database,
  who: FieldAccountCaller,
  submissionId: string,
  changes: JsonObject = {},
) =>
  await fieldAccountsFor(db, who).service.decideExpense(
    decision(submissionId, changes),
  );

const rowsOf = async (
  db: Database,
  tenant: string,
  tables: readonly string[],
) => {
  await role(db, null);
  const counts: number[] = [];

  for (const table of tables) {
    const { rows } = await db.query(
      `SELECT count(*)::int AS rows FROM ${table} WHERE tenant_id = $1`,
      [tenant],
    );

    counts.push(readInteger(readRow(rows[0]).rows));
  }

  return counts;
};

export const claimRows = async (db: Database, tenant: string) =>
  await rowsOf(db, tenant, CLAIM_TABLES);

export const decisionRows = async (db: Database, tenant: string) =>
  await rowsOf(db, tenant, DECISION_TABLES);

export async function claimAudits(db: Database, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT user_id, action, resource_type, resource_id, details
           FROM public.audit_logs
          WHERE tenant_id = $1 AND resource_type = 'expense_claim'
          ORDER BY created_at, action`,
        [tenant],
      )
    ).rows,
  );
}

export const saveArguments = (
  org: { tenant: string; x: string; today: string },
  changes: JsonObject = {},
) => ({
  p_tenant_id: org.tenant,
  p_claim_id: null,
  p_expected_version: 0,
  p_support_id: org.x,
  p_incurred_on: org.today,
  p_merchant: "Corner Hardware",
  p_business_purpose: "Tools for the clinic roof",
  p_currency: "usd",
  p_amount_minor: 13_742,
  p_paid_by_claimant: true,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

export const sentArguments = (
  tenant: string,
  claimId: string,
  version: number,
  changes: JsonObject = {},
) => ({
  p_tenant_id: tenant,
  p_claim_id: claimId,
  p_expected_version: version,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

export async function waitingExpense(
  db: Database,
  org: {
    x: string;
    today: string;
    claimant: FieldAccountCaller;
    reviewer: FieldAccountCaller;
  },
  changes: JsonObject = {},
) {
  const claimId = await written(db, org.claimant, expense(org, changes));
  await send(db, org.claimant, claimId, 1);

  return await sentExpense(db, org.reviewer, claimId);
}
