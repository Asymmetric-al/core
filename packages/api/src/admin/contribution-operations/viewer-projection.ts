import {
  canDecideCorrectionRequest,
  resolveCorrectionApprovalPolicy,
} from "./approval-policy";
import { firstReceiptNotGone } from "./catalog";
import {
  providerDashboardModeOfGift,
  stripeDashboardUrls,
  type ProviderDashboardMode,
} from "./provider-dashboard";
import { evaluateReceiptDeliveryOptions } from "./receipt-delivery";
import {
  buildCorrectionActionAvailability,
  buildCorrectionRequestAvailability,
  isContributionOperationActionType,
  isCorrectionRequestActionType,
  stripeReplayAvailability,
  viewerCanUseContributionOperation,
} from "./viewer-action-availability";

import type { ContributionActionAvailability } from "./action-availability";
import type { CorrectionApprovalPolicy } from "./approval-policy";
import type { ContributionDetail } from "./detail-read-model";
import type {
  ReceiptDeliveryChoice,
  ReceiptDeliveryDonorContext,
  ReceiptDeliveryOption,
  TenantReceiptDeliveryPolicy,
} from "./receipt-delivery";
import type {
  ContributionActionResult,
  ContributionActionType,
  ContributionProviderOutcome,
} from "./types";

export { stripeReplayAvailability } from "./viewer-action-availability";

/**
 * Role-gated provider proof (ADR-CD-014 / ADR-CD-015).
 *
 * Normal staff see payment summaries without raw provider identifiers.
 * Authorized finance/admin operators (contributions.use_provider_actions)
 * get an expandable proof block with provider ids and dashboard links, plus
 * the safe provider actions. Raw provider payloads and secrets are never
 * part of the detail payload for unauthorized viewers.
 */

export interface ContributionProviderProof {
  paymentIntentId: string | null;
  chargeId: string | null;
  refundIds: string[];
  replayContext: Record<string, unknown> | null;
  dashboardUrls: {
    paymentIntent: string | null;
    charge: string | null;
  };
}

/**
 * Updated receipt delivery context for the detail GET payload (#263).
 * Attached only when the gift's receipt was already sent — the only state in
 * which a correction can invalidate a communicated receipt.
 */
export interface ContributionReceiptDeliveryView {
  options: ReceiptDeliveryOption[];
  defaultChoice: ReceiptDeliveryChoice | null;
  deferReasonRequired: boolean;
  requireDeliveryAction: boolean;
  donor: Omit<ReceiptDeliveryDonorContext, "doNotContact"> & {
    doNotContact?: boolean;
  };
  approverChoosesFor?: ContributionActionType[];
}

export type ViewerProjectedCorrectionRequest =
  ContributionDetail["correctionRequests"][number] & {
    /** Whether this viewer may approve/reject the request (ADR-CD-025). */
    viewerCanDecide: boolean;
  };

export type ViewerProjectedContributionDetail = Omit<
  ContributionDetail,
  "correctionRequests"
> & {
  canReviewPostedChanges?: boolean;
  /** Present only for viewers with contributions.use_provider_actions. */
  providerProof: ContributionProviderProof | null;
  /**
   * `viewerCanDecide` is attached by the detail GET route via
   * {@link projectCorrectionRequestsForViewer}; action-result projections
   * leave it absent.
   */
  correctionRequests: Array<
    ContributionDetail["correctionRequests"][number] & {
      viewerCanDecide?: boolean;
    }
  >;
  /**
   * Attached by the detail GET route when a correction replaces the receipt
   * (sent, pending or failed); `null`/absent otherwise.
   */
  receiptDelivery?: ContributionReceiptDeliveryView | null;
  receiptFileVisible?: boolean;
  correctedReceiptPending?: boolean;
  legacyReceipt?: {
    adjustmentId: string;
    snapshotId: string | null;
    emailAllowed: boolean;
    hasCurrentDelivery?: boolean;
    canPreparePdf: boolean;
  } | null;
  receiptAttempt?: { id: string; status: string } | null;
};

export interface ContributionViewerProjectionOptions {
  /**
   * Tenant correction approval policy. When omitted, the same conservative
   * default as the executor and the CRM inline builder applies
   * (`resolveCorrectionApprovalPolicy(null)`).
   */
  approvalPolicy?: CorrectionApprovalPolicy | null;
  providerDashboardMode?: ProviderDashboardMode | null;
}

