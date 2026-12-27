import { z } from "zod";

import { SUPPORTED_SORT_FIELDS } from "./query";
import { receiptDeliveryStateSchema } from "../contribution-shared/receipt-delivery-state";
import {
  sharedContributionCrmPostStatusSchema,
  sharedContributionPaymentStatusSchema,
  sharedContributionReceiptStatusSchema,
  sharedContributionRowFieldsSchema,
} from "../contribution-shared/row-schema";

import type { ContributionGridRow } from "./model";
import type { AdminContributionsFilters } from "./query";

export const contributionGridRowSchema = z.object({
  shared: sharedContributionRowFieldsSchema,
  id: z.string(),
  donorId: z.string().nullable(),
  donorName: z.string(),
  donorEmail: z.string(),
  donorAvatar: z.string().nullable(),
  donorType: z.string().nullable(),
  donorPhone: z.string().nullable(),
  donorLocation: z.string().nullable(),
  organizationName: z.string().nullable(),
  amount: z.number(),
  amountGross: z.number(),
  amountNet: z.number().nullable(),
  amountFee: z.number().nullable(),
  amountTaxDeductible: z.number().nullable(),
  currency: z.string(),
  date: z.string(),
  contributionDate: z.string(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  settlementDate: z.string().nullable(),
  depositDate: z.string().nullable(),
  status: z.union([
    sharedContributionPaymentStatusSchema,
    z.literal("processing"),
  ]),
  subStatus: z.string().nullable(),
  type: z.enum(["One-time", "Recurring", "Pledge", "In-kind"]),
  paymentMethod: z.enum([
    "Credit Card",
    "Bank Transfer",
    "Check",
    "Cash",
    "PayPal",
    "Other",
  ]),
  source: z.enum(["Online", "Mobile", "In-person", "Mail", "Phone", "Import"]),
  fundId: z.string().nullable(),
  fundCode: z.string().nullable(),
  fundName: z.string(),
  missionaryId: z.string().nullable(),
  missionaryName: z.string().nullable(),
  campaignId: z.string().nullable(),
  receiptStatus: sharedContributionReceiptStatusSchema,
  receiptSent: z.boolean(),
  receiptSentAt: z.string().nullable(),
  receiptState: receiptDeliveryStateSchema.nullish(),
  stagedGiftId: z.string().nullable(),
  stagedGiftStatus: z
    .enum([
      "received",
      "needs_review",
      "ready_to_post",
      "posted",
      "failed",
      "refunded",
      "voided",
    ])
    .nullable(),
  stagedGiftReviewReason: z.string().nullable(),
  isLineBasedGift: z.boolean().optional(),
  crmPostStatus: sharedContributionCrmPostStatusSchema.nullable(),
  annualStatementEligible: z.boolean(),
  entryMethod: z.enum(["api", "manual", "import"]),
  reconciliationStatus: z.enum(["unreconciled", "review", "reconciled"]),
  transactionId: z.string().nullable(),
  externalTransactionId: z.string().nullable(),
  processorTransactionId: z.string().nullable(),
  notes: z.string().nullable(),
  notesPreview: z.string().nullable(),
  isAnonymous: z.boolean(),
  giverWithheld: z.boolean(),
}) satisfies z.ZodType<ContributionGridRow>;

const adminContributionsFiltersSchema = z.object({
  statuses: z.array(z.string()),
  contributionTypes: z.array(z.string()),
  paymentMethods: z.array(z.string()),
  sources: z.array(z.string()),
  fundIds: z.array(z.string()),
  missionaryIds: z.array(z.string()),
  receiptStatuses: z.array(sharedContributionReceiptStatusSchema),
  anonymousOnly: z.boolean(),
  dateFrom: z.string().nullable(),
  dateTo: z.string().nullable(),
  amountMin: z.number().nullable(),
  amountMax: z.number().nullable(),
}) satisfies z.ZodType<AdminContributionsFilters>;

export const adminContributionsListAnswerSchema = z.object({
  rows: z.array(contributionGridRowSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
  searchTruncated: z.boolean(),
  limit: z.number(),
  sort: z.object({
    field: z.enum(SUPPORTED_SORT_FIELDS),
    direction: z.enum(["asc", "desc"]),
  }),
  filters: adminContributionsFiltersSchema,
});

export type AdminContributionsListAnswer = z.infer<
  typeof adminContributionsListAnswerSchema
>;
