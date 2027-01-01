import { z } from "zod";

import { minorUnitExponent } from "../../money";
import { missingRow } from "../support-assignment-rows";
import {
  expenseClaimBlockSchema,
  expenseClaimSavedSchema,
  expenseDecidedSchema,
  expenseDecisionBlockSchema,
  ownExpensesSchema,
  submittedExpensesSchema,
} from "./claim-answer";

const amountRow = {
  incurred_on: z.string(),
  merchant: z.string(),
  business_purpose: z.string(),
  currency: z.string(),
  amount_minor: z.number(),
};

const amountOf = (row: z.infer<z.ZodObject<typeof amountRow>>) => ({
  incurredOn: row.incurred_on,
  merchant: row.merchant,
  businessPurpose: row.business_purpose,
  currency: row.currency,
  exponent: minorUnitExponent(row.currency),
  amountMinor: row.amount_minor,
});

const choiceRow = z
  .object({
    support_assignment_id: z.string(),
    label: z.string(),
    legal_entity_id: z.string(),
    legal_entity_name: z.string(),
    currency: z.string(),
    today: z.string(),
  })
  .transform((row) => ({
    supportAssignmentId: row.support_assignment_id,
    label: row.label,
    legalEntityId: row.legal_entity_id,
    legalEntityName: row.legal_entity_name,
    currency: row.currency,
    exponent: minorUnitExponent(row.currency),
    today: row.today,
  }));

const decisionRow = z
  .object({
    disposition: z.string(),
    note: z.string().nullable(),
    decided_at: z.string(),
    owed_minor: z.number().nullable(),
    card_paid_minor: z.number().nullish(),
    reimbursement: z
      .object({
        stage: z.string(),
        covered_minor: z.number(),
        overpaid_minor: z.number(),
        paid_on: z.string().nullable(),
      })
      .transform((row) => ({
        stage: row.stage,
        coveredMinor: row.covered_minor,
        overpaidMinor: row.overpaid_minor,
        paidOn: row.paid_on,
      }))
      .nullish(),
  })
  .transform(
    ({
      decided_at: decidedAt,
      owed_minor: owedMinor,
      card_paid_minor: cardPaidMinor,
      ...row
    }) => {
      const decision = { ...row, decidedAt, owedMinor };

      return cardPaidMinor === undefined
        ? decision
        : { ...decision, cardPaidMinor };
    },
  )
  .nullable();

const previousDecisionRow = z
  .object({
    disposition: z.string(),
    note: z.string().nullable(),
    decided_at: z.string(),
    card_paid_minor: z.number().nullable(),
  })
  .transform((row) => ({
    disposition: row.disposition,
    note: row.note,
    decidedAt: row.decided_at,
    cardPaidMinor: row.card_paid_minor,
  }))
  .nullable();

const previousSubmissionRow = z
  .object({
    version: z.number(),
    amount_minor: z.number(),
    currency: z.string(),
  })
  .transform((row) => ({
    version: row.version,
    amountMinor: row.amount_minor,
    currency: row.currency,
    exponent: minorUnitExponent(row.currency),
  }))
  .nullable();

const ownExpenseRow = z
  .object({
    ...amountRow,
    claim_id: z.string(),
    version: z.number(),
    support_assignment_id: z.string(),
    label: z.string(),
    legal_entity_id: z.string(),
    legal_entity_name: z.string(),
    day_is_covered: z.boolean(),
    sent_version: z.number().nullable(),
    sent_details_hidden: z.boolean().default(false),
    sent_at: z.string().nullable(),
    sent_amount_minor: z.number().nullable(),
    sent_currency: z.string().nullable(),
    previous_submission: previousSubmissionRow,
    card_limit_minor: z.number().nullable().default(null),
    decision: decisionRow,
  })
  .refine((row) => {
    if (row.sent_version === null || row.sent_details_hidden) {
      return (
        (row.sent_version === null
          ? !row.sent_details_hidden
          : row.sent_version < row.version) &&
        row.sent_at === null &&
        row.sent_amount_minor === null &&
        row.sent_currency === null &&
        row.previous_submission === null &&
        row.decision === null
      );
    }

    return (
      row.sent_at !== null &&
      row.sent_amount_minor !== null &&
      row.sent_currency !== null &&
      (row.previous_submission === null ||
        row.previous_submission.version < row.sent_version)
    );
  })
  .transform((row) => ({
    ...amountOf(row),
    claimId: row.claim_id,
    version: row.version,
    supportAssignmentId: row.support_assignment_id,
    label: row.label,
    legalEntityId: row.legal_entity_id,
    legalEntityName: row.legal_entity_name,
    dayIsCovered: row.day_is_covered,
    cardLimitMinor: row.card_limit_minor,
    sent:
      row.sent_version === null
        ? null
        : {
            version: row.sent_version,
            sentAt: row.sent_at,
            amountMinor: row.sent_amount_minor,
            currency: row.sent_currency,
            exponent:
              row.sent_currency === null
                ? null
                : minorUnitExponent(row.sent_currency),
            previousSubmission: row.previous_submission,
            decision: row.decision,
          },
  }));