export type ProjectContributionDetailOptions =
  ContributionViewerProjectionOptions;

const REDACTED_HISTORICAL_CRM_ERROR =
  "Historical CRM posting failed. Provider details are available to authorized operators.";

/**
 * Pure viewer projection of the tenant receipt delivery policy + donor
 * context, evaluated against the viewer's capabilities (#263).
 */
export function buildContributionReceiptDeliveryView(input: {
  policy: TenantReceiptDeliveryPolicy;
  donor: ReceiptDeliveryDonorContext;
  viewerCapabilities: string[];
  receiptStatus?: string | null;
  approvalPolicy?: CorrectionApprovalPolicy | null;
}): ContributionReceiptDeliveryView {
  const notGone = firstReceiptNotGone(input.receiptStatus);
  const evaluated = evaluateReceiptDeliveryOptions({
    policy: input.policy,
    donor: input.donor,
    actorCapabilities: input.viewerCapabilities,
    firstReceiptNotGone: notGone,
  });

  return {
    options: evaluated.options,
    defaultChoice: evaluated.defaultChoice,
    deferReasonRequired: input.policy.deferReasonRequired,
    requireDeliveryAction: input.policy.requireDeliveryAction || notGone,
    donor: input.donor,
    approverChoosesFor: evaluated.options.some((option) => option.available)
      ? []
      : buildCorrectionRequestAvailability(
          input.approvalPolicy ?? resolveCorrectionApprovalPolicy(null),
        ).map((entry) => entry.actionType),
  };
}

/**
 * Pure per-request decision projection (#263). Mirrors the decision
 * endpoint's server-side enforcement so the UI never shows approve/reject
 * affordances the server would refuse.
 */
export function projectCorrectionRequestsForViewer(
  requests: ContributionDetail["correctionRequests"],
  viewer: {
    policy: CorrectionApprovalPolicy;
    viewerProfileId: string | null;
    viewerCapabilities: string[];
  },
): ViewerProjectedCorrectionRequest[] {
  return requests.map((request) => ({
    ...request,
    viewerCanDecide: canDecideCorrectionRequest({
      policy: viewer.policy,
      request: { requestedByProfileId: request.requestedByProfileId },
      deciderProfileId: viewer.viewerProfileId,
      deciderCapabilities: viewer.viewerCapabilities,
    }),
  }));
}

/**
 * Viewer-scoped operation entries appended to the detail contract (#270).
 *
 * Correction requests and provider replay reuse the exact derivation
 * `buildInlineContributionActions` uses, so a CRM inline affordance always
 * finds a matching detail availability entry with identical semantics.
 * Every entry — including the base workflow entries (approve/retry/
 * resend/refund) — passes the same viewer-capability gate the inline
 * builder applies, so entries the viewer cannot act on stay hidden
 * (ADR-CD-018 mixed visibility: irrelevant or unauthorized → hidden).
 */
function viewerScopedActionAvailability(input: {
  detail: ContributionDetail;
  approvalPolicy: CorrectionApprovalPolicy;
  viewerCapabilities: string[];
}): ContributionActionAvailability[] {
  const { detail, approvalPolicy, viewerCapabilities } = input;
  const baseEntries = detail.actionAvailability.filter(
    (entry) =>
      entry.actionType !== "stripe_replay" &&
      !isCorrectionRequestActionType(entry.actionType) &&
      isContributionOperationActionType(entry.actionType) &&
      viewerCanUseContributionOperation({
        actionType: entry.actionType,
        approvalPolicy,
        viewerCapabilities,
      }),
  );

  const correctionEntries = buildCorrectionActionAvailability({
    isLineBasedGift: detail.isLineBasedGift,
    isPostedLineBasedGift: detail.isPostedLineBasedGift,
  }).filter((entry) =>
    viewerCanUseContributionOperation({
      actionType: entry.actionType,
      approvalPolicy,
      viewerCapabilities,
    }),
  );

  const canUseReplay = viewerCanUseContributionOperation({
    actionType: "stripe_replay",
    approvalPolicy,
    viewerCapabilities,
  });
  const replayEntries = canUseReplay ? [stripeReplayAvailability()] : [];

  return [...baseEntries, ...correctionEntries, ...replayEntries];
}

