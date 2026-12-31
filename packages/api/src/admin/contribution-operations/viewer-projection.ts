import { directContributionCapabilityForAction } from "./action-capabilities";
import { resolveCorrectionApprovalPolicy } from "./approval-policy";
import { stripeDashboardUrls } from "./provider-dashboard";
import { openReviewReason } from "../contribution-shared/gift-state";
import { isObjectValue } from "../../shared/json-coerce";
import {
  buildCorrectionActionAvailability,
  isContributionOperationActionType,
  isCorrectionRequestActionType,
  viewerCanUseContributionOperation,
} from "./viewer-action-availability";

import type { ContributionActionAvailability } from "./action-availability";
import type { CorrectionApprovalPolicy } from "./approval-policy";
import type { ContributionDetail } from "./detail-read-model";
import type {
  ReceiptDeliveryChoice,
  ReceiptDeliveryDonorContext,
  ReceiptDeliveryOption,
} from "./receipt-delivery";
import type {
  ContributionActionResult,
  ContributionActionType,
  ContributionProviderOutcome,
} from "./types";
import type { ReceiptDeliveryState } from "../contribution-shared/receipt-delivery-state";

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
  replayContext: ContributionDetail["payment"]["stripe"]["replayContext"];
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

export type ViewerProjectedContributionDetail = ContributionDetail & {
  canReviewPostedChanges?: boolean;
  canResolveHolds?: boolean;
  canSetDeductibility?: boolean;
  /** Present only for viewers with contributions.use_provider_actions. */
  providerProof: ContributionProviderProof | null;
  /**
   * Attached by the detail GET route when a correction replaces the receipt
   * (sent, pending or failed); `null`/absent otherwise.
   */
  receiptDelivery?: ContributionReceiptDeliveryView | null;
  receiptFileVisible?: boolean;
  correctedReceiptPending?: boolean;
  receiptAttempt?: { id: string; status: string } | null;
  receiptState?: ReceiptDeliveryState | null;
};

export interface ContributionViewerProjectionOptions {
  approvalPolicy?: CorrectionApprovalPolicy | null;
}

/**
 * Viewer-scoped operation entries appended to the detail contract (#270).
 *
 * Correction requests reuse the exact derivation
 * `buildInlineContributionActions` uses, so a CRM inline affordance always
 * finds a matching detail availability entry with identical semantics.
 * Every entry — including the base workflow entries (approve/resend/
 * refund) — passes the same viewer-capability gate the inline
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

  const relinkEntries = viewerCapabilities.includes(
    directContributionCapabilityForAction("donor_relink"),
  )
    ? detail.actionAvailability.filter(
        (entry) => entry.actionType === "donor_relink",
      )
    : [];

  return [...baseEntries, ...relinkEntries, ...correctionEntries];
}

function withoutUnreadableDisputes(
  detail: ContributionDetail,
  viewerCapabilities: string[],
): ContributionDetail {
  const { stagedGift } = detail;

  if (
    !stagedGift?.holds ||
    viewerCapabilities.includes("contributions.apply_corrections")
  ) {
    return detail;
  }

  return {
    ...detail,
    stagedGift: {
      ...stagedGift,
      holds: stagedGift.holds.filter(
        ({ reason }) => reason !== "dispute_review",
      ),
    },
  };
}

export function projectContributionDetailForViewer(
  source: ContributionDetail,
  viewerCapabilities: string[],
  options: ContributionViewerProjectionOptions = {},
): ViewerProjectedContributionDetail {
  const detail = withoutUnreadableDisputes(source, viewerCapabilities);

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
        account: detail.payment.stripe.providerAccountRef,
        livemode: detail.payment.stripe.livemode,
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

function withoutReceiptState({
  receipt: _receipt,
  shared: {
    receiptStatus: _status,
    receiptSuppressed: _suppressed,
    receiptDue: _due,
    ...shared
  },
  stagedGift,
  ...detail
}: ViewerProjectedContributionDetail) {
  return {
    ...detail,
    shared,
    stagedGift: stagedGift && {
      ...stagedGift,
      receiptStatus: undefined,
      reviewReason: openReviewReason(shared, stagedGift.reviewReason),
    },
    actionAvailability: detail.actionAvailability.filter(
      ({ actionType }) => actionType !== "resend_receipt",
    ),
  };
}

/**
 * Apply the same viewer projection the GET detail endpoint uses to an action
 * result before returning it (ADR-CD-014). Without this, a viewer lacking
 * contributions.use_provider_actions would receive raw Stripe identifiers on
 * result.canonicalContribution and result.providerOutcome.
 */
export function projectContributionActionResultForViewer(
  result: ContributionActionResult<ContributionDetail | null | undefined>,
  viewerCapabilities: string[],
  options: ContributionViewerProjectionOptions = {},
) {
  const hasProviderAccess = viewerCapabilities.includes(
    "contributions.use_provider_actions",
  );

  const canonical = result.canonicalContribution;

  const projected = isObjectValue(canonical)
    ? {
        ...result,
        canonicalContribution: withoutReceiptState(
          projectContributionDetailForViewer(
            canonical,
            viewerCapabilities,
            options,
          ),
        ),
      }
    : result;

  if (
    hasProviderAccess ||
    result.providerOutcome === null ||
    result.providerOutcome === undefined
  ) {
    return projected;
  }

  return {
    ...projected,
    providerOutcome: redactProviderOutcomeForViewer(result.providerOutcome),
  };
}
