import { z } from "zod";

import {
  CONTRIBUTION_ACTION_TYPES,
  CONTRIBUTION_SOURCE_SURFACES,
} from "./types";
import {
  contributionDesignationSetSchema,
  sharedContributionCrmPostStatusSchema,
  sharedContributionRowFieldsSchema,
} from "../contribution-shared/row-schema";

import type { ContributionActionAvailability } from "./action-availability";
import type { ContributionCrmPostState } from "./crm-post-state";
import type {
  ContributionDetail,
  ContributionDetailInput,
  CorrectionChangeLine,
} from "./detail-read-model";
import type {
  ReceiptDeliveryOption,
  ReceiptDeliveryOutcome,
  ReceiptDeliverySelection,
  ResolvedReceiptDeliverySelection,
} from "./receipt-delivery";
import type {
  ContributionActionResult,
  ContributionProviderOutcome,
} from "./types";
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
  donor: z.object({
    email: nullableString,
    doNotEmail: z.boolean(),
    doNotContact: z.boolean().optional(),
  }),
  approverChoosesFor: z.array(contributionActionTypeSchema).optional(),
}) satisfies z.ZodType<ContributionReceiptDeliveryView>;

export const viewerProjectedContributionDetailSchema = contributionDetailSchema
  .omit({ correctionRequests: true })
  .extend({
    canReviewPostedChanges: z.boolean().optional(),
    canResolveHolds: z.boolean().optional(),
    providerProof: providerProofSchema.nullable(),
    correctionRequests: z.array(
      correctionRequestSchema.extend({
        viewerCanDecide: z.boolean().optional(),
      }),
    ),
    receiptDelivery: receiptDeliveryViewSchema.nullish(),
    receiptFileVisible: z.boolean().optional(),
    correctedReceiptPending: z.boolean().optional(),
    receiptAttempt: z
      .object({
        id: z.guid(),
        status: z.string(),
        reconciliation: z.object({ kind: z.literal("ordinary") }).optional(),
        postedFileUnlinked: z.boolean().optional(),
        refusal: z
          .enum([
            "corrected_receipt_file_unavailable",
            "receipt_delivery_requires_review",
          ])
          .optional(),
      })
      .nullish(),
  }) satisfies z.ZodType<ViewerProjectedContributionDetail>;

export const contributionDetailAnswerSchema = z.object({
  contribution: viewerProjectedContributionDetailSchema,
  requestId: z.string(),
});

export type ContributionDetailAnswer = z.infer<
  typeof contributionDetailAnswerSchema
>;

export const giftHoldResolutionAnswerSchema = z.object({
  result: z.object({
    holdId: z.string(),
    stagedGiftId: z.string(),
    holdReason: z.string(),
    openHolds: z.number().int().nonnegative(),
  }),
  requestId: z.string(),
});

export type GiftHoldResolutionAnswer = z.infer<
  typeof giftHoldResolutionAnswerSchema
>;

export const largeGiftThresholdAnswerSchema = z.object({
  result: z.object({
    largeGiftThresholdCents: z.number().int().positive().nullable(),
  }),
  requestId: z.string(),
});

export type LargeGiftThresholdAnswer = z.infer<
  typeof largeGiftThresholdAnswerSchema
>;

const receiptDeliverySelectionSchema = z.object({
  choice: receiptDeliveryChoiceSchema,
  deferReason: nullableString.optional(),
}) satisfies z.ZodType<ReceiptDeliverySelection>;

const receiptDeliveryOutcomeSchema = z.object({
  status: z.enum([
    "emailed",
    "pdf_generated",
    "deferred",
    "blocked",
    "not_required",
    "failed",
    "pending",
    "superseded",
    "bounced",
    "unrecognized",
  ]),
  reason: nullableString,
  snapshotId: nullableString,
  affectedFields: z.array(z.string()),
  requested: receiptDeliverySelectionSchema.nullable(),
  confirmed: receiptDeliverySelectionSchema.nullable(),
}) satisfies z.ZodType<ReceiptDeliveryOutcome>;

