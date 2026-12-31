"use client";

import {
  contributionActionAnswerSchema,
  contributionOperatorRefusalSchema,
} from "@asym/api/admin/contribution-operations/answers";
import {
  isStaleContributionErrorMessage,
  OPERATION_DEFINITIONS,
} from "@asym/api/admin/contribution-operations/catalog";
import {
  receiptDeliveryAction,
  receiptDeliveryCoarseStatus,
} from "@asym/api/admin/contribution-shared";
import { ownApiFetch } from "@asym/database/own-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import {
  canonicalGiftId,
  contributionDetailQueryKey,
  INVALID_CONTRIBUTION_LINK_MESSAGE,
  invalidateContributionOperationQueries,
  isContributionGiftParam,
  useContributionDetail,
} from "./contribution-detail-query";
import { ContributionDetailSheet } from "./contribution-detail-sheet";
import type { ContributionDetailPendingAction } from "./contribution-detail-sheet";
import { ContributionOperationShell } from "./operation-shell";
import {
  RECEIPT_QUEUED_MESSAGE,
  receiptReplayMessage,
  useQueuedReceiptRefetch,
} from "./queued-receipt";
import { useSingleFlight } from "./single-flight";
import { unknownOutcomeTitle } from "./unknown-outcome-title";

import type { Contribution } from "./types";
import type {
  ContributionDetail,
  ContributionSourceSurface,
  ViewerProjectedContributionDetail,
} from "@asym/api/admin/contribution-operations";

import {
  isUnknownOutcome,
  writeRouteWithRefusal,
} from "@/features/mission-control/route-answer";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";
import { runDetached } from "@/lib/detached";

type OverlayActionType = "approve_staged_gift" | "resend_receipt";

interface OverlayActionPayload {
  resendOf?: string;
  expectedFactsVersion?: number;
  copy?: boolean;
}

async function postContributionOperation(input: {
  actionType: OverlayActionType;
  contributionId: string;
  stagedGiftId: string;
  sourceSurface: ContributionSourceSurface;
  payload?: OverlayActionPayload;
  /**
   * Revision of the detail the staffer is acting on (ADR-CD-022). The server
   * rejects the action with a 409 when the gift changed since this load, so
   * direct Send receipt / Approve / Retry never execute against unreviewed
   * data.
   */
  expectedRevision?: string | null;
  expectedStagedGiftUpdatedAt?: string | null;
  idempotencyKey?: string;
}) {
  return await writeRouteWithRefusal(
    () =>
      ownApiFetch("/api/admin/contribution-operations/actions", {
        body: JSON.stringify({
          actionType: input.actionType,
          contributionId: input.contributionId,
          expectedRevision: input.expectedRevision ?? null,
          expectedStagedGiftUpdatedAt:
            input.expectedStagedGiftUpdatedAt ?? null,
          idempotencyKey: input.idempotencyKey || undefined,
          payload: input.payload ?? {},
          sourceSurface: input.sourceSurface,
          stagedGiftId: input.stagedGiftId,
        }),
        headers: {
          "content-type": "application/json",
        },
        method: "POST",
      }),
    contributionActionAnswerSchema,
    contributionOperatorRefusalSchema,
    { refused: "Staged gift action failed." },
  );
}

function contributionTypeFromDetail(
  detail: ContributionDetail,
): Contribution["type"] {
  return detail.recurring.isRecurring ? "Recurring" : "One-time";
}

function paymentMethodFromDetail(
  detail: ContributionDetail,
): Contribution["paymentMethod"] {
  const method = detail.payment.method.toLowerCase();

  if (method.includes("card")) {
    return "Credit Card";
  }

  if (method.includes("bank") || method.includes("ach")) {
    return "Bank Transfer";
  }

  if (method.includes("check")) {
    return "Check";
  }

  if (method.includes("cash")) {
    return "Cash";
  }

  if (method.includes("paypal")) {
    return "PayPal";
  }

  return "Other";
}

