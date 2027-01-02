import { z } from "zod";

import {
  REPORT_REFUSALS,
  accountingReportSchema,
  beforeOpeningSchema,
  reportGapsSchema,
  reportLinesSchema,
} from "./reports-answer";
import type { Refusal } from "./reports-answer";

const placeColumns = {
  legal_entity_id: z.string(),
  opening_date: z.string(),
  months: z.array(
    z
      .object({
        period_start: z.string(),
        period_end: z.string(),
        fiscal_year_start: z.string(),
        state: z.string(),
        out_of_date: z.boolean(),
      })
      .transform((row) => ({
        periodStart: row.period_start,
        periodEnd: row.period_end,
        fiscalYearStart: row.fiscal_year_start,
        state: row.state,
        outOfDate: row.out_of_date,
      })),
  ),
};

const placeOf = (row: z.infer<z.ZodObject<typeof placeColumns>>) => ({
  legalEntityId: row.legal_entity_id,
  openingDate: row.opening_date,
  months: row.months,
});

export const beforeOpeningRow = z
  .object({ outcome: z.literal("before_opening"), ...placeColumns })
  .transform(placeOf)
  .pipe(beforeOpeningSchema);

export const reportRefusedRow = z
  .object({
    outcome: z.literal("refused"),
    reason: z.enum(REPORT_REFUSALS),
    opening_date: z.iso.date().optional(),
  })
  .transform(({ reason, opening_date: openingDate }): Refusal =>
    reason === "month_unknown" && openingDate !== undefined
      ? { reason: "before_opening", openingDate }
      : { reason },
  );

export const accountingReportRow = z
  .object({
    outcome: z.literal("found"),
    ...placeColumns,
    currency: z.string().optional(),
    first_month: z.string(),
    last_month: z.string(),
    period_revision: z.number().optional(),
    mark: z
      .object({ entry_id: z.string().nullable(), entries: z.number() })
      .transform((row) => ({ entryId: row.entry_id, entries: row.entries })),
    cash_definition: z.string(),
    roles: z.array(
      z
        .object({ account_role: z.string(), account_class: z.string() })
        .transform((row) => ({
          accountRole: row.account_role,
          accountClass: row.account_class,
        })),
    ),
    accounts: z.array(
      z
        .object({
          account_id: z.string(),
          account_role: z.string(),
          number: z.string(),
          name: z.string(),
          retired: z.boolean(),
        })
        .transform((row) => ({
          accountId: row.account_id,
          accountRole: row.account_role,
          number: row.number,
          name: row.name,
          retired: row.retired,
        })),
    ),
    funds: z.array(
      z
        .object({
          fund_id: z.string(),
          name: z.string().nullable(),
          closed: z.boolean(),
        })
        .transform((row) => ({
          fundId: row.fund_id,
          name: row.name,
          closed: row.closed,
        })),
    ),
    designations: z.array(
      z
        .object({
          designation_id: z.string(),
          name: z.string(),
          amount: z.number(),
        })
        .transform((row) => ({
          designationId: row.designation_id,
          name: row.name,
          amountCents: row.amount,
        })),
    ),
    figures: z.array(
      z
        .object({
          account_id: z.string(),
          fund_id: z.string(),
          donor_restriction: z.string(),
          expense_function: z.string().nullable(),
          before: z.number(),
          debits: z.number(),
          credits: z.number(),
        })
        .transform((row) => ({
          accountId: row.account_id,
          fundId: row.fund_id,
          donorRestriction: row.donor_restriction,
          expenseFunction: row.expense_function,
          beforeCents: row.before,
          debitCents: row.debits,
          creditCents: row.credits,
        })),
    ),
  })
  .transform((row) => ({
    ...placeOf(row),
    ...(row.currency !== undefined && { currency: row.currency }),
    firstMonth: row.first_month,
    lastMonth: row.last_month,
    ...(row.period_revision !== undefined && {
      periodRevision: row.period_revision,
    }),
    mark: row.mark,
    cashDefinition: row.cash_definition,
    roles: row.roles,
    accounts: row.accounts,
    funds: row.funds,
    designations: row.designations,
    figures: row.figures,
  }))
  .pipe(accountingReportSchema);

export const reportLinesRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    period_revision: z.number().optional(),
    newer: z.number(),
    count: z.number(),
    debits: z.number(),
    credits: z.number(),
    more: z.boolean(),
    lines: z.array(
      z
        .object({
          entry_id: z.string(),
          ordinal: z.number(),
          entry_date: z.string(),
          entry_kind: z.string(),
          origin: z.string(),
          correction: z.string().nullable(),
          account_id: z.string(),
          account_number: z.string(),
          account_name: z.string(),
          fund_id: z.string(),
          fund_name: z.string().nullable(),
          donor_restriction: z.string(),
          expense_function: z.string().nullable(),
          debit_amount: z.number().nullable(),
          credit_amount: z.number().nullable(),
        })
        .transform((row) => ({
          entryId: row.entry_id,
          ordinal: row.ordinal,
          entryDate: row.entry_date,
          entryKind: row.entry_kind,
          origin: row.origin,
          correction: row.correction,
          accountId: row.account_id,
          accountNumber: row.account_number,
          accountName: row.account_name,
          fundId: row.fund_id,
          fundName: row.fund_name,
          donorRestriction: row.donor_restriction,
          expenseFunction: row.expense_function,
          debitCents: row.debit_amount,
          creditCents: row.credit_amount,
        })),
    ),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    ...(row.period_revision !== undefined && {
      periodRevision: row.period_revision,
    }),
    newer: row.newer,
    count: row.count,
    debitCents: row.debits,
    creditCents: row.credits,
    lines: row.lines,
    more: row.more,
  }))
  .pipe(reportLinesSchema);

export const reportGapsRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    currency: z.string().optional(),
    entries: z.number(),
    opening_recorded: z.boolean(),
    gifts_not_released: z.number(),
    gifts_changed: z.number(),
    terms_not_decided: z.number(),
    placed_gifts_not_decided: z.number().optional(),
    gifts_without_terms: z.number(),
    shared_cost_months: z.number(),
    shared_cost_month_starts: z.array(z.string()).optional(),
    more_shared_cost_months: z.boolean().optional(),
    fees_not_released: z.number().optional(),
    payouts_not_released: z.number().optional(),
    activity_location: z.string(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    ...(row.currency !== undefined && { currency: row.currency }),
    entries: row.entries,
    openingRecorded: row.opening_recorded,
    giftsNotReleased: row.gifts_not_released,
    giftsChanged: row.gifts_changed,
    termsNotDecided: row.terms_not_decided,
    ...(row.placed_gifts_not_decided !== undefined && {
      placedGiftsNotDecided: row.placed_gifts_not_decided,
    }),
    giftsWithoutTerms: row.gifts_without_terms,
    sharedCostMonths: row.shared_cost_months,
    ...(row.shared_cost_month_starts !== undefined && {
      sharedCostMonthStarts: row.shared_cost_month_starts,
    }),
    ...(row.more_shared_cost_months !== undefined && {
      moreSharedCostMonths: row.more_shared_cost_months,
    }),
    ...(row.fees_not_released !== undefined && {
      feesNotReleased: row.fees_not_released,
    }),
    ...(row.payouts_not_released !== undefined && {
      payoutsNotReleased: row.payouts_not_released,
    }),
    activityLocation: row.activity_location,
  }))
  .pipe(reportGapsSchema);
