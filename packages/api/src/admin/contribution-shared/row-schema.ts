import { SHARED_CONTRIBUTION_PAYMENT_STATUSES } from "@asym/database/types";
import { z } from "zod";

import type {
  ContributionDesignationSet,
  SharedContributionRowFields,
} from "@asym/database/types";

export const sharedContributionPaymentStatusSchema = z.enum(
  SHARED_CONTRIBUTION_PAYMENT_STATUSES,
);

export const sharedContributionReceiptStatusSchema = z.enum([
  "sent",
  "pending",
  "failed",
  "not_sent",
  "unavailable",
]);

export const sharedContributionCrmPostStatusSchema = z.enum([
  "not_required",
  "queued",
  "posted",
  "failed",
  "blocked",
]);

export const sharedContributionRefundStateSchema = z.enum([
  "none",
  "partial_refund",
  "refunded",
]);

export const sharedContributionCorrectionStateSchema = z.enum([
  "none",
  "pending",
  "applied",
]);

export const sharedContributionRowFieldsSchema = z.object({
  receiptSuppressed: z.literal(true).optional(),
  recordedOutsideAsym: z.literal(true).optional(),
  amountNetOfRefunds: z.literal(true).optional(),
  postingState: z
    .enum(["needs_review", "ready_to_post", "posted", "closed"])
    .optional(),
  receiptDue: z.enum(["not_yet", "not_due"]).optional(),
  giftDatePending: z.literal(true).optional(),
  dispute: z
    .object({
      state: z.enum(["open", "lost"]),
      amountCents: z.number(),
      disputedCents: z.number().optional(),
      currencyCode: z.string(),
    })
    .optional(),
  donationId: z.string(),
  amountCents: z.number(),
  currencyCode: z.string(),
  giftDate: z.string(),
  donorId: z.string().nullable(),
  donorName: z.string(),
  designationSummary: z.object({
    fundId: z.string().nullable(),
    fundName: z.string(),
    missionaryId: z.string().nullable(),
    missionaryName: z.string().nullable(),
    lineCount: z.number(),
  }),
  paymentStatus: sharedContributionPaymentStatusSchema,
  receiptStatus: sharedContributionReceiptStatusSchema,
  crmPostStatus: sharedContributionCrmPostStatusSchema.nullable(),
  refundState: sharedContributionRefundStateSchema,
  refundedAmountCents: z.number(),
  correctionState: sharedContributionCorrectionStateSchema,
  recurringLinkState: z.enum(["agreement_linked", "provider_only", "none"]),
}) satisfies z.ZodType<SharedContributionRowFields>;

export const contributionDesignationSetSchema = z.object({
  lines: z.array(
    z.object({
      id: z.string(),
      amountCents: z.number(),
      currencyCode: z.string(),
      fundId: z.string().nullable(),
      fundName: z.string(),
      fundType: z.enum(["missionary", "project", "campaign", "general"]),
      restrictionClass: z
        .enum(["unrestricted", "purpose_restricted"])
        .optional(),
      missionaryId: z.string().nullable(),
      missionaryName: z.string().nullable(),
      memo: z.string().nullable(),
      restriction: z.string().nullable(),
      correctionState: sharedContributionCorrectionStateSchema,
    }),
  ),
  totalAmountCents: z.number(),
  reconcilesToGiftAmount: z.boolean(),
  issues: z.array(z.string()),
}) satisfies z.ZodType<ContributionDesignationSet>;
