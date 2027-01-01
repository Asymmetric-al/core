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
  read_field_account_opening_corrections: {
    sql: "SELECT public.read_field_account_opening_corrections($1,$2,$3,$4) AS r",
    names: ["p_tenant_id", "p_legal_entity_id", "p_currency", "p_after_id"],
  },
  correct_field_account_opening: {
    sql: "SELECT public.correct_field_account_opening($1,$2,$3,$4,$5,$6,$7) AS r",
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_currency",
      "p_gift_id",
      "p_reviewed_sha256",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_field_account_openings: {
    sql: "SELECT public.read_field_account_openings(p_tenant_id => $1) AS r",
    names: ["p_tenant_id"],
  },
  review_field_account_opening: {
    sql: `SELECT public.review_field_account_opening(
      p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_through_date => $4) AS r`,
    names: ["p_tenant_id", "p_legal_entity_id", "p_currency", "p_through_date"],
  },
  save_field_account_opening: {
    sql: `SELECT public.save_field_account_opening(
      p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_expected_version => $4,
      p_state => $5, p_through_date => $6, p_reviewed_sha256 => $7, p_stated => $8,
      p_command_id => $9, p_correlation_id => $10) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_currency",
      "p_expected_version",
      "p_state",
      "p_through_date",
      "p_reviewed_sha256",
      "p_stated",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  start_field_accounts: {
    sql: `SELECT public.start_field_accounts(
            p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3,
            p_readiness_id => $4, p_readiness_sha256 => $5,
            p_command_id => $6, p_correlation_id => $7) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_currency",
      "p_readiness_id",
      "p_readiness_sha256",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_field_account_start: {
    sql: "SELECT public.read_field_account_start(p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_command_id => $4) AS r",
    names: ["p_tenant_id", "p_legal_entity_id", "p_currency", "p_command_id"],
  },
  read_field_account_readiness: {
    sql: "SELECT public.read_field_account_readiness($1,$2,$3) AS r",
    names: ["p_tenant_id", "p_legal_entity_id", "p_currency"],
  },
  prepare_field_account_readiness: {
    sql: "SELECT public.prepare_field_account_readiness($1,$2,$3,$4,$5,$6,$7,$8) AS r",
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_currency",
      "p_manifest_id",
      "p_shadow_id",
      "p_expected_version",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_field_account_opening_shadow: {
    sql: `SELECT public.read_field_account_opening_shadow(
            p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_after_id => $4) AS r`,
    names: ["p_tenant_id", "p_legal_entity_id", "p_currency", "p_after_id"],
  },
  start_field_account_opening_shadow: {
    sql: `SELECT public.start_field_account_opening_shadow(
            p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_manifest_id => $4,
            p_expected_version => $5, p_command_id => $6, p_correlation_id => $7) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_currency",
      "p_manifest_id",
      "p_expected_version",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  continue_field_account_opening_shadow: {
    sql: `SELECT public.continue_field_account_opening_shadow(
            p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_shadow_id => $4,
            p_correlation_id => $5) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_currency",
      "p_shadow_id",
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
  read_own_expenses: {
    sql: "SELECT public.read_own_expenses(p_tenant_id => $1, p_before => $2, p_entry_only => $3) AS r",
    names: ["p_tenant_id", "p_before", "p_entry_only"],
  },
  save_expense_claim: {
    sql: `SELECT public.save_expense_claim(
            p_tenant_id => $1, p_claim_id => $2, p_expected_version => $3, p_support_id => $4,
            p_incurred_on => $5, p_merchant => $6, p_business_purpose => $7, p_currency => $8,
            p_amount_minor => $9, p_paid_by_claimant => $10,
            p_command_id => $11, p_correlation_id => $12) AS r`,
    names: [
      "p_tenant_id",
      "p_claim_id",
      "p_expected_version",
      "p_support_id",
      "p_incurred_on",
      "p_merchant",
      "p_business_purpose",
      "p_currency",
      "p_amount_minor",
      "p_paid_by_claimant",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  submit_expense_claim: {
    sql: `SELECT public.submit_expense_claim(
            p_tenant_id => $1, p_claim_id => $2, p_expected_version => $3,
            p_command_id => $4, p_correlation_id => $5) AS r`,
    names: [
      "p_tenant_id",
      "p_claim_id",
      "p_expected_version",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  close_expense_draft: {
    sql: `SELECT public.close_expense_draft(
            p_tenant_id => $1, p_claim_id => $2, p_expected_version => $3,
            p_command_id => $4, p_correlation_id => $5) AS r`,
    names: [
      "p_tenant_id",
      "p_claim_id",
      "p_expected_version",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  decide_expense_claim: {
    sql: `SELECT public.decide_expense_claim(
            p_tenant_id => $1, p_submission_id => $2, p_disposition => $3, p_note => $4,
            p_command_id => $5, p_correlation_id => $6) AS r`,
    names: [
      "p_tenant_id",
      "p_submission_id",
      "p_disposition",
      "p_note",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  record_expense_card_payment: {
    sql: `SELECT public.record_expense_card_payment(
            p_tenant_id => $1, p_submission_id => $2, p_claim_id => $3, p_version => $4,
            p_currency => $5, p_amount_minor => $6, p_command_id => $7,
            p_correlation_id => $8) AS r`,
    names: [
      "p_tenant_id",
      "p_submission_id",
      "p_claim_id",
      "p_version",
      "p_currency",
      "p_amount_minor",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_submitted_expenses: {
    sql: "SELECT public.read_submitted_expenses(p_tenant_id => $1, p_before => $2) AS r",
    names: ["p_tenant_id", "p_before"],
  },
  read_reimbursements: {
    sql: `SELECT public.read_reimbursements(
            p_tenant_id => $1, p_section => $2, p_before => $3, p_with_amount_id => $4) AS r`,
    names: ["p_tenant_id", "p_section", "p_before", "p_with_amount_id"],
  },
  read_reimbursement_packages: {
    sql: "SELECT public.read_reimbursement_packages(p_tenant_id => $1, p_package_id => $2, p_before => $3) AS r",
    names: ["p_tenant_id", "p_package_id", "p_before"],
  },
  prepare_reimbursement_package: {
    sql: `SELECT public.prepare_reimbursement_package(
            p_tenant_id => $1, p_legal_entity_id => $2,
            p_obligation_ids => ARRAY(SELECT jsonb_array_elements_text($3::jsonb))::uuid[],
            p_command_id => $4, p_correlation_id => $5) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_obligation_ids",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  release_reimbursement_package: {
    sql: `SELECT public.release_reimbursement_package(
            p_tenant_id => $1, p_package_id => $2, p_handed_to => $3, p_method => $4,
            p_handed_on => $5, p_reference => $6, p_command_id => $7, p_correlation_id => $8) AS r`,
    names: [
      "p_tenant_id",
      "p_package_id",
      "p_handed_to",
      "p_method",
      "p_handed_on",
      "p_reference",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  record_reimbursement_payment: {
    sql: `SELECT public.record_reimbursement_payment(
            p_tenant_id => $1, p_kind => $2, p_record_id => $3, p_amounts => $4,
            p_overpaid_minor => $5, p_happened_on => $6, p_reference => $7,
            p_command_id => $8, p_correlation_id => $9) AS r`,
    names: [
      "p_tenant_id",
      "p_kind",
      "p_record_id",
      "p_amounts",
      "p_overpaid_minor",
      "p_happened_on",
      "p_reference",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_field_account_cycles: {
    sql: `SELECT public.read_field_account_cycles(
            p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_before => $4) AS r`,
    names: ["p_tenant_id", "p_legal_entity_id", "p_currency", "p_before"],
  },
  read_field_account_close: {
    sql: `SELECT public.read_field_account_close(
            p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_number => $4,
            p_after => $5) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_currency",
      "p_number",
      "p_after",
    ],
  },
  close_field_account_cycle: {
    sql: `SELECT public.close_field_account_cycle(
            p_tenant_id => $1, p_legal_entity_id => $2, p_currency => $3, p_number => $4,
            p_reviewed_sha256 => $5, p_command_id => $6, p_correlation_id => $7) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_currency",
      "p_number",
      "p_reviewed_sha256",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  choose_field_account_cadence: {
    sql: `SELECT public.choose_field_account_cadence(
            p_tenant_id => $1, p_cadence => $2, p_expected_version => $3,
            p_command_id => $4, p_correlation_id => $5) AS r`,
    names: [
      "p_tenant_id",
      "p_cadence",
      "p_expected_version",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_field_account_integrity: {
    sql: "SELECT public.read_field_account_integrity(p_tenant_id => $1, p_list => $2, p_before => $3) AS r",
    names: ["p_tenant_id", "p_list", "p_before"],
  },
  repair_field_account_integrity_case: {
    sql: `SELECT public.repair_field_account_integrity_case(
            p_tenant_id => $1, p_case_id => $2, p_expected_version => $3,
            p_command_id => $4, p_correlation_id => $5) AS r`,
    names: [
      "p_tenant_id",
      "p_case_id",
      "p_expected_version",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  read_field_records: {
    sql: "SELECT public.read_field_records(p_tenant_id => $1) AS r",
    names: ["p_tenant_id"],
  },
  read_field_record_list: {
    sql: `SELECT public.read_field_record_list(
            p_tenant_id => $1, p_legal_entity_id => $2, p_purpose => $3,
            p_cause => $4, p_before => $5) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_purpose",
      "p_cause",
      "p_before",
    ],
  },
  save_field_records_period: {
    sql: `SELECT public.save_field_records_period(
            p_tenant_id => $1, p_legal_entity_id => $2, p_schedule => $3, p_schedule_version => $4,
            p_expected_version => $5, p_keep_length => $6, p_reason => $7,
            p_command_id => $8, p_correlation_id => $9) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_schedule",
      "p_schedule_version",
      "p_expected_version",
      "p_keep_length",
      "p_reason",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  place_field_records_hold: {
    sql: `SELECT public.place_field_records_hold(
            p_tenant_id => $1, p_legal_entity_id => $2, p_family => $3, p_support_assignment_id => $4,
            p_basis => $5, p_reference => $6, p_review_on => $7,
            p_command_id => $8, p_correlation_id => $9) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_family",
      "p_support_assignment_id",
      "p_basis",
      "p_reference",
      "p_review_on",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  release_field_records_hold: {
    sql: `SELECT public.release_field_records_hold(
            p_tenant_id => $1, p_legal_entity_id => $2, p_hold_id => $3, p_reason => $4,
            p_command_id => $5, p_correlation_id => $6) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_hold_id",
      "p_reason",
      "p_command_id",
      "p_correlation_id",
    ],
  },
  record_field_record_results: {
    sql: `SELECT public.record_field_record_results(
            p_tenant_id => $1, p_legal_entity_id => $2, p_purpose => $3, p_reviewed_sha256 => $4,
            p_command_id => $5, p_correlation_id => $6) AS r`,
    names: [
      "p_tenant_id",
      "p_legal_entity_id",
      "p_purpose",
      "p_reviewed_sha256",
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
  "read_field_account_opening_corrections",
  "correct_field_account_opening",
  "read_field_account_openings",
  "review_field_account_opening",
  "save_field_account_opening",
  "start_field_accounts",
  "read_field_account_start",
  "read_field_account_readiness",
  "prepare_field_account_readiness",
  "read_field_account_opening_shadow",
  "start_field_account_opening_shadow",
  "continue_field_account_opening_shadow",
  "read_field_support_updates",
  "save_field_support_updates",
  "read_expense_program",
  "save_expense_program",
  "read_own_expenses",
  "save_expense_claim",
  "submit_expense_claim",
  "close_expense_draft",
  "decide_expense_claim",
  "record_expense_card_payment",
  "read_submitted_expenses",
  "read_reimbursements",
  "read_reimbursement_packages",
  "prepare_reimbursement_package",
  "release_reimbursement_package",
  "record_reimbursement_payment",
  "read_field_account_cycles",
  "read_field_account_close",
  "close_field_account_cycle",
  "choose_field_account_cadence",
  "read_field_account_integrity",
  "repair_field_account_integrity_case",
  "read_field_records",
  "read_field_record_list",
  "save_field_records_period",
  "place_field_records_hold",
  "release_field_records_hold",
  "record_field_record_results",
]);

export async function callFieldAccounts(
  db: Client,
  who: FieldAccountCaller,
  name: string,
  args: JsonObject,
  suppliedHeaders?: Record<string, string>,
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
    suppliedHeaders,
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
