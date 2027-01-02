import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";

import type {
  AccountingReport,
  Behind,
  ReportLine,
  ReportLines,
} from "../../../../packages/api/src/admin/accounting/reports-answer";
import { linesQuery } from "../../../../packages/api/src/admin/accounting/reports-answer";
import {
  activities,
  activitiesByFund,
  financialPosition,
  trialBalance,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import type {
  Columns,
  Figure,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES } from "./accounting-entries-harness";
import type { Org } from "./chart-of-accounts-harness";

const ARGUMENTS = {
  read_accounting_report: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_first_month",
    "p_last_month",
  ],
  read_accounting_report_lines: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_last_month",
    "p_mark_entry_id",
    "p_mark_entries",
    "p_first_day",
    "p_last_day",
    "p_chart_roles",
    "p_chart_entry_id",
    "p_fund_id",
    "p_donor_restriction",
    "p_expense_function",
    "p_after_entry_id",
    "p_after_ordinal",
  ],
  read_accounting_report_gaps: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_last_month",
  ],
} as const;

type ReportCall = keyof typeof ARGUMENTS;

export const REPORT_CALLS = [
  "read_accounting_report",
  "read_accounting_report_lines",
  "read_accounting_report_gaps",
] as const satisfies readonly ReportCall[];

const isReportCall = (name: string): name is ReportCall => name in ARGUMENTS;

export async function callReports(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isReportCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    `SELECT public.${name}(${ARGUMENTS[name]
      .map((argument, index) => `${argument} => $${index + 1}`)
      .join(", ")}) AS r`,
    ARGUMENTS[name].map((argument) => args[argument] ?? null),
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

export function reportsServiceFor(db: Client, who: Staff) {
  return createAccountingOperationsService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        },
        fetch: rpcFetch(
          callerOf(who, "finance"),
          async (name, args) => await callReports(db, who, name, args),
        ),
      },
    }),
  );
}

export async function reportOf(
  db: Client,
  org: Org,
  months: { firstMonth?: string; lastMonth?: string } = {},
  who = org.finance,
): Promise<AccountingReport> {
  const answer = await reportsServiceFor(db, who).getReport({
    legalEntityId: org.entity,
    ...months,
  });

  if (answer.outcome !== "found") {
    throw new Error(`Expected a report: ${JSON.stringify(answer)}`);
  }

  return answer.report;
}

export const askLines = async (
  db: Client,
  org: Org,
  report: Pick<AccountingReport, "mark" | "lastMonth">,
  behind: Behind,
  after?: Pick<ReportLine, "entryId" | "ordinal">,
) =>
  await reportsServiceFor(db, org.finance).getReportLines({
    legalEntityId: org.entity,
    ...linesQuery(report, behind, after),
  });

export async function linesOf(
  db: Client,
  org: Org,
  report: Pick<AccountingReport, "mark" | "lastMonth">,
  behind: Behind,
  after?: Pick<ReportLine, "entryId" | "ordinal">,
): Promise<ReportLines> {
  const answer = await askLines(db, org, report, behind, after);

  if (answer.outcome !== "found") {
    throw new Error(`Expected the lines: ${JSON.stringify(answer)}`);
  }

  return answer.page;
}

export function figuresOf(report: AccountingReport): Figure[] {
  const trial = trialBalance(report);

  const columnsOf = ({ without, with: held, total }: Columns) => [
    without,
    held,
    total,
  ];

  const positions = [
    financialPosition(report),
    ...report.funds.map(({ fundId }) => financialPosition(report, fundId)),
  ];

  const changes = [
    activities(report),
    ...report.funds.map(({ fundId }) => activities(report, fundId)),
  ];

  return [
    ...[...trial.accounts, ...trial.earlier].map(({ figure }) => figure),
    ...positions.flatMap((one) => [
      ...[...one.cash, ...one.otherAssets, ...one.liabilities].map(
        ({ figure }) => figure,
      ),
      one.cashTotal,
      one.assets,
      one.liabilitiesTotal,
      one.without,
      one.withRestrictions,
      one.netAssets,
      one.liabilitiesAndNetAssets,
      ...one.loans.flatMap(({ owed, owes }) => [owed, owes]),
    ]),
    ...changes.flatMap((one) => [
      ...[
        ...one.income,
        ...one.reductions,
        ...one.releases,
        ...one.transfers,
        ...one.expenses,
        ...one.expenses.flatMap(({ accounts }) => accounts),
      ].flatMap(({ columns }) => columnsOf(columns)),
      ...[
        one.incomeTotal,
        one.releasesTotal,
        one.transfersTotal,
        one.expensesTotal,
        one.change,
        one.start,
        one.end,
      ].flatMap(columnsOf),
    ]),
    ...activitiesByFund(report).flatMap(
      ({ income, releases, transfers, expenses, change, end }) => [
        income,
        releases,
        transfers,
        expenses,
        change,
        end,
      ],
    ),
  ];
}

type BookAccount = { id: string; accountRole: string };

export interface BookLine {
  account: BookAccount;
  fund: string;
  cents: number;
  restriction?: string;
  purpose?: string;
  region?: string;
  key?: string;
  releasedOn?: string;
}

const WITH = "with_donor_restrictions";

const factsOf = ({ account, restriction, key, releasedOn }: BookLine) => ({
  restriction_key: restriction === WITH ? (key ?? "no_words_saved") : null,
  evidence_on:
    restriction === WITH && account.accountRole === "release_from_restriction"
      ? (releasedOn ?? "2020-01-31")
      : null,
});

export interface BookEntry {
  id?: string;
  date: string;
  origin?: "by_hand" | "opening" | "source_fact";
  reverses?: string;
  reason?: string;
  reference?: string;
  lines: BookLine[];
}

