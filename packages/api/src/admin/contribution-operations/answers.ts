import { z } from "zod";

import { CONTRIBUTION_ACTION_TYPES } from "./types";
import {
  contributionDesignationSetSchema,
  sharedContributionCrmPostStatusSchema,
  sharedContributionRowFieldsSchema,
} from "../contribution-shared/row-schema";

import type { ContributionActionAvailability } from "./action-availability";
import type { CorrectionChangeLine } from "./correction-request-change";
import type { ContributionCrmPostState } from "./crm-post-state";
import type {
  ContributionDetail,
  ContributionDetailInput,
} from "./detail-read-model";
import type {
  ReceiptDeliveryOption,
  ResolvedReceiptDeliverySelection,
} from "./receipt-delivery";
import type {
  ContributionProviderProof,
  ContributionReceiptDeliveryView,
  ViewerProjectedContributionDetail,
} from "./viewer-projection";
import type { ContributionAdjustmentRecord } from "../contribution-shared/effective-values";

const nullableString = z.string().nullable();
const jsonRecord = z.record(z.string(), z.unknown());

export const contributionActionTypeSchema = z.enum(CONTRIBUTION_ACTION_TYPES);

const receiptDeliveryChoiceSchema = z.enum(["email", "pdf", "defer"]);

const resolvedReceiptDeliverySelectionSchema = z.object({
  choice: receiptDeliveryChoiceSchema,
  deferReason: nullableString,
}) satisfies z.ZodType<ResolvedReceiptDeliverySelection>;

const correctionChangeLineSchema = z.object({
  label: z.string(),
  from: nullableString,
  to: z.string(),
}) satisfies z.ZodType<CorrectionChangeLine>;

const correctionRequestSchema = z.object({
  id: z.string(),
  actionType: z.string(),
  status: z.string(),
  reason: z.string(),
  requestedByProfileId: nullableString,
  createdAt: z.string(),
  receiptDeliveryProposal: resolvedReceiptDeliverySelectionSchema.nullish(),
  receiptAffectedFields: z.array(z.string()).optional(),
  requestedByName: nullableString.optional(),
  proposedChange: z.array(correctionChangeLineSchema).nullish(),
}) satisfies z.ZodType<ContributionDetail["correctionRequests"][number]>;

const stagedGift = z.object({
  id: z.string(),
  status: nullableString,
  receiptStatus: nullableString,
  crmPostStatus: nullableString,
  reviewReason: nullableString,
  twentyRecordId: nullableString,
  updatedAt: nullableString.optional(),
  holds: z
    .array(
      z.object({
        id: z.string(),
        reason: z.string(),
        label: nullableString,
        createdAt: nullableString,
        resolvedAt: nullableString,
        resolutionReason: nullableString,
      }),
    )
    .optional(),
});

const stagedGiftSchema: z.ZodType<ContributionDetailInput["stagedGift"]> =
  stagedGift.nullish();

const recurringAgreementSchema = z.object({
  id: z.string(),
  status: nullableString,
  frequency: nullableString,
  amountCents: z.number(),
  currencyCode: z.string(),
  fundId: nullableString,
  fundName: nullableString,
  missionaryId: nullableString,
  missionaryName: nullableString,
  nextExpectedGiftAt: nullableString,
  stripeSubscriptionId: nullableString,
  linkedGiftCount: z.number(),
  lastLinkedGiftAt: nullableString,
}) satisfies z.ZodType<
  NonNullable<ContributionDetailInput["recurringAgreement"]>
>;

const crmPostStatus = sharedContributionCrmPostStatusSchema.nullable();

const crmPostStateSchema = z.object({
  parent: z.object({
    status: crmPostStatus,
    twentyRecordId: nullableString,
    lastError: nullableString,
  }),
  designationRecords: z.array(
    z.object({
      allocationId: nullableString,
      status: crmPostStatus,
      twentyRecordId: nullableString,
      lastError: nullableString,
    }),
  ),
  failedScopes: z.array(
    z.discriminatedUnion("scope", [
      z.object({ scope: z.literal("parent") }),
      z.object({
        scope: z.literal("designation"),
        allocationId: nullableString,
      }),
    ]),
  ),
  adapterLimitation: nullableString,
}) satisfies z.ZodType<ContributionCrmPostState>;

const actionAvailabilitySchema = z.object({
  actionType: contributionActionTypeSchema,
  available: z.boolean(),
  blockedReason: nullableString,
  nextStep: nullableString,
  riskLevel: z.enum(["low", "medium", "high"]),
}) satisfies z.ZodType<ContributionActionAvailability>;

const adjustmentRecordSchema = z.object({
  id: z.string(),
  adjustmentType: z.string(),
  status: z.enum(["applied", "reversed"]),
  effectiveValues: z.object({
    amountCents: z.number().optional(),
    fundId: nullableString.optional(),
    missionaryId: nullableString.optional(),
    paymentStatus: z.string().optional(),
    designationLines: z
      .array(
        z.object({
          id: z.string(),
          amountCents: z.number(),
          fundId: nullableString,
          missionaryId: nullableString,
          memo: nullableString,
        }),
      )
      .optional(),
  }),
  reason: z.string(),
  actorProfileId: nullableString,
  sourceSurface: z.string(),
  createdAt: z.string(),
}) satisfies z.ZodType<ContributionAdjustmentRecord>;

