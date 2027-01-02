import { z } from "zod";

import {
  accountChangedSchema,
  accountingChartSchema,
  chartRefusalSchema,
  designationRecordedSchema,
} from "./chart-answer";

const accountKindRow = z
  .object({
    account_role: z.string(),
    class: z.string(),
    normal_side: z.string(),
    donor_restrictions: z.array(z.string()),
    several: z.boolean(),
    starter_number: z.string(),
    starter_name: z.string(),
  })
  .transform((row) => ({
    accountRole: row.account_role,
    accountClass: row.class,
    normalSide: row.normal_side,
    donorRestrictions: row.donor_restrictions,
    several: row.several,
    starterNumber: row.starter_number,
    starterName: row.starter_name,
  }));

const accountRow = z
  .object({
    account_id: z.string(),
    account_role: z.string(),
    number: z.string(),
    name: z.string(),
    revision: z.number(),
    retired_at: z.string().nullable(),
    role_is_fixed: z.boolean(),
    fixed_by_bank_account: z.string().nullish(),
  })
  .transform((row) => ({
    accountId: row.account_id,
    accountRole: row.account_role,
    number: row.number,
    name: row.name,
    revision: row.revision,
    retiredAt: row.retired_at,
    kindIsFixed: row.role_is_fixed,
    ...(row.fixed_by_bank_account !== undefined && {
      fixedByBankAccount: row.fixed_by_bank_account,
    }),
  }));

const designationRow = z
  .object({
    designation_id: z.string(),
    revision: z.number(),
    name: z.string(),
    amount_cents: z.number(),
    decided_by: z.string(),
    decided_on: z.string(),
    reason: z.string(),
    recorded_at: z.string(),
    recorded_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    designationId: row.designation_id,
    revision: row.revision,
    name: row.name,
    amountCents: row.amount_cents,
    decidedBy: row.decided_by,
    decidedOn: row.decided_on,
    reason: row.reason,
    recordedAt: row.recorded_at,
    recordedByName: row.recorded_by_name,
  }));

const fundRow = z
  .object({
    fund_id: z.string(),
    name: z.string(),
    restriction_class: z.string(),
    is_active: z.boolean(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    name: row.name,
    restrictionClass: row.restriction_class,
    isActive: row.is_active,
  }));

const feeCoverRow = z
  .object({ fund_id: z.string(), name: z.string(), is_active: z.boolean() })
  .transform((row) => ({
    fundId: row.fund_id,
    name: row.name,
    isActive: row.is_active,
  }));

const policyRow = z
  .object({ confirmed: z.boolean(), not_decided: z.array(z.string()) })
  .transform((row) => ({
    confirmed: row.confirmed,
    notDecided: row.not_decided,
  }));

export const accountingChartRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    state: z.string(),
    today: z.string(),
    roles: z.array(accountKindRow),
    accounts: z.array(accountRow),
    designations: z.array(designationRow),
    designated_cents: z.string(),
    funds: z.array(fundRow),
    fee_cover_fund: feeCoverRow.nullish(),
    policy: policyRow.nullable(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    state: row.state,
    today: row.today,
    kinds: row.roles,
    accounts: row.accounts,
    designations: row.designations,
    designatedCents: row.designated_cents,
    funds: row.funds,
    feeCoverFund: row.fee_cover_fund ?? null,
    policy: row.policy,
  }))
  .pipe(accountingChartSchema);

export const accountChangedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    account_id: z.string(),
    revision: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    accountId: row.account_id,
    revision: row.revision,
  }))
  .pipe(accountChangedSchema);

export const designationRecordedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    designation_id: z.string(),
    revision: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    designationId: row.designation_id,
    revision: row.revision,
  }))
  .pipe(designationRecordedSchema);

export const chartRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: chartRefusalSchema,
});
