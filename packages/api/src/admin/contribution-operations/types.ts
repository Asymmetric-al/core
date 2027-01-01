import { z } from "zod";

import { onlinePaymentSchema } from "./online-payment";
import { postedApprovalFactsSchema } from "./approval-policy-answer";

import type { ContributionProviderData } from "./answers";
import type { ReceiptDeliveryOutcome } from "./receipt-delivery";
import type { JsonObject } from "@asym/database/types";

export { onlinePaymentText } from "./online-payment";

export type { ReceiptDeliveryOutcome } from "./receipt-delivery";

export const CONTRIBUTION_ACTION_TYPES = [
  "resend_receipt",
  "approve_staged_gift",
  "refund",
  "donor_relink",
  "amount_correction",
  "designation_correction",
  "fund_correction",
  "allocation_correction",
  "receipt_correction",
  "statement_correction",
  "payment_state_correction",
] as const;

export type ContributionActionType = (typeof CONTRIBUTION_ACTION_TYPES)[number];

export type StoredBatchOperation =
  | ContributionActionType
  | "retry_staged_gift"
  | "crm_repost"
  | "stripe_replay";

export const CONTRIBUTION_SOURCE_SURFACES = [
  "contribution_hub",
  "donor_crm_record",
  "automation",
  "bulk_action",
  "api",
] as const;

export type ContributionSourceSurface =
  (typeof CONTRIBUTION_SOURCE_SURFACES)[number];

export type ContributionRiskLevel = "low" | "medium" | "high";

export type ContributionPermission = "finance:manage_contributions";

export type ContributionReasonMode = "optional" | "required";

export interface ContributionOperationOrganizationSettings {
  defaultReasonMode?: ContributionReasonMode;
  allowUserReasonPromptReduction?: boolean;
}

export interface ContributionOperationUserPreferences {
  reduceReasonPrompts?: boolean;
}

export interface ContributionActionPolicy {
  actionType: ContributionActionType;
  riskLevel: ContributionRiskLevel;
  requiresReason: boolean;
  requiresConfirmation: boolean;
  canSuppressReason: boolean;
  requiredPermission: ContributionPermission | null;
  nonSuppressibleReason: boolean;
}

export interface ContributionOperationAuditEventInput {
  tenantId: string;
  actorProfileId: string | null;
  contributionId: string;
  stagedGiftId?: string | null;
  donorId?: string | null;
  actionType: ContributionActionType;
  sourceSurface: ContributionSourceSurface;
  reason?: string | null;
  correctionId?: string | null;
  providerOutcome?: ContributionProviderOutcome | null;
  beforeSummary?: JsonObject | null;
  afterSummary?: JsonObject | null;
  downstreamEffects?: JsonObject;
}

export type RefundRecordContext = Pick<
  ContributionOperationAuditEventInput,
  "actorProfileId" | "sourceSurface" | "stagedGiftId" | "reason"
>;

export interface ContributionProviderOutcome {
  provider: "stripe" | "resend" | "twenty" | "platform";
  status: string;
  referenceId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  raw?: ContributionProviderData;
}

const FAILED_PROVIDER_OUTCOME_STATUSES: ReadonlySet<string> = new Set([
  "failed",
  "local_update_failed",
  "canceled",
  "requires_action",
]);

export function isFailedProviderOutcomeStatus(
  status: string | null | undefined,
): boolean {
  return (
    status !== null &&
    status !== undefined &&
    FAILED_PROVIDER_OUTCOME_STATUSES.has(status)
  );
}

/**
 * Correction status recorded for a provider outcome. A pending provider
 * outcome (for example an ACH refund Stripe accepted but has not confirmed)
 * must be recorded as "pending" — never "applied" — so the correction and
 * audit trail do not imply finality before the provider confirms (#265).
 */
export function correctionStatusForProviderOutcome(
  status: string | null | undefined,
): "applied" | "failed" | "pending" {
  if (isFailedProviderOutcomeStatus(status)) {
    return "failed";
  }

  if (status === "pending") {
    return "pending";
  }

  return "applied";
}

export const CONTRIBUTION_REFERENCE_KINDS = [
  "posted_gift",
  "correction",
  "receipt_request",
] as const;

export interface ContributionActionReference {
  kind: (typeof CONTRIBUTION_REFERENCE_KINDS)[number];
  id: string;
}

export interface ContributionActionResult<TContribution = unknown> {
  receiptRequest?: { state: string | null; factsVersion: number | null };
  canonicalContribution: TContribution;
  reference?: ContributionActionReference;
  auditEventId: string;
  correctionId?: string | null;
  /** Pending correction request id when approval policy gated the action. */
  correctionRequestId?: string | null;
  /** Whether the correction applied immediately or awaits approval. */
  approvalStatus?: "applied" | "pending_approval";
  /** Adjustment record id when the action applied an adjustment (ADR-CD-004). */
  adjustmentId?: string | null;
  /** Updated receipt delivery outcome for receipt-affecting corrections. */
  receiptOutcome?: ReceiptDeliveryOutcome | null;
  /** True when an idempotent retry returned the previously applied adjustment. */
  idempotentReplay?: boolean;
  decisionRecorded?: boolean;
  taskIds: string[];
  providerOutcome?: ContributionProviderOutcome | null;
}

export const POSTED_CHANGE_ACTIONS = [
  "amount_correction",
  "fund_correction",
  "designation_correction",
  "anonymity_correction",
  "imported_void",
  "refund",
] as const;

export type PostedChangeAction = (typeof POSTED_CHANGE_ACTIONS)[number];

const cents = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const allocation = z.guid().optional();
const decisionState = z.enum(["pending", "approved", "refused"]);