export const contributionDetailSchema = z.object({
  shared: sharedContributionRowFieldsSchema,
  id: z.string(),
  tenantId: z.string(),
  donor: z
    .object({
      id: z.string(),
      profileId: nullableString,
      name: z.string(),
      email: nullableString,
      phoneNumbers: z.array(z.string()),
      location: nullableString,
      organization: nullableString,
    })
    .nullable(),
  gift: z.object({
    date: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    source: z.string(),
    campaignId: nullableString,
    pledgeId: nullableString,
  }),
  amount: z.object({
    value: z.number(),
    gross: z.number(),
    net: z.number().nullable(),
    fee: z.number().nullable(),
    taxDeductible: z.number().nullable(),
    currency: z.string(),
  }),
  payment: z.object({
    type: z.string(),
    method: z.string(),
    status: z.string(),
    lastFour: nullableString,
    stripe: z.object({
      paymentIntentId: nullableString,
      chargeId: nullableString,
      refundIds: z.array(z.string()),
      replayContext: jsonRecord.nullable(),
      livemode: z.boolean().nullish(),
    }),
  }),
  designations: contributionDesignationSetSchema,
  receipt: z.object({ status: z.string(), statementStatus: nullableString }),
  refund: z.object({
    status: z.enum(["none", "partial_refund", "refunded"]),
    amount: z.number(),
    refundedAt: nullableString,
  }),
  recurring: z.object({
    isRecurring: z.boolean(),
    interval: nullableString,
    pledgeId: nullableString,
    agreement: recurringAgreementSchema.nullable(),
    providerRecurrenceWithoutAgreement: z.boolean(),
  }),
  stagedGift: stagedGiftSchema,
  crm: crmPostStateSchema.extend({
    postStatus: nullableString,
    twentyRecordId: nullableString,
  }),
  auditEvents: z.array(
    z.object({
      id: z.string(),
      actionType: z.string(),
      sourceSurface: z.string(),
      reason: nullableString,
      createdAt: z.string(),
    }),
  ),
  corrections: z.array(
    z.object({
      id: z.string(),
      correctionType: z.string(),
      status: z.string(),
    }),
  ),
  correctionRequests: z.array(correctionRequestSchema),
  actionAvailability: z.array(actionAvailabilitySchema),
  isLineBasedGift: z.boolean(),
  isPostedLineBasedGift: z.boolean(),
  original: z.object({
    amountCents: z.number(),
    fundId: nullableString,
    missionaryId: nullableString,
    paymentStatus: z.string(),
  }),
  effective: z.object({
    amountCents: z.number(),
    fundId: nullableString,
    missionaryId: nullableString,
    paymentStatus: z.string(),
    changedFields: z.array(z.string()),
    materiallyDiffers: z.boolean(),
  }),
  adjustments: z.array(adjustmentRecordSchema),
  revision: z.string(),
  tasks: z.array(z.unknown()),
  batches: z.array(z.unknown()),
  donorVisible: z.object({
    status: z.enum([
      "Succeeded",
      "Processing",
      "Failed",
      "Partially Refunded",
      "Refunded",
    ]),
    historyUpdatedImmediately: z.literal(true),
    amount: z.number(),
    currency: z.string(),
  }),
}) satisfies z.ZodType<ContributionDetail>;

const providerProofSchema = z.object({
  paymentIntentId: nullableString,
  chargeId: nullableString,
  refundIds: z.array(z.string()),
  replayContext: jsonRecord.nullable(),
  dashboardUrls: z.object({
    paymentIntent: nullableString,
    charge: nullableString,
  }),
}) satisfies z.ZodType<ContributionProviderProof>;

const receiptDeliveryViewSchema = z.object({
  options: z.array(
    z.object({
      choice: receiptDeliveryChoiceSchema,
      available: z.boolean(),
      blockedReason: nullableString,
    }) satisfies z.ZodType<ReceiptDeliveryOption>,
  ),
  defaultChoice: receiptDeliveryChoiceSchema.nullable(),
  deferReasonRequired: z.boolean(),
  requireDeliveryAction: z.boolean(),
  donor: z.object({ email: nullableString, doNotEmail: z.boolean() }),
  approverChoosesFor: z.array(contributionActionTypeSchema).optional(),
}) satisfies z.ZodType<ContributionReceiptDeliveryView>;

export const viewerProjectedContributionDetailSchema = contributionDetailSchema
  .omit({ correctionRequests: true })
  .extend({
    providerProof: providerProofSchema.nullable(),
    correctionRequests: z.array(
      correctionRequestSchema.extend({
        viewerCanDecide: z.boolean().optional(),
      }),
    ),
    receiptDelivery: receiptDeliveryViewSchema.nullish(),
  }) satisfies z.ZodType<ViewerProjectedContributionDetail>;

export const contributionDetailAnswerSchema = z.object({
  contribution: viewerProjectedContributionDetailSchema,
  requestId: z.string(),
});

export type ContributionDetailAnswer = z.infer<
  typeof contributionDetailAnswerSchema
>;
