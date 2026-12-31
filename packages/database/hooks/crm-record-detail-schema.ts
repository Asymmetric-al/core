import { z } from "zod";

import { partyKindSchema, partyOrgTypeSchema } from "../types/crm-parties";
import { SHARED_CONTRIBUTION_PAYMENT_STATUSES } from "../types/contribution-shared";

import type { CrmDonorDetailResponse } from "@asym/database/types";

const paymentStatus = z.enum(SHARED_CONTRIBUTION_PAYMENT_STATUSES);
const refundState = z.enum(["none", "partial_refund", "refunded"]);
const correctionState = z.enum(["none", "pending", "applied"]);

const actionType = z.enum([
  "approve_staged_gift",
  "resend_receipt",
  "refund",
  "amount_correction",
  "fund_correction",
]);

const inlineActions = z.looseObject({
  nextBestActionType: actionType.nullable(),
  entries: z.array(
    z.looseObject({
      actionType,
      available: z.boolean(),
      blockedReason: z.string().nullable(),
      nextStep: z.string().nullable(),
      riskLevel: z.enum(["low", "medium", "high"]),
    }),
  ),
});

const sharedContribution = z.looseObject({
  receiptSuppressed: z.literal(true).optional(),
  amountNetOfRefunds: z.literal(true).optional(),
  postingState: z
    .enum(["needs_review", "ready_to_post", "posted", "closed"])
    .optional(),
  receiptDue: z.enum(["not_yet", "not_due"]).optional(),
  giftDatePending: z.literal(true).optional(),
  dispute: z
    .looseObject({
      state: z.enum(["open", "lost"]),
      amountCents: z.number(),
      currencyCode: z.string(),
    })
    .optional(),
  donationId: z.string(),
  amountCents: z.number(),
  currencyCode: z.string(),
  giftDate: z.string(),
  donorId: z.string().nullable(),
  donorName: z.string(),
  designationSummary: z.looseObject({
    fundId: z.string().nullable(),
    fundName: z.string(),
    missionaryId: z.string().nullable(),
    missionaryName: z.string().nullable(),
    lineCount: z.number(),
  }),
  paymentStatus,
  receiptStatus: z.enum([
    "sent",
    "pending",
    "failed",
    "not_sent",
    "unavailable",
  ]),
  crmPostStatus: z
    .enum(["not_required", "queued", "posted", "failed", "blocked"])
    .nullable(),
  refundState,
  refundedAmountCents: z.number(),
  correctionState,
  recurringLinkState: z.enum(["agreement_linked", "provider_only", "none"]),
});

const gift = z.looseObject({
  shared: sharedContribution,
  id: z.string(),
  donationId: z.string(),
  stagedGiftId: z.string().nullable(),
  amountCents: z.number(),
  currencyCode: z.string(),
  giftDate: z.string().nullable(),
  paymentStatus: z.string().nullable(),
  receiptStatus: z.string().nullable(),
  crmPostStatus: z.string().nullable(),
  refundState: refundState.optional(),
  correctionState: correctionState.optional(),
  twentyRecordId: z.string().nullable(),
  fundId: z.string().nullable(),
  fundName: z.string().nullable(),
  missionaryId: z.string().nullable(),
  missionaryName: z.string().nullable(),
  inlineActions: inlineActions.optional(),
  postedOnly: z.literal(true).optional(),
  isAnonymous: z.boolean().optional(),
  recordedOutsideAsym: z.literal(true).optional(),
  voided: z.literal(true).optional(),
  receiptLabel: z.string().optional(),
  receiptDisplayStatus: sharedContribution.shape.receiptStatus.optional(),
});

const timelineEntry = z.looseObject({
  id: z.string(),
  kind: z.enum([
    "gift",
    "receipt",
    "note",
    "task",
    "activity",
    "support",
    "communication",
  ]),
  occurredAt: z.string(),
  dateKind: z.literal("started").optional(),
  title: z.string(),
  description: z.string().nullable(),
  authorName: z.string().optional(),
  amountCents: z.number().nullable(),
  currencyCode: z.string().nullable(),
  paymentStatus: paymentStatus.nullable(),
  source: z.enum(["platform", "twenty", "queued"]),
  visibility: z.enum(["standard", "restricted"]),
});

const donor = z.looseObject({
  id: z.string(),
  name: z.string().nullable(),
  title: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  kind: partyKindSchema,
  orgType: partyOrgTypeSchema.nullable(),
  primaryOrganization: z.string().nullable(),
  location: z.string().nullable(),
  status: z.string().nullable(),
  hasLogin: z.boolean(),
  detailsWithheld: z.boolean(),
  profileId: z.string().nullable(),
  missionaryName: z.string().nullish(),
  ownerAssignmentId: z.string().nullish(),
  notesPreview: z.string().nullable(),
  tags: z.array(z.string()),
  avatarUrl: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

const support = z.looseObject({
  lifetimeGivingCents: z.number(),
  unlistedGivingCents: z.number().optional(),
  givingByCurrency: z
    .array(
      z.looseObject({
        currencyCode: z.string().nullable(),
        lifetimeCents: z.number(),
        unlistedCents: z.number(),
      }),
    )
    .optional(),
  lastGiftAt: z.string().nullable(),
  activeRecurringCommitments: z.number(),
  lapsedCommitments: z.number(),
  atRiskCommitments: z.number(),
  byFund: z.array(
    z.looseObject({
      fundId: z.string().nullable(),
      fundName: z.string(),
      amountCents: z.number(),
    }),
  ),
  byMissionary: z.array(
    z.looseObject({
      missionaryId: z.string().nullable(),
      missionaryName: z.string(),
      amountCents: z.number(),
    }),
  ),
});

export const crmRecordDetailSchema: z.ZodType<CrmDonorDetailResponse> =
  z.looseObject({
    donor,
    giftHistory: z.array(gift),
    giftHistoryTruncated: z.boolean(),
    timeline: z.array(timelineEntry),
    timelineActivityTruncated: z.boolean(),
    timelineCommunicationTruncated: z.boolean(),
    duplicateWarnings: z.array(
      z.looseObject({
        id: z.string(),
        candidateId: z.string().nullable(),
        candidateLabel: z.string().nullable(),
        confidence: z.string().nullable(),
        score: z.number().nullable(),
        reason: z.string(),
      }),
    ),
    duplicateWarningsTruncated: z.boolean().optional(),
    support,
    privacy: z.looseObject({
      roleGate: z.enum(["staff", "admin"]),
      restrictedNotesVisible: z.boolean(),
      missionaryContactDataExposed: z.literal(false),
    }),
    reconciliation: z.looseObject({
      crmWriteMode: z.enum(["disabled", "enabled"]),
      platformPaymentTruth: z.literal(true),
    }),
  });