const requestFields = {
  id: z.guid(),
  reason: z.string(),
  status: decisionState,
  decisionReason: z.string().nullable().optional(),
  canDecide: z.boolean(),
  giftChanged: z.boolean().optional(),
};

const postedChangeProposals = {
  amount_correction: z.strictObject({ amountCents: cents }),
  refund: z.strictObject({
    amountCents: cents,
    lines: z.record(z.guid(), cents).optional(),
  }),
  fund_correction: z.strictObject({
    fundId: z.string().min(1),
    lineId: allocation,
  }),
  designation_correction: z.strictObject({
    designation: z.string(),
    lineId: allocation,
  }),
  anonymity_correction: z.strictObject({ anonymous: z.boolean() }),
  imported_void: z.strictObject({}),
} satisfies Record<PostedChangeAction, z.ZodType>;

type ObjectBuilder = typeof z.strictObject;

function changeVariant<
  Action extends PostedChangeAction,
  Fields extends Record<string, z.ZodType>,
>(build: ObjectBuilder, action: Action, fields: Fields) {
  return build({
    ...fields,
    action: z.literal(action),
    proposal: postedChangeProposals[action],
  });
}

function postedChangeUnion<Fields extends Record<string, z.ZodType>>(
  build: ObjectBuilder,
  fields: Fields,
) {
  return z.discriminatedUnion("action", [
    changeVariant(build, "amount_correction", fields),
    changeVariant(build, "refund", fields),
    changeVariant(build, "fund_correction", fields),
    changeVariant(build, "designation_correction", fields),
    changeVariant(build, "anonymity_correction", fields),
    changeVariant(build, "imported_void", fields),
  ]);
}

export function postedChangeCommand<Fields extends Record<string, z.ZodType>>(
  fields: Fields,
) {
  return postedChangeUnion(z.strictObject, fields);
}

export const postedChangeViewSchema = postedChangeUnion(
  z.object,
  requestFields,
);

const postedChangeSchema = postedChangeCommand({});

export type PostedChange = z.infer<typeof postedChangeSchema>;

export type PostedChangeView = z.infer<typeof postedChangeViewSchema>;

export const postedGiftHistoryItemSchema = z.object({
  id: z.string(),
  at: z.string(),
  kind: z.string(),
  deltaCents: z.number().int().nullish(),
  lineNumber: z.number().int().positive().nullish(),
  fromFund: z.string().nullish(),
  toFund: z.string().nullish(),
  designation: z.string().nullish(),
  anonymous: z.boolean().nullish(),
  reason: z.string().nullish(),
  author: z.string().nullish(),
});

export type PostedGiftHistoryItem = z.infer<typeof postedGiftHistoryItemSchema>;

export const postedChangesViewSchema = z.object({
  giftId: z.guid(),
  currency: z.string().regex(/^[a-z]{3}$/i),
  imported: z.boolean(),
  funds: z.array(z.object({ id: z.guid(), name: z.string() })),
  canRequest: z.boolean(),
  canRefund: z.boolean(),
  requests: z.array(postedChangeViewSchema),
  revision: z.number().int().nonnegative().optional(),
  directActions: z.array(z.enum(POSTED_CHANGE_ACTIONS)).default([]),
  lines: z
    .array(z.object({ id: z.guid(), number: z.number().int().positive() }))
    .default([]),
  history: z.array(postedGiftHistoryItemSchema).nullish(),
  historyTruncated: z.boolean().nullish(),
  corrected: z.boolean().nullish(),
  originalAmountCents: z.number().int().nullish(),
  onlinePayment: onlinePaymentSchema.nullish(),
  approval: postedApprovalFactsSchema.optional(),
});

export type PostedChangesView = z.infer<typeof postedChangesViewSchema>;

const shownCents = z.object({
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
});

const receiptChange = z.enum(["none", "unchanged", "replaced", "withdrawn"]);

const shownPurposes = z.object({
  label: z.string(),
  purposes: z.array(
    z.object({
      name: z.string(),
      amountCents: z.number().int().nonnegative().nullable(),
    }),
  ),
  feeCoverCents: z.number().int().nonnegative(),
});

const effectFields = {
  giftId: z.guid(),
  currency: z.string().regex(/^[a-z]{3}$/i),
  revision: z.number().int().nonnegative(),
  version: z.string().min(1),
  receipt: receiptChange,
};

const purposeFields = {
  ...effectFields,
  amount: shownCents,
  shown: z.object({ from: shownPurposes, to: shownPurposes }),
};

export const postedChangeEffectSchema = z.discriminatedUnion("action", [
  z.object({ ...purposeFields, action: z.literal("amount_correction") }),
  z.object({ ...purposeFields, action: z.literal("fund_correction") }),
  z.object({ ...purposeFields, action: z.literal("designation_correction") }),
  z.object({
    ...effectFields,
    action: z.literal("refund"),
    refunded: shownCents,
    later: z
      .object({
        waitingCents: z.number().int().positive(),
        refundedCents: z.number().int().positive(),
        receipt: receiptChange,
      })
      .nullable(),
  }),
  z.object({
    ...effectFields,
    action: z.literal("anonymity_correction"),
    anonymous: z.object({ from: z.boolean(), to: z.boolean() }),
  }),
  z.object({
    ...effectFields,
    action: z.literal("imported_void"),
    voided: z.literal(true),
  }),
]);

export type PostedChangeEffect = z.infer<typeof postedChangeEffectSchema>;

export const postedDecisionResult = z.object({
  id: z.guid(),
  status: decisionState,
});

export const postedExecutionResult = z.object({
  id: z.guid(),
  status: z.enum(["pending", "approved", "refused", "applied", "queued"]),
});
