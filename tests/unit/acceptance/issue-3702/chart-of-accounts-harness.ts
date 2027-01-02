import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";

import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { preparedOrg, start } from "./native-books-harness";

export const ACCOUNTS = "private.accounting_accounts";

export const COMMANDS = "private.accounting_account_commands";

export const DESIGNATIONS = "private.accounting_board_designations";

export type Org = Awaited<ReturnType<typeof preparedOrg>>;

const ARGUMENTS = {
  read_accounting_chart: ["p_tenant_id", "p_legal_entity_id"],
  change_accounting_account: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_action",
    "p_chart_entry_id",
    "p_expected_revision",
    "p_chart_role",
    "p_number",
    "p_name",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
  record_board_designation: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_designation_id",
    "p_expected_revision",
    "p_name",
    "p_amount_cents",
    "p_decided_by",
    "p_decided_on",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type ChartCall = keyof typeof ARGUMENTS;

export const CHART_CALLS = [
  "read_accounting_chart",
  "change_accounting_account",
  "record_board_designation",
] as const satisfies readonly ChartCall[];

const isChartCall = (name: string): name is ChartCall => name in ARGUMENTS;

export async function callChart(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isChartCall(name)) {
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

export function chartServiceFor(db: Client, who: Staff) {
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
          async (name, args) => await callChart(db, who, name, args),
        ),
      },
    }),
  );
}

export async function bookkeeping(db: Client) {
  const org = await preparedOrg(db);

  if (readRow((await start(db, org)).data).outcome !== "applied") {
    throw new Error("Expected the books to start");
  }

  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");

  return org;
}

export const chartOf = async (
  db: Client,
  org: Pick<Org, "tenant" | "entity" | "finance">,
  who = org.finance,
) =>
  readRow(
    (
      await callChart(db, who, "read_accounting_chart", {
        p_tenant_id: org.tenant,
        p_legal_entity_id: org.entity,
      })
    ).data,
  );

const listOf = (value: unknown) => {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected a list");
  }

  return readRows(value);
};

export const accountsOf = async (db: Client, org: Org) =>
  listOf((await chartOf(db, org)).accounts);

export async function accountFor(db: Client, org: Org, accountRole: string) {
  const account = (await accountsOf(db, org)).find(
    (one) => one.account_role === accountRole && one.retired_at === null,
  );

  if (!account) {
    throw new Error(`Expected an account for ${accountRole}`);
  }

  return {
    id: readText(account.account_id),
    revision: readInteger(account.revision),
    number: readText(account.number),
    name: readText(account.name),
    accountRole,
  };
}

type Account = Awaited<ReturnType<typeof accountFor>>;

const scope = (org: Org) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_reason: "Our accountant asked for this.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
});

export const adding = (org: Org, extra: JsonObject = {}): JsonObject => ({
  ...scope(org),
  p_action: "add",
  p_chart_entry_id: null,
  p_expected_revision: 0,
  p_chart_role: "bank",
  p_number: "1010",
  p_name: "Savings account",
  ...extra,
});

export const changing = (
  org: Org,
  account: Account,
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_action: "change",
  p_chart_entry_id: account.id,
  p_expected_revision: account.revision,
  p_chart_role: account.accountRole,
  p_number: account.number,
  p_name: account.name,
  ...extra,
});

export const retiring = (
  org: Org,
  account: Pick<Account, "id" | "revision">,
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_action: "retire",
  p_chart_entry_id: account.id,
  p_expected_revision: account.revision,
  p_chart_role: null,
  p_number: null,
  p_name: null,
  ...extra,
});

export const designating = (org: Org, extra: JsonObject = {}): JsonObject => ({
  ...scope(org),
  p_designation_id: null,
  p_expected_revision: 0,
  p_name: "Building repairs",
  p_amount_cents: 2_500_000,
  p_decided_by: "Board of directors",
  p_decided_on: "2026-01-15",
  p_reason: "Minutes of 15 January.",
  ...extra,
});

export const change = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) => (await callChart(db, who, "change_accounting_account", args)).data;

export const designate = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) => (await callChart(db, who, "record_board_designation", args)).data;

export async function addFund(
  db: Client,
  { tenant, entity }: Pick<Org, "tenant" | "entity">,
): Promise<string> {
  await role(db, null);
  const fund = randomUUID();
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, fund_kind, restriction_class)
     VALUES ($1, $2, $3, 'Clean water', 'usd', 'organization', 'unrestricted')`,
    [fund, tenant, entity],
  );

  return fund;
}

export async function auditsOf(db: Client, tenant: string, action: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT action, user_id, resource_type, resource_id, details FROM public.audit_logs
          WHERE tenant_id = $1 AND action LIKE $2 ORDER BY created_at, cmin::text::int, (details #>> '{after,revision}')::int`,
        [tenant, action],
      )
    ).rows,
  );
}

export async function asGuard<Answer>(
  db: Client,
  tenant: string,
  run: () => Promise<Answer>,
) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    tenant,
  ]);
  await role(db, "tenant_guard");
  const answer = await run();
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', '', true)");

  return answer;
}

export const admission = async (
  db: Client,
  org: Pick<Org, "tenant" | "entity">,
  accountRole: string,
  {
    account = null,
    settles = false,
    choices = [],
  }: { account?: string | null; settles?: boolean; choices?: string[] } = {},
) =>
  await asGuard(db, org.tenant, async () =>
    readRow(
      (
        await db.query(
          `SELECT status, account_id, policy_version::int, content_sha256, waits_for
             FROM private.native_posting_admission($1, $2, $3, $4, $5, $6)`,
          [org.tenant, org.entity, accountRole, account, settles, choices],
        )
      ).rows[0],
    ),
  );

export async function whileUsed<Answer>(
  db: Client,
  run: () => Promise<Answer>,
) {
  await role(db, null);

  const used =
    "CREATE OR REPLACE FUNCTION private.accounting_account_is_used(p_tenant_id UUID, p_account_id UUID) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$ SELECT ANSWER; $$";

  await db.query(used.replace("ANSWER", "TRUE"));
  const answer = await run();
  await role(db, null);
  await db.query(used.replace("ANSWER", "FALSE"));

  return answer;
}
