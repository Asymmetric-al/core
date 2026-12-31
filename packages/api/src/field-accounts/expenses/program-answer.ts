import { z } from "zod";

const expenseProgramStateSchema = z.enum(["on", "off"]);

const expenseProgramVersionSchema = z.object({
  state: expenseProgramStateSchema,
  startsOn: z.iso.date(),
  currency: z.string().nullable(),
  reviewerId: z.string().nullable(),
});

export type ExpenseProgramVersion = z.infer<typeof expenseProgramVersionSchema>;

export const expenseReviewerProblemSchema = z.enum([
  "reviewer_not_eligible",
  "reviewer_could_claim",
]);

const expenseReviewerSchema = z.object({
  reviewerId: z.string(),
  name: z.string(),
  problem: expenseReviewerProblemSchema.nullable(),
});

export type ExpenseReviewer = z.infer<typeof expenseReviewerSchema>;

const expenseProgramSetupSchema = z.object({
  legalEntityId: z.string(),
  version: z.number().int().nonnegative(),
  current: expenseProgramVersionSchema.nullable(),
  planned: expenseProgramVersionSchema.nullable(),
  canStart: z.boolean(),
  timeZone: z.string().nullable(),
  today: z.iso.date().nullable(),
  currency: z.string().nullable(),
  reviewers: z.array(expenseReviewerSchema),
  observedAt: z.string(),
});

export type ExpenseProgramSetup = z.infer<typeof expenseProgramSetupSchema>;

export const expenseProgramAnswerSchema = z.object({
  legalEntities: z.array(z.object({ id: z.string(), name: z.string() })).min(1),
  setup: expenseProgramSetupSchema.nullable(),
});

export type ExpenseProgramAnswer = z.infer<typeof expenseProgramAnswerSchema>;

export const expenseProgramBlockSchema = z.enum([
  "not_available_yet",
  "time_zone_missing",
  "currency_not_confirmed",
  "starts_too_early",
  "already_off",
  ...expenseReviewerProblemSchema.options,
]);

export type ExpenseProgramBlock = z.infer<typeof expenseProgramBlockSchema>;

export const expenseProgramSavedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  state: expenseProgramStateSchema,
  version: z.number().int().positive(),
  startsOn: z.iso.date(),
  superseded: z.boolean(),
});

export type ExpenseProgramSaved = z.infer<typeof expenseProgramSavedSchema>;
