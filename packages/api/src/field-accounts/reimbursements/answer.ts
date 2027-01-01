import { z } from "zod";

import {
  currencyCode,
  exponent,
  reimbursementStageSchema,
} from "../expenses/claim-answer";

export const REIMBURSEMENT_TEXT_LIMIT = 200;

export const PACKAGE_AMOUNTS_LIMIT = 100;

export const reimbursementSectionSchema = z.enum([
  "attention",
  "ready",
  "waiting",
  "recorded",
]);

export type ReimbursementSection = z.infer<typeof reimbursementSectionSchema>;

export const handoffMethodSchema = z.enum([
  "sent_file",
  "on_paper",
  "entered_by_hand",
]);

export type HandoffMethod = z.infer<typeof handoffMethodSchema>;

const boughtSchema = z.object({
  amountId: z.string(),
  merchant: z.string(),
  incurredOn: z.iso.date(),
});

const paymentRecordSchema = z.object({
  recordId: z.string(),
  kind: z.enum([
    "payment",
    "return",
    "payment_correction",
    "return_correction",
  ]),
  amountMinor: z.int(),
  happenedOn: z.iso.date().nullable(),
  reference: z.string().nullable(),
  recordedAt: z.string(),
  corrected: z.boolean(),
  kept: z
    .array(boughtSchema.extend({ keptMinor: z.int().nonnegative() }))
    .nullable(),
});

export type PaymentRecord = z.infer<typeof paymentRecordSchema>;

const reimbursementSchema = boughtSchema.extend({
  claimId: z.string(),
  payeeId: z.string(),
  payee: z.string(),
  isYou: z.boolean(),
  legalEntityId: z.string(),
  legalEntityName: z.string(),
  currency: currencyCode,
  exponent,
  owedMinor: z.int().positive(),
  coveredMinor: z.int().nonnegative(),
  overpaidMinor: z.int().nonnegative(),
  stage: reimbursementStageSchema,
  approvedAt: z.string(),
  handoff: z
    .object({
      packageId: z.string(),
      number: z.int().positive(),
      handedTo: z.string(),
      method: handoffMethodSchema,
      handedOn: z.iso.date(),
      reference: z.string().nullable(),
    })
    .nullable(),
  packages: z.array(
    z.object({
      packageId: z.string(),
      number: z.int().positive(),
      preparedAt: z.string(),
      preparedBy: z.string(),
    }),
  ),
  records: z.array(paymentRecordSchema),
});

export type Reimbursement = z.infer<typeof reimbursementSchema>;

export const reimbursementsAnswerSchema = z.object({
  amounts: z.array(reimbursementSchema),
  hasMore: z.boolean(),
  observedAt: z.string(),
});

export type ReimbursementsAnswer = z.infer<typeof reimbursementsAnswerSchema>;

const reimbursementPackageSchema = z.object({
  packageId: z.string(),
  number: z.int().positive(),
  legalEntityId: z.string(),
  legalEntityName: z.string(),
  currency: currencyCode,
  exponent,
  preparedAt: z.string(),
  handedOn: z.iso.date().nullable(),
  items: z
    .array(
      boughtSchema.extend({
        payeeId: z.string(),
        payee: z.string(),
        isYou: z.boolean(),
        amountMinor: z.int().positive(),
      }),
    )
    .min(1),
});

export type ReimbursementPackage = z.infer<typeof reimbursementPackageSchema>;

export const reimbursementPackagesAnswerSchema = z.object({
  packages: z.array(reimbursementPackageSchema),
  hasMore: z.boolean(),
  observedAt: z.string(),
});

export type ReimbursementPackagesAnswer = z.infer<
  typeof reimbursementPackagesAnswerSchema
>;

export const reimbursementBlockSchema = z.enum([
  "not_together",
  "own_expense",
  "day_is_ahead",
  "day_before_expense",
  "day_before_payment",
  "not_handed_over",
  "more_than_paid",
  "returned_already",
  "already_recorded",
  "too_large",
]);

export type ReimbursementBlock = z.infer<typeof reimbursementBlockSchema>;

export const recordedForAnotherSchema = z.object({
  outcome: z.literal("blocked"),
  reason: z.literal("recorded_for_another"),
  merchant: z.string(),
  incurredOn: z.iso.date(),
});

export const packageSavedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay", "already_prepared"]),
  packageId: z.string(),
});

export type PackageSaved = z.infer<typeof packageSavedSchema>;

export const paymentSavedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  recordId: z.string(),
});

export type PaymentSaved = z.infer<typeof paymentSavedSchema>;

export const moreThanOwedSchema = z.object({
  outcome: z.literal("blocked"),
  reason: z.literal("more_than_owed"),
  overpaidMinor: z.int().positive(),
});