const providerOutcomeSchema = z.object({
  provider: z.enum(["stripe", "resend", "twenty", "platform"]),
  status: z.string(),
  referenceId: nullableString.optional(),
  errorCode: nullableString.optional(),
  errorMessage: nullableString.optional(),
  raw: jsonRecord.optional(),
}) satisfies z.ZodType<ContributionProviderOutcome>;

export const contributionActionResultSchema = z.object({
  canonicalContribution: z.unknown(),
  auditEventId: z.string(),
  correctionId: nullableString.optional(),
  correctionRequestId: nullableString.optional(),
  approvalStatus: z.enum(["applied", "pending_approval"]).optional(),
  adjustmentId: nullableString.optional(),
  receiptOutcome: receiptDeliveryOutcomeSchema.nullish(),
  idempotentReplay: z.boolean().optional(),
  decisionRecorded: z.boolean().optional(),
  notification: z
    .object({
      decision: z.enum([
        "sent",
        "suppressed",
        "blocked",
        "failed",
        "not_required",
      ]),
      taskIds: z.array(z.string()).optional(),
    })
    .optional(),
  taskIds: z.array(z.string()),
  providerOutcome: providerOutcomeSchema.nullish(),
}) satisfies z.ZodType<ContributionActionResult>;

export const contributionActionAnswerSchema = z.object({
  result: contributionActionResultSchema,
  requestId: z.string(),
});

export type ContributionActionAnswer = z.infer<
  typeof contributionActionAnswerSchema
>;

interface StoredCorrectionRequest {
  id: string;
  tenantId: string;
  donationId: string;
  actionType: string;
  payload: Record<string, unknown>;
  reason: string;
  requestedByProfileId: string | null;
  sourceSurface: (typeof CONTRIBUTION_SOURCE_SURFACES)[number];
  status: "pending" | "approved" | "rejected" | "superseded";
  expectedRevision: string | null;
  receiptDeliveryProposal: Record<string, unknown>;
  decidedByProfileId: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  appliedAdjustmentId: string | null;
  approvalTaskId: string | null;
  followUpTaskId: string | null;
  lastReminderAt: string | null;
  escalatedAt: string | null;
  createdAt: string;
}

const correctionRequestRecordSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  donationId: z.string(),
  actionType: z.string(),
  payload: jsonRecord,
  reason: z.string(),
  requestedByProfileId: nullableString,
  sourceSurface: z.enum(CONTRIBUTION_SOURCE_SURFACES),
  status: z.enum(["pending", "approved", "rejected", "superseded"]),
  expectedRevision: nullableString,
  receiptDeliveryProposal: jsonRecord,
  decidedByProfileId: nullableString,
  decidedAt: nullableString,
  decisionReason: nullableString,
  appliedAdjustmentId: nullableString,
  approvalTaskId: nullableString,
  followUpTaskId: nullableString,
  lastReminderAt: nullableString,
  escalatedAt: nullableString,
  createdAt: z.string(),
}) satisfies z.ZodType<StoredCorrectionRequest>;

export const correctionDecisionAnswerSchema = z.object({
  request: correctionRequestRecordSchema,
  result: contributionActionResultSchema.nullable(),
  idempotentReplay: z.boolean(),
  requestId: z.string(),
});

export type CorrectionDecisionAnswer = z.infer<
  typeof correctionDecisionAnswerSchema
>;

export const REFUND_WITHOUT_CONNECTED_ACCOUNT_MESSAGE =
  "This organization has no connected Stripe account for this gift, so no refund was sent. Process the refund in Stripe and record it with a contribution correction.";

export const DONOR_RELINK_DECISION_UNSUPPORTED_MESSAGE =
  "Approving a donor relink request through the correction decision endpoint is not supported until database-enforced relink approvals ship.";

export const contributionOperatorRefusalSchema = z.object({
  error: z.enum([
    REFUND_WITHOUT_CONNECTED_ACCOUNT_MESSAGE,
    DONOR_RELINK_DECISION_UNSUPPORTED_MESSAGE,
  ]),
});