function sourceFromDetail(detail: ContributionDetail): Contribution["source"] {
  switch (detail.gift.source) {
    case "mobile":
    case "Mobile": {
      return "Mobile";
    }

    case "in_person":
    case "in-person":
    case "In-person": {
      return "In-person";
    }

    case "mail":
    case "Mail": {
      return "Mail";
    }

    case "phone":
    case "Phone": {
      return "Phone";
    }

    case "import":
    case "Import": {
      return "Import";
    }

    default: {
      return "Online";
    }
  }
}

function reconciliationStatusFromCrmPostStatus(
  crmPostStatus: ContributionDetail["shared"]["crmPostStatus"],
): Contribution["reconciliationStatus"] {
  if (crmPostStatus === "posted") {
    return "reconciled";
  }

  if (crmPostStatus === "failed" || crmPostStatus === "blocked") {
    return "review";
  }

  return "unreconciled";
}

function contributionFromDetail(
  detail: ViewerProjectedContributionDetail,
): Contribution {
  const shared = detail.shared;
  const stagedGift = detail.stagedGift;
  const crmPostStatus = shared.crmPostStatus;
  const receiptState = detail.receiptState ?? null;

  const receiptStatus = receiptState
    ? receiptDeliveryCoarseStatus(receiptState.state)
    : shared.receiptStatus;

  return {
    shared,
    id: shared.donationId,
    donorId: shared.donorId,
    donorName: shared.donorName,
    donorEmail: detail.donor?.email ?? "",
    donorAvatar: null,
    donorType: null,
    donorPhone: detail.donor?.phoneNumbers[0] ?? null,
    donorLocation: detail.donor?.location ?? null,
    organizationName: detail.donor?.organization ?? null,
    amount: shared.amountCents,
    amountGross: shared.amountNetOfRefunds
      ? detail.original.amountCents
      : shared.amountCents,
    amountNet: detail.amount.net,
    amountFee: detail.amount.fee,
    amountTaxDeductible: detail.amount.taxDeductible,
    currency: detail.amount.currency,
    date: shared.giftDate,
    contributionDate: shared.giftDate,
    createdAt: detail.gift.createdAt,
    updatedAt: detail.gift.updatedAt,
    settlementDate: null,
    depositDate: null,
    status: shared.paymentStatus,
    subStatus: null,
    type: contributionTypeFromDetail(detail),
    paymentMethod: paymentMethodFromDetail(detail),
    source: sourceFromDetail(detail),
    fundId: shared.designationSummary.fundId,
    fundCode: shared.designationSummary.fundId,
    fundName: shared.designationSummary.fundName,
    missionaryId: shared.designationSummary.missionaryId,
    missionaryName: shared.designationSummary.missionaryName,
    campaignId: detail.gift.campaignId,
    receiptStatus,
    receiptSent: receiptStatus === "sent",
    receiptSentAt: null,
    receiptState,
    stagedGiftId: stagedGift?.id ?? null,
    stagedGiftStatus:
      stagedGift?.status === "received" ||
      stagedGift?.status === "needs_review" ||
      stagedGift?.status === "ready_to_post" ||
      stagedGift?.status === "posted" ||
      stagedGift?.status === "failed" ||
      stagedGift?.status === "refunded" ||
      stagedGift?.status === "voided"
        ? stagedGift.status
        : null,
    stagedGiftReviewReason: stagedGift?.reviewReason ?? null,
    crmPostStatus,
    annualStatementEligible: true,
    entryMethod: "api",
    reconciliationStatus: reconciliationStatusFromCrmPostStatus(crmPostStatus),
    // Only a processor reference counts as a transaction ID (matches the
    // list row projection).
    transactionId:
      detail.payment.stripe.paymentIntentId ??
      detail.payment.stripe.chargeId ??
      null,
    externalTransactionId: detail.payment.stripe.chargeId,
    processorTransactionId: detail.payment.stripe.paymentIntentId,
    notes: null,
    notesPreview: null,
    isAnonymous: detail.giver.isAnonymous,
    giverWithheld: detail.giver.withheld,
  };
}