export async function fillBooks(
  db: Client,
  org: Org,
  entries: readonly BookEntry[],
) {
  await role(db, null);

  const rows = entries.map((entry) => ({
    id: entry.id ?? randomUUID(),
    origin:
      entry.lines[0]?.account.accountRole === "due_from_other_funds" &&
      entry.origin !== "opening"
        ? "fund_transfer"
        : (entry.origin ?? "source_fact"),
    entry_date: entry.date,
    amount: entry.lines.reduce((sum, { cents }) => sum + Math.max(cents, 0), 0),
    correction: entry.reverses ? "reversal" : null,
    corrects_entry_id: entry.reverses ?? null,
    reason: entry.reason ?? "Planted.",
    reference: entry.reference ?? null,
    lines: entry.lines.map((line, index) => ({
      ordinal: index + 1,
      account_id: line.account.id,
      account_role: line.account.accountRole,
      debit_amount: line.cents > 0 ? line.cents : null,
      credit_amount: line.cents < 0 ? -line.cents : null,
      fund_id: line.fund,
      donor_restriction: line.restriction ?? "not_applicable",
      expense_function: line.purpose ?? null,
      activity_region: line.purpose ? (line.region ?? "united_states") : null,
      ...factsOf(line),
    })),
  }));

  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
  await db.query(
    `ALTER TABLE ${ENTRIES} DISABLE TRIGGER accounting_entries_released,
       DISABLE TRIGGER accounting_entries_restrictions,
       DISABLE TRIGGER accounting_entries_opening`,
  );
  await db.query(
    `WITH asked AS MATERIALIZED (
       SELECT a.*, clock_timestamp() AS posted_at, gen_random_uuid() AS seal,
              CASE WHEN a.origin = 'fund_transfer' THEN COALESCE(a.corrects_entry_id,a.id) END AS loan_id
         FROM jsonb_to_recordset($1::jsonb) AS a(id UUID, origin TEXT, entry_date DATE,
           amount BIGINT, correction TEXT, corrects_entry_id UUID, reason TEXT,
           reference TEXT, lines JSONB)
     ), loans AS (
       INSERT INTO private.accounting_fund_loans
         (tenant_id, legal_entity_id, native_preparation, id, lender_id, borrower_id,
          reason, authorized_by, authorized_by_assignment_id, authorized_at, command_id)
       SELECT $2, $3, 1, a.id, (a.lines #>> '{0,fund_id}')::uuid, (a.lines #>> '{3,fund_id}')::uuid,
              a.reason, $4, $5, a.posted_at, a.id
         FROM asked AS a WHERE a.loan_id = a.id
     ), written AS MATERIALIZED (
       SELECT a.id, private.native_entry_content(
                ROW($2::uuid, a.id, $3::uuid, 1::bigint, a.origin, 'ordinary', a.entry_date,
                    'usd', a.amount, a.reason, a.reference, a.correction, a.corrects_entry_id,
                    1::bigint, repeat('0', 64), repeat('0', 64), NULL, NULL, a.id, a.posted_at,
                    CASE WHEN a.origin <> 'source_fact' THEN $4::uuid END,
                    CASE WHEN a.origin <> 'source_fact' THEN $5::uuid END, NULL,
                    a.seal, NULL, a.loan_id)::${ENTRIES},
                a.lines) AS content
         FROM asked AS a
     )
     INSERT INTO ${ENTRIES}
     SELECT $2, a.id, $3, 1, a.origin, 'ordinary', a.entry_date, 'usd', a.amount, a.reason, a.reference,
            a.correction, a.corrects_entry_id, 1, repeat('0', 64), repeat('0', 64), w.content,
            encode(sha256(convert_to(w.content, 'UTF8')), 'hex'), a.id, a.posted_at,
            CASE WHEN a.origin <> 'source_fact' THEN $4::uuid END,
            CASE WHEN a.origin <> 'source_fact' THEN $5::uuid END, NULL, a.seal, NULL, a.loan_id
       FROM asked AS a JOIN written AS w USING (id)`,
    [
      JSON.stringify(rows),
      org.tenant,
      org.entity,
      org.finance.user,
      org.finance.assignment,
    ],
  );
  await db.query(
    `INSERT INTO ${LINES}
       (tenant_id, entry_id, ordinal, account_id, account_role, debit_amount, credit_amount,
        fund_id, donor_restriction, expense_function, activity_region, restriction_key,
        evidence_on)
     SELECT $2, a.id, l.ordinal, l.account_id, l.account_role, l.debit_amount, l.credit_amount,
            l.fund_id, l.donor_restriction, l.expense_function, l.activity_region,
            l.restriction_key, l.evidence_on
       FROM jsonb_to_recordset($1::jsonb) AS a(id UUID, lines JSONB)
      CROSS JOIN LATERAL jsonb_to_recordset(a.lines) AS l(ordinal INTEGER, account_id UUID,
        account_role TEXT, debit_amount BIGINT, credit_amount BIGINT, fund_id UUID,
        donor_restriction TEXT, expense_function TEXT, activity_region TEXT,
        restriction_key TEXT, evidence_on DATE)`,
    [JSON.stringify(rows), org.tenant],
  );
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query(
    `ALTER TABLE ${ENTRIES} ENABLE ALWAYS TRIGGER accounting_entries_released,
       ENABLE ALWAYS TRIGGER accounting_entries_restrictions,
       ENABLE ALWAYS TRIGGER accounting_entries_opening`,
  );
  await db.query("SET CONSTRAINTS ALL DEFERRED");

  return rows.map(({ id }) => id);
}