export function projectContributionDetailForViewer(
  detail: ContributionDetail,
  viewerCapabilities: string[],
  options: ContributionViewerProjectionOptions = {},
): ViewerProjectedContributionDetail {
  const approvalPolicy =
    options.approvalPolicy ?? resolveCorrectionApprovalPolicy(null);
  const hasProviderAccess = viewerCapabilities.includes(
    "contributions.use_provider_actions",
  );
  const actionAvailability = viewerScopedActionAvailability({
    detail,
    approvalPolicy,
    viewerCapabilities,
  });

  if (!hasProviderAccess) {
    return {
      ...detail,
      payment: {
        ...detail.payment,
        stripe: {
          paymentIntentId: null,
          chargeId: null,
          refundIds: [],
          replayContext: null,
        },
      },
      recurring: {
        ...detail.recurring,
        agreement: detail.recurring.agreement
          ? { ...detail.recurring.agreement, stripeSubscriptionId: null }
          : null,
      },
      stagedGift: detail.stagedGift
        ? { ...detail.stagedGift, twentyRecordId: null }
        : null,
      crm: {
        ...detail.crm,
        twentyRecordId: null,
        parent: {
          ...detail.crm.parent,
          twentyRecordId: null,
          lastError: detail.crm.parent.lastError
            ? REDACTED_HISTORICAL_CRM_ERROR
            : null,
        },
        designationRecords: detail.crm.designationRecords.map((record) => ({
          ...record,
          twentyRecordId: null,
          lastError: record.lastError ? REDACTED_HISTORICAL_CRM_ERROR : null,
        })),
      },
      // Hide provider/admin actions entirely for unauthorized viewers
      // (ADR-CD-018 mixed visibility: irrelevant or unauthorized → hidden).
      actionAvailability,
      providerProof: null,
    };
  }

  const { paymentIntentId, chargeId } = detail.payment.stripe;

  return {
    ...detail,
    actionAvailability,
    providerProof: {
      paymentIntentId,
      chargeId,
      refundIds: detail.payment.stripe.refundIds,
      replayContext: detail.payment.stripe.replayContext,
      dashboardUrls: stripeDashboardUrls({
        paymentIntentId,
        chargeId,
        mode: providerDashboardModeOfGift(
          detail.payment.stripe.livemode,
          options.providerDashboardMode,
        ),
      }),
    },
  };
}

/**
 * Strip raw provider identifiers from a provider outcome for viewers lacking
 * contributions.use_provider_actions. `referenceId` (e.g. a Stripe `re_`/`pi_`
 * id), `raw` (the provider payload), and `errorMessage` (which can embed ids)
 * are removed; the non-sensitive provider/status/errorCode workflow fields are
 * kept so the UI can still show what happened.
 */
function redactProviderOutcomeForViewer(
  outcome: ContributionProviderOutcome | null | undefined,
): ContributionProviderOutcome | null | undefined {
  if (!outcome) {
    return outcome;
  }

  return {
    provider: outcome.provider,
    status: outcome.status,
    errorCode: outcome.errorCode ?? null,
    referenceId: null,
  };
}

/**
 * Apply the same viewer projection the GET detail endpoint uses to an action
 * result before returning it (ADR-CD-014). Without this, a viewer lacking
 * contributions.use_provider_actions would receive raw Stripe identifiers on
 * result.canonicalContribution and result.providerOutcome.
 */
export function projectContributionActionResultForViewer<
  TResult extends ContributionActionResult,
>(
  result: TResult,
  viewerCapabilities: string[],
  options: ContributionViewerProjectionOptions = {},
): TResult {
  const hasProviderAccess = viewerCapabilities.includes(
    "contributions.use_provider_actions",
  );

  const canonical = result.canonicalContribution;
  const projected: TResult =
    canonical && typeof canonical === "object"
      ? {
          ...result,
          canonicalContribution: projectContributionDetailForViewer(
            canonical as ContributionDetail,
            viewerCapabilities,
            options,
          ),
        }
      : result;

  if (hasProviderAccess || result.providerOutcome == null) {
    return projected;
  }

  return {
    ...projected,
    providerOutcome: redactProviderOutcomeForViewer(result.providerOutcome),
  };
}