function useContributionDetailOverlayActions({
  sourceSurface,
  detailRevision,
  detailStagedGiftUpdatedAt,
  donationId,
  onActionSuccess,
  afterWriteError,
}: {
  sourceSurface: ContributionSourceSurface;
  detailRevision: string | null | undefined;
  detailStagedGiftUpdatedAt: string | null | undefined;
  donationId: string | null;
  onActionSuccess?: () => void;
  afterWriteError: (error: Error, thing: string, giftId: string) => void;
}) {
  const queryClient = useQueryClient();
  const watchQueuedReceipt = useQueuedReceiptRefetch();
  const approval = useSingleFlight();
  const receiptSend = useSingleFlight();

  /**
   * Stale-save recovery (ADR-CD-022): when the server rejects a save
   * because the gift changed, refetch the latest detail so the staff member
   * can review and retry from current truth.
   */
  const recoverFromStaleSave = (error: Error | null) => {
    if (
      error instanceof Error &&
      isStaleContributionErrorMessage(error.message) &&
      donationId
    ) {
      runDetached(invalidateContributionOperationQueries(queryClient));
    }
  };

  const reportWriteError = (
    error: Error,
    sent: { contributionId: string },
    actionType: OverlayActionType,
    fallback: string,
  ) => {
    if (isUnknownOutcome(error)) {
      toast.error(unknownOutcomeTitle(actionType), {
        description: error.message,
      });
      afterWriteError(error, actionType, sent.contributionId);
      runDetached(invalidateContributionOperationQueries(queryClient));

      return;
    }

    toast.error(error.message || fallback);
    recoverFromStaleSave(error);
  };

  // Successful actions keep the sheet open: the shared invalidation refreshes
  // the gift in place, so the staffer sees the result beside the toast.
  const approveMutation = useMutation({
    mutationFn: (input: { contributionId: string; stagedGiftId: string }) =>
      postContributionOperation({
        ...input,
        actionType: "approve_staged_gift",
        expectedRevision: detailRevision ?? null,
        expectedStagedGiftUpdatedAt: detailStagedGiftUpdatedAt ?? null,
        sourceSurface,
      }),
    onError(error, sent) {
      reportWriteError(
        error,
        sent,
        "approve_staged_gift",
        "Could not approve gift.",
      );
    },
    async onSuccess() {
      toast.success("Gift approved and posted.");
      await invalidateContributionOperationQueries(queryClient);
      onActionSuccess?.();
    },
    onSettled() {
      approval.settle();
    },
  });

  const approveStagedGift = (stagedGiftId: string, contributionId: string) => {
    approval.start(() =>
      approveMutation.mutate({ contributionId, stagedGiftId }),
    );
  };

  const receiptMutation = useMutation({
    mutationFn: (input: {
      contributionId: string;
      stagedGiftId: string;
      resendOf?: string;
      expectedFactsVersion?: number;
      copy?: boolean;
      requestKey: string;
    }) =>
      postContributionOperation({
        contributionId: input.contributionId,
        stagedGiftId: input.stagedGiftId,
        payload: {
          resendOf: input.resendOf,
          expectedFactsVersion: input.expectedFactsVersion,
          copy: input.copy,
        },
        actionType: "resend_receipt",
        expectedRevision: detailRevision ?? null,
        idempotencyKey: input.requestKey,
        sourceSurface,
      }),
    onError(error, sent) {
      reportWriteError(
        error,
        sent,
        "resend_receipt",
        "Could not send receipt.",
      );
    },
    async onSuccess(answer, sent) {
      const result = answer.result.receiptOutcome;

      if (answer.result.idempotentReplay) {
        toast.info(receiptReplayMessage(answer.result.receiptRequest));
      } else if (result?.reason) {
        toast.info(result.reason);
      } else {
        toast.success(RECEIPT_QUEUED_MESSAGE);
      }

      await invalidateContributionOperationQueries(queryClient);

      if (!answer.result.idempotentReplay) {
        watchQueuedReceipt(sent.contributionId, sent.resendOf ?? null);
      }

      onActionSuccess?.();
    },
    onSettled() {
      receiptSend.settle();
    },
  });

  const sendReceipt = (
    request: Parameters<typeof receiptMutation.mutate>[0],
  ) => {
    receiptSend.start(() => receiptMutation.mutate(request));
  };

  return {
    approveMutation,
    approveStagedGift,
    receiptMutation,
    sendReceipt,
    watchQueuedReceipt,
  };
}

