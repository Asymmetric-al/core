import { z } from "zod";

import {
  accountingPeriodsSchema,
  periodChangedSchema,
  periodRefusalSchema,
} from "./periods-answer";

const periodChangeRow = z
  .object({
    sequence: z.number(),
    from_state: z.string(),
    to_state: z.string(),
    reason: z.string(),
    changed_at: z.string(),
    changed_by_name: z.string().nullable(),
    command_id: z.string(),
  })
  .transform((row) => ({
    sequence: row.sequence,
    fromState: row.from_state,
    toState: row.to_state,
    reason: row.reason,
    changedAt: row.changed_at,
    changedByName: row.changed_by_name,
    commandId: row.command_id,
  }));

const sharedCostRow = z
  .object({
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    account_id: z.string(),
    account_number: z.string().nullable(),
    account_name: z.string().nullable(),
    activity_region: z.string(),
    amount: z.number(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    fundName: row.fund_name,
    accountId: row.account_id,
    accountNumber: row.account_number,
    accountName: row.account_name,
    activityRegion: row.activity_region,
    amountCents: row.amount,
  }));

const periodRow = z
  .object({
    period_start: z.string(),
    period_end: z.string(),
    fiscal_year_start: z.string(),
    number_in_year: z.number(),
    state: z.string(),
    out_of_date: z.boolean(),
    soft_close_refusal: z.string().nullable(),
    shared_costs: z.array(sharedCostRow),
    changes: z.array(periodChangeRow),
  })
  .transform((row) => ({
    periodStart: row.period_start,
    periodEnd: row.period_end,
    fiscalYearStart: row.fiscal_year_start,
    numberInYear: row.number_in_year,
    state: row.state,
    outOfDate: row.out_of_date,
    softCloseRefusal: row.soft_close_refusal,
    sharedCosts: row.shared_costs,
    changes: row.changes,
  }));

export const accountingPeriodsRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    state: z.string(),
    today: z.string(),
    revision: z.number(),
    two_people: z.boolean(),
    may_open_fully: z.boolean(),
    periods: z.array(periodRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    state: row.state,
    today: row.today,
    revision: row.revision,
    twoPeople: row.two_people,
    mayOpenFully: row.may_open_fully,
    periods: row.periods,
  }))
  .pipe(accountingPeriodsSchema);

export const periodChangedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    period_start: z.string(),
    revision: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    periodStart: row.period_start,
    revision: row.revision,
  }))
  .pipe(periodChangedSchema);

export const periodRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: periodRefusalSchema,
});