export const ownExpensesRow = z
  .object({
    outcome: z.literal("found"),
    assignment_revision: z.string().optional(),
    choices: z.array(choiceRow),
    expenses: z.array(ownExpenseRow),
    has_more: z.boolean(),
    observed_at: z.string(),
  })
  .transform((row) => {
    const page = {
      state: "found",
      choices: row.choices,
      expenses: row.expenses,
      hasMore: row.has_more,
      observedAt: row.observed_at,
    };

    return row.assignment_revision === undefined
      ? page
      : { ...page, assignmentRevision: row.assignment_revision };
  })
  .pipe(ownExpensesSchema);

const submittedExpenseRow = z
  .object({
    ...amountRow,
    submission_id: z.string(),
    claim_id: z.string(),
    version: z.number(),
    claimant: z.string(),
    legal_entity_name: z.string(),
    label: z.string(),
    relationship: z.string(),
    sent_at: z.string(),
    replaces_earlier: z.boolean(),
    previous_submission: previousSubmissionRow,
    previous_decision: previousDecisionRow.default(null),
    card_limit_minor: z.number().nullable().default(null),
    changed_since: z.boolean(),
    reviewer: z.object({
      is_you: z.boolean(),
      name: z.string(),
      problem: z.string().nullable(),
    }),
    decision: decisionRow,
  })
  .refine((row) =>
    row.previous_submission === null
      ? !row.replaces_earlier
      : row.replaces_earlier && row.previous_submission.version < row.version,
  )
  .transform((row) => ({
    ...amountOf(row),
    submissionId: row.submission_id,
    claimId: row.claim_id,
    version: row.version,
    claimant: row.claimant,
    legalEntityName: row.legal_entity_name,
    label: row.label,
    relationship: row.relationship,
    sentAt: row.sent_at,
    replacesEarlier: row.replaces_earlier,
    previousSubmission: row.previous_submission,
    previousDecision: row.previous_decision,
    cardLimitMinor: row.card_limit_minor,
    changedSince: row.changed_since,
    reviewer: {
      isYou: row.reviewer.is_you,
      name: row.reviewer.name,
      canReview: row.reviewer.problem === null,
    },
    decision: row.decision,
  }));

export const submittedExpensesRow = z
  .object({
    outcome: z.literal("found"),
    expenses: z.array(submittedExpenseRow),
    has_more: z.boolean(),
    observed_at: z.string(),
  })
  .transform((row) => ({
    expenses: row.expenses,
    hasMore: row.has_more,
    observedAt: row.observed_at,
  }))
  .pipe(submittedExpensesSchema);

const savedRow = z
  .object({ outcome: z.string(), claim_id: z.string(), version: z.number() })
  .transform(({ claim_id: claimId, ...row }) => ({ ...row, claimId }))
  .pipe(expenseClaimSavedSchema);

export const staleRow = z.object({ outcome: z.literal("stale") });

export const reusedRow = z.object({
  outcome: z.literal("semantic_conflict"),
  reason: z.literal("command_reused"),
});

export const expenseClaimSaveRow = z.union([
  savedRow,
  missingRow,
  staleRow,
  reusedRow,
  z.object({
    outcome: z.literal("blocked"),
    reason: expenseClaimBlockSchema,
  }),
]);

const decidedRow = z
  .object({
    outcome: z.string(),
    claim_id: z.string(),
    version: z.number(),
    disposition: z.string(),
  })
  .transform(({ claim_id: claimId, ...row }) => ({ ...row, claimId }))
  .pipe(expenseDecidedSchema);

export const expenseDecisionRow = z.union([
  decidedRow,
  missingRow,
  staleRow,
  reusedRow,
  z.object({
    outcome: z.literal("blocked"),
    reason: expenseDecisionBlockSchema,
  }),
]);

export const expenseCardPaymentRow = z.union([
  ...expenseDecisionRow.options,
  z.object({ outcome: z.literal("invalid") }),
]);