function resolveOverlayPendingAction({
  approveMutation,
  receiptMutation,
}: Pick<
  ReturnType<typeof useContributionDetailOverlayActions>,
  "approveMutation" | "receiptMutation"
>): ContributionDetailPendingAction | null {
  if (approveMutation.isPending) {
    return {
      actionType: "approve_staged_gift",
      ...approveMutation.variables,
    };
  }

  if (receiptMutation.isPending) {
    return {
      actionType: "resend_receipt",
      ...receiptMutation.variables,
    };
  }

  return null;
}

function resolveOverlayDetailError(
  donationId: string | null,
  validDonationId: string | null,
  isError: boolean,
  error: Error | null,
): string | null {
  if (donationId && !validDonationId) {
    return INVALID_CONTRIBUTION_LINK_MESSAGE;
  }

  if (!isError) {
    return null;
  }

  return error instanceof Error
    ? error.message
    : "Could not load contribution detail.";
}

/**
 * Shared contribution detail overlay keyed by the canonical `donation.id`.
 *
 * Both the Contributions Hub and CRM donor gift history render this overlay
 * so the same gift opens the same detail experience from every entry surface.
 * The overlay loads canonical detail itself; the host surface only supplies
 * the `donation.id` and removes it from its route state on close.
 */
export function ContributionDetailOverlay({
  donationId,
  sourceSurface,
  onClose,
  onActionSuccess,
}: {
  donationId: string | null;
  sourceSurface: ContributionSourceSurface;
  onClose: () => void;
  /** Lets the host surface show a quiet freshness indicator (ADR-CD-022). */
  onActionSuccess?: () => void;
}) {
  const validDonationId = isContributionGiftParam(donationId)
    ? donationId
    : null;

  const detailQuery = useContributionDetail(validDonationId);

  const detailReread = useRereadAfterUnknown(
    contributionDetailQueryKey(validDonationId ?? "none"),
    detailQuery,
  );

  const {
    approveMutation,
    approveStagedGift,
    receiptMutation,
    sendReceipt,
    watchQueuedReceipt,
  } = useContributionDetailOverlayActions({
    sourceSurface,
    detailRevision: detailQuery.data?.revision,
    detailStagedGiftUpdatedAt: detailQuery.data?.stagedGift?.updatedAt,
    donationId,
    onActionSuccess,
    afterWriteError: (error, thing, giftId) =>
      detailReread.afterWriteErrorOn(
        contributionDetailQueryKey(giftId),
        error,
        thing,
        (read) =>
          read !== undefined &&
          canonicalGiftId(read.id) === canonicalGiftId(giftId),
      ),
  });

  // Refund entry point (issue #265): the sheet's "Refund gift" action opens
  // the shared operation shell for the gift it was requested for. Keying the
  // open state by donation id means switching or closing the gift can never
  // leave a stale refund dialog pointed at another contribution.
  const [refundDonationId, setRefundDonationId] = useState<string | null>(null);

  const refundShellOpen =
    refundDonationId !== null && refundDonationId === validDonationId;

  const [linkDonorDonationId, setLinkDonorDonationId] = useState<string | null>(
    null,
  );

  const linkDonorShellOpen =
    linkDonorDonationId !== null && linkDonorDonationId === validDonationId;

  const contribution = detailQuery.data
    ? contributionFromDetail(detailQuery.data)
    : null;

  const hasLegacyCorrectionReceipt = Boolean(
    detailQuery.data &&
    !detailQuery.data.isLineBasedGift &&
    detailQuery.data.adjustments.some(
      (row) =>
        row.status === "applied" &&
        (row.effectiveValues.amountCents !== undefined ||
          row.effectiveValues.fundId !== undefined ||
          row.effectiveValues.missionaryId !== undefined ||
          row.effectiveValues.designationLines !== undefined),
    ),
  );

  const pendingAction = resolveOverlayPendingAction({
    approveMutation,
    receiptMutation,
  });

  const detailErrorMessage = resolveOverlayDetailError(
    donationId,
    validDonationId,
    detailQuery.isError,
    detailQuery.error,
  );

  return (
    <>
      <ContributionDetailSheet
        contribution={contribution}
        actionAvailability={detailQuery.data?.actionAvailability}
        designations={detailQuery.data?.designations}
        errorMessage={detailErrorMessage}
        providerProof={detailQuery.data?.providerProof ?? null}
        recurring={detailQuery.data?.recurring}
        postedChangeIntakeId={
          detailQuery.data?.canReviewPostedChanges ? validDonationId : null
        }
        postedOnly={detailQuery.data?.postedOnly}
        deductibilityIntakeId={
          detailQuery.data?.canSetDeductibility ? validDonationId : null
        }
        detailRevision={detailQuery.data?.revision ?? null}
        hasLegacyCorrectionReceipt={hasLegacyCorrectionReceipt}
        receiptAttempt={detailQuery.data?.receiptAttempt ?? null}
        receiptFileVisible={detailQuery.data?.receiptFileVisible === true}
        correctedReceiptPending={
          detailQuery.data?.correctedReceiptPending === true
        }
        writeHold={detailReread}
        giftHolds={detailQuery.data?.stagedGift?.holds}
        canResolveGiftHolds={detailQuery.data?.canResolveHolds === true}
        isLoading={Boolean(validDonationId && detailQuery.isPending)}
        isOpen={Boolean(donationId)}
        onClose={onClose}
        onRetry={validDonationId ? detailReread.readAgain : undefined}
        onApproveStagedGift={approveStagedGift}
        onSendReceipt={(stagedGiftId, contributionId, resendOf, requestKey) =>
          sendReceipt({
            contributionId,
            stagedGiftId,
            resendOf,
            expectedFactsVersion:
              detailQuery.data?.receiptState?.factsVersion ?? undefined,
            copy:
              resendOf &&
              detailQuery.data?.receiptState &&
              Boolean(detailQuery.data.receiptState.factsVersion)
                ? receiptDeliveryAction(detailQuery.data.receiptState)
                    .sendsCopy === true
                : undefined,
            requestKey,
          })
        }
        linkedResend={{ sourceSurface, onQueued: watchQueuedReceipt }}
        sourceSurface={sourceSurface}
        onRefund={(contributionId) => setRefundDonationId(contributionId)}
        onLinkDonor={(contributionId) => setLinkDonorDonationId(contributionId)}
        isActionPending={approveMutation.isPending || receiptMutation.isPending}
        pendingAction={pendingAction}
      />

      <ContributionOperationShell
        open={refundShellOpen}
        onClose={() => setRefundDonationId(null)}
        operation={OPERATION_DEFINITIONS.refund}
        donationId={refundDonationId}
        sourceSurface={sourceSurface}
        onRowRefresh={onActionSuccess}
      />

      <ContributionOperationShell
        open={linkDonorShellOpen}
        onClose={() => setLinkDonorDonationId(null)}
        operation={OPERATION_DEFINITIONS.donor_relink}
        donationId={linkDonorDonationId}
        sourceSurface={sourceSurface}
        onRowRefresh={onActionSuccess}
      />
    </>
  );
}
