import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";
import { z } from "zod";

import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { leftovers } from "../issue-2681/money-proofs-lane-harness";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

export type FieldAccountCaller = Omit<Staff, "user"> & { user: string };

export function fieldAccountCallerOf(
  who: FieldAccountCaller,
  kind: Parameters<typeof callerOf>[1],
) {
  return {
    ...callerOf({ ...who, user: randomUUID() }, kind),
    userId: who.user,
  };
}

export const READ_DOORWAY =
  "SELECT public.read_field_accounts_doorway(p_tenant_id => $1, p_legal_entity_id => $2) AS r";

const FIELD_ACCOUNT_CALLS = {
  read_field_accounts_doorway: {
    sql: READ_DOORWAY,
    names: ["p_tenant_id", "p_legal_entity_id"],
  },
  read_field_support_assignments: {
    sql: "SELECT public.read_field_support_assignments(p_tenant_id => $1, p_before => $2) AS r",
    names: ["p_tenant_id", "p_before"],
  },
  create_field_support_assignment: {
    sql: `SELECT public.create_field_support_assignment(
            p_tenant_id => $1, p_legal_entity_id => $2, p_label => $3, p_currency => $4,
            p_currency_version => $5, p_confirm_currency => $6,
            p_command_id => $7, p_correlation_id => $8) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_label",
      "p_currency",
      "p_currency_version",
      "p_confirm_currency",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_field_support_people: {
    sql: "SELECT public.read_field_support_people(p_tenant_id => $1, p_support_id => $2, p_before => $3) AS r",
    names: ["p_tenant_id", "p_support_id", "p_before"],
  },
  save_field_support_person: {
    sql: `SELECT public.save_field_support_person(
            p_tenant_id => $1, p_request => $2, p_command_id => $3, p_correlation_id => $4) AS r`,
    names: ["p_tenant_id", "p_request", "p_command_id", "p_correlation_id"],
  },
  read_own_support_accounts: {
    sql: "SELECT public.read_own_support_accounts(p_tenant_id => $1) AS r",
    names: ["p_tenant_id"],
  },
  read_field_support_sources: {
    sql: `SELECT public.read_field_support_sources(
            p_tenant_id => $1, p_legal_entity_id => $2, p_list => $3,
            p_support_assignment_id => $4, p_search => $5,
            p_after_kind => $6, p_after_id => $7) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_list",
      "p_support_assignment_id",
      "p_search",
      "p_after_kind",
      "p_after_id",
    ],
  },
  set_field_support_source: {
    sql: `SELECT public.set_field_support_source(
            p_tenant_id => $1, p_legal_entity_id => $2, p_support_assignment_id => $3,
            p_sources => $4, p_command_id => $5, p_correlation_id => $6) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_support_assignment_id",
      "p_sources",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_field_account_publication: {
    sql: "SELECT public.read_field_account_publication(p_tenant_id => $1) AS r",
    names: ["p_tenant_id"],
  },
  save_field_account_publication: {
    sql: `SELECT public.save_field_account_publication(
      p_tenant_id => $1, p_legal_entity_id => $2, p_expected_version => $3,
      p_profile => $4, p_command_id => $5, p_correlation_id => $6) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_expected_version",
      "p_profile",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_field_support_updates: {
    sql: "SELECT public.read_field_support_updates(p_tenant_id => $1, p_support_id => $2) AS r",
    names: ["p_tenant_id", "p_support_id"],
  },
  save_field_support_updates: {
    sql: `SELECT public.save_field_support_updates(
            p_tenant_id => $1, p_support_id => $2, p_membership_id => $3, p_expected_version => $4,
            p_gift_in_app => $5, p_gift_email => $6,
            p_gift_reversal_in_app => $7, p_gift_reversal_email => $8,
            p_command_id => $9, p_correlation_id => $10) AS r`,
    names: [
      "p_tenant_id",
      "p_support_id",
      "p_membership_id",
      "p_expected_version",
      "p_gift_in_app",
      "p_gift_email",
      "p_gift_reversal_in_app",
      "p_gift_reversal_email",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_expense_program: {
    sql: "SELECT public.read_expense_program(p_tenant_id => $1, p_legal_entity_id => $2) AS r",
    names: ["p_tenant_id", "p_legal_entity_id"],
  },
  save_expense_program: {
    sql: `SELECT public.save_expense_program(
            p_tenant_id => $1, p_legal_entity_id => $2, p_expected_version => $3, p_state => $4,
            p_starts_on => $5, p_reviewer_id => $6, p_expected_time_zone => $7,
            p_expected_currency => $8, p_command_id => $9, p_correlation_id => $10) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_expected_version",
      "p_state",
      "p_starts_on",
      "p_reviewer_id",
      "p_expected_time_zone",
      "p_expected_currency",
      "p_command_id",
      "p_correlation_id",
    ],
  },
} as const;

const fieldAccountCall = z.enum([
  "read_field_accounts_doorway",
  "read_field_support_assignments",
  "create_field_support_assignment",
  "read_field_support_people",
  "save_field_support_person",
  "read_own_support_accounts",
  "read_field_support_sources",
  "set_field_support_source",
  "read_field_account_publication",
  "save_field_account_publication",
  "read_field_support_updates",
  "save_field_support_updates",
  "read_expense_program",
  "save_expense_program",
]);

export async function callFieldAccounts(
  db: Client,
  who: FieldAccountCaller,
  name: string,
  args: JsonObject,
) {
  const { sql, names } = FIELD_ACCOUNT_CALLS[fieldAccountCall.parse(name)];

  if (Object.keys(args).sort().join(",") !== [...names].sort().join(",")) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    sql,
    names.map((key) => {
      const value = args[key] ?? null;

      return Array.isArray(value) ? JSON.stringify(value) : value;
    }),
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

export function fieldAccountsFor(
  db: Client,
  who: FieldAccountCaller,
  { tenantId = who.tenant, correlationId = randomUUID() } = {},
) {
  const calls: string[] = [];

  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      },
      fetch: rpcFetch(
        fieldAccountCallerOf(who, "finance"),
        async (name, args) => {
          calls.push(name);

          return await callFieldAccounts(db, who, name, args);
        },
      ),
    },
  });

  return {
    service: createFieldAccountOperationsService(
      { tenantId, correlationId },
      database,
    ),
    calls,
  };
}

export async function storedRows(db: Client, tenants: string[]) {
  await role(db, null);

  const { "private.staff_session_proofs": _fixtureSignIns, ...rows } =
    await leftovers(db, { tenants, users: [] });

  return rows;
}
