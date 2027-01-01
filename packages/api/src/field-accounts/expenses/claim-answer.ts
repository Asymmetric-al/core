import { z } from "zod";

export const MERCHANT_LIMIT = 200;

export const BUSINESS_PURPOSE_LIMIT = 500;

export const DECISION_NOTE_LIMIT = 500;

export const currencyCode = z.string().regex(/^[a-z]{3}$/u);

export const exponent = z.literal([0, 2, 3, 4]);

const amountMinor = z.int().positive();

const expenseChoiceSchema = z.object({
  supportAssignmentId: z.string(),
  label: z.string(),
  legalEntityId: z.string(),
  legalEntityName: z.string(),
  currency: currencyCode,
  exponent,
  today: z.iso.date(),
});

export type ExpenseChoice = z.infer<typeof expenseChoiceSchema>;

export const reimbursementStageSchema = z.enum([
  "ready",
  "waiting",
  "partly_paid",
  "returned",
  "recorded",
  "overpaid",
]);

export type ReimbursementStage = z.infer<typeof reimbursementStageSchema>;

const expenseDecisionSchema = z.object({
  disposition: z.enum([
    "approved",
    "needs_information",
    "rejected",
    "excluded",
  ]),
  note: z.string().nullable(),
  decidedAt: z.string(),
  owedMinor: amountMinor.nullable(),
  cardPaidMinor: amountMinor.nullish(),
  reimbursement: z
    .object({
      stage: reimbursementStageSchema,
      coveredMinor: z.int().nonnegative(),
      overpaidMinor: z.int().nonnegative(),
      paidOn: z.iso.date().nullable(),
    })
    .nullish(),
});

export type ExpenseDecision = z.infer<typeof expenseDecisionSchema>;

const submissionAmountSchema = z.object({
  version: z.int().positive(),
  amountMinor,
  currency: currencyCode,
  exponent,
});

const sentExpenseSchema = z.union([
  submissionAmountSchema.extend({
    sentAt: z.string(),
    previousSubmission: submissionAmountSchema.nullable(),
    decision: expenseDecisionSchema.nullable(),
  }),
  z.object({
    version: z.int().positive(),
    sentAt: z.null(),
    amountMinor: z.null(),
    currency: z.null(),
    exponent: z.null(),
    previousSubmission: z.null(),
    decision: z.null(),
  }),
]);

const sentWithoutAmountsSchema = z.strictObject({
  version: z.int().positive(),
  sentAt: z.string(),
  decision: expenseDecisionSchema.nullable(),
  amountMinor: z.never().optional(),
  currency: z.never().optional(),
  exponent: z.never().optional(),
  previousSubmission: z.never().optional(),
});

const ownExpenseSchema = z
  .object({
    claimId: z.string(),
    version: z.int().positive(),
    supportAssignmentId: z.string(),
    label: z.string(),
    legalEntityId: z.string(),
    legalEntityName: z.string(),
    incurredOn: z.iso.date(),
    merchant: z.string(),
    businessPurpose: z.string(),
    currency: currencyCode,
    exponent,
    amountMinor,
    dayIsCovered: z.boolean(),
    cardLimitMinor: z.int().nonnegative().nullish(),
    sent: sentExpenseSchema.or(sentWithoutAmountsSchema).nullable(),
  })
  .refine(
    ({ sent, version }) =>
      sent === null ||
      sent.version < version ||
      (sent.version === version && sent.sentAt !== null),
  );

export type OwnExpense = z.infer<typeof ownExpenseSchema>;

const ownExpensesPageSchema = z.object({
  state: z.literal("found"),
  assignmentRevision: z
    .string()
    .regex(/^[0-9a-f]{32}$/u)
    .optional(),
  choices: z.array(expenseChoiceSchema),
  expenses: z.array(ownExpenseSchema),
  hasMore: z.boolean(),
  observedAt: z.string(),
});

export const ownExpensesSchema = ownExpensesPageSchema.extend({
  expenses: z.array(
    ownExpenseSchema.safeExtend({
      cardLimitMinor: z.int().nonnegative().nullable(),
      sent: sentExpenseSchema.nullable(),
    }),
  ),
});

export type OwnExpenses = z.infer<typeof ownExpensesPageSchema>;

export const ownExpensesAnswerSchema = z.discriminatedUnion("state", [
  ownExpensesPageSchema,
  z.object({ state: z.literal("not_found") }),
]);

export type OwnExpensesAnswer = z.infer<typeof ownExpensesAnswerSchema>;

export const ownExpensesEntrySchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("offered") }),
  z.object({ state: z.literal("not_found") }),
]);

export const expenseClaimBlockSchema = z.enum([
  "expenses_are_off",
  "day_is_ahead",
  "other_currency",
  "day_is_not_covered",
  "nobody_can_review",
  "already_sent",
  "paid_by_card",
]);

export type ExpenseClaimBlock = z.infer<typeof expenseClaimBlockSchema>;

export const expenseClaimSavedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  claimId: z.string(),
  version: z.int().positive(),
});

export type ExpenseClaimSaved = z.infer<typeof expenseClaimSavedSchema>;

const submittedExpenseSchema = z.object({
  submissionId: z.string(),
  claimId: z.string(),
  version: z.int().positive(),
  claimant: z.string(),
  legalEntityName: z.string(),
  label: z.string(),
  incurredOn: z.iso.date(),
  merchant: z.string(),
  businessPurpose: z.string(),
  currency: currencyCode,
  exponent,
  amountMinor,
  relationship: z.literal("unresolved"),
  sentAt: z.string(),
  replacesEarlier: z.boolean(),
  previousSubmission: submissionAmountSchema.nullable(),
  previousDecision: expenseDecisionSchema
    .pick({ disposition: true, note: true, decidedAt: true })
    .extend({ cardPaidMinor: amountMinor.nullable() })
    .nullable(),
  cardLimitMinor: z.int().nonnegative().nullable(),
  changedSince: z.boolean(),
  reviewer: z.object({
    isYou: z.boolean(),
    name: z.string(),
    canReview: z.boolean(),
  }),
  decision: expenseDecisionSchema.nullable(),
});

const submittedExpenseAnswerSchema = submittedExpenseSchema.partial({
  previousSubmission: true,
  previousDecision: true,
  cardLimitMinor: true,
});

export type SubmittedExpense = z.infer<typeof submittedExpenseAnswerSchema>;

export const expenseDecisionBlockSchema = z.enum([
  "own_expense",
  "sent_to_another",
  "cannot_review",
  "cannot_answer",
]);

export type ExpenseDecisionBlock = z.infer<typeof expenseDecisionBlockSchema>;

export const expenseDecidedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  claimId: z.string(),
  version: z.int().positive(),
  disposition: z.enum(["approved", "needs_information", "rejected"]),
});

export type ExpenseDecided = z.infer<typeof expenseDecidedSchema>;

export const submittedExpensesSchema = z.object({
  expenses: z.array(submittedExpenseSchema),
  hasMore: z.boolean(),
  observedAt: z.string(),
});

export const submittedExpensesAnswerSchema = submittedExpensesSchema.extend({
  expenses: z.array(submittedExpenseAnswerSchema),
});

export type SubmittedExpensesAnswer = z.infer<
  typeof submittedExpensesAnswerSchema
>;
