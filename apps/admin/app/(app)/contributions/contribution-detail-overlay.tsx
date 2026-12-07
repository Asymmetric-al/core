"use client";

import {
  contributionActionAnswerSchema,
  contributionOperatorRefusalSchema,
} from "@asym/api/admin/contribution-operations/answers";
import {
  isStaleContributionErrorMessage,
  OPERATION_DEFINITIONS,
} from "@asym/api/admin/contribution-operations/catalog";
import { ownApiFetch } from "@asym/database/own-api";
import { useOwnApiDownload } from "@asym/ui/hooks";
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
import {
  ContributionDetailSheet,
  type ContributionDetailPendingAction,
} from "./contribution-detail-sheet";
import { ContributionOperationShell } from "./operation-shell";
import { receiptSnapshotPdfUrl } from "./receipt-delivery-model";
import { unknownOutcomeTitle } from "./unknown-outcome-title";

import type { Contribution } from "./types";
import type {
  ContributionDetail,
  ContributionSourceSurface,
  CrmPostFailedScope,
} from "@asym/api/admin/contribution-operations";

import {
  isUnknownOutcome,
  writeRouteWithRefusal,
} from "@/features/mission-control/route-answer";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";

type OverlayActionType =
  "approve_staged_gift" | "retry_staged_gift" | "resend_receipt";

async function postContributionOperation(input: {
  actionType: OverlayActionType;
  contributionId: string;
  stagedGiftId: string;
  sourceSurface: ContributionSourceSurface;
  payload?: Record<string, unknown>;
  /**
   * Revision of the detail the staffer is acting on (ADR-CD-022). The server
   * rejects the action with a 409 when the gift changed since this load, so
   * direct Send receipt / Approve / Retry never execute against unreviewed
   * data.
   */
  expectedRevision?: string | null;
  expectedStagedGiftUpdatedAt?: string | null;
}) {
  return writeRouteWithRefusal(
    () =>
      ownApiFetch("/api/admin/contribution-operations/actions", {
        body: JSON.stringify({
          actionType: input.actionType,
          contributionId: input.contributionId,
          expectedRevision: input.expectedRevision ?? null,
          expectedStagedGiftUpdatedAt:
            input.expectedStagedGiftUpdatedAt ?? null,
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

/**
 * Scoped CRM retry payload (ADR-CD-012). A designation scope targets one
 * failed line; a parent scope (or no scope, for the legacy retry button)
 * retries the parent gift record.
 */
function crmRetryPayloadFromScope(
  scope: CrmPostFailedScope | undefined,
): Record<string, unknown> {
  if (!scope) {
    return {};
  }
  if (scope.scope === "designation" && scope.allocationId) {
    return { scope: "designation", allocationId: scope.allocationId };
  }
  return { scope: "parent" };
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
  if (method.includes("card")) return "Credit Card";
  if (method.includes("bank") || method.includes("ach")) {
    return "Bank Transfer";
  }
  if (method.includes("check")) return "Check";
  if (method.includes("cash")) return "Cash";
  if (method.includes("paypal")) return "PayPal";
  return "Other";
}

function sourceFromDetail(detail: ContributionDetail): Contribution["source"] {
  switch (detail.gift.source) {
    case "mobile":
    case "Mobile":
      return "Mobile";
    case "in_person":
    case "in-person":
    case "In-person":
      return "In-person";
    case "mail":
    case "Mail":
      return "Mail";
    case "phone":
    case "Phone":
      return "Phone";
    case "import":
    case "Import":
      return "Import";
    default:
      return "Online";
  }
}

function contributionFromDetail(detail: ContributionDetail): Contribution {
  const shared = detail.shared;
  const stagedGift = detail.stagedGift;
  const crmPostStatus = shared.crmPostStatus;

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
    amountGross: shared.amountCents,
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
    receiptStatus: shared.receiptStatus,
    receiptSent: shared.receiptStatus === "sent",
    receiptSentAt: null,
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
    reconciliationStatus:
      crmPostStatus === "posted"
        ? "reconciled"
        : crmPostStatus === "failed" || crmPostStatus === "blocked"
          ? "review"
          : "unreconciled",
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
    isAnonymous: shared.donorId == null,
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

  /**
   * Stale-save recovery (ADR-CD-022): when the server rejects a save
   * because the gift changed, refetch the latest detail so the staff member
   * can review and retry from current truth.
   */
  const recoverFromStaleSave = (error: unknown) => {
    if (
      error instanceof Error &&
      isStaleContributionErrorMessage(error.message) &&
      donationId
    ) {
      void queryClient.invalidateQueries({
        queryKey: contributionDetailQueryKey(donationId),
      });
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
      void invalidateContributionOperationQueries(queryClient);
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
  });
  const retryMutation = useMutation({
    mutationFn: (input: {
      contributionId: string;
      stagedGiftId: string;
      scope?: CrmPostFailedScope;
    }) =>
      postContributionOperation({
        actionType: "retry_staged_gift",
        contributionId: input.contributionId,
        stagedGiftId: input.stagedGiftId,
        expectedRevision: detailRevision ?? null,
        payload: crmRetryPayloadFromScope(input.scope),
        sourceSurface,
      }),
    onError(error, sent) {
      reportWriteError(error, sent, "retry_staged_gift", "Could not retry.");
    },
    async onSuccess() {
      toast.success("Gift retry queued.");
      await invalidateContributionOperationQueries(queryClient);
      onActionSuccess?.();
    },
  });
  const { download } = useOwnApiDownload();
  const receiptMutation = useMutation({
    mutationFn: (input: {
      contributionId: string;
      stagedGiftId: string;
      resendOf?: string;
      currentReceipt?: { adjustmentId: string; choice: "email" | "pdf" };
    }) =>
      postContributionOperation({
        ...input,
        payload: {
          resendOf: input.resendOf,
          currentReceipt: input.currentReceipt,
        },
        actionType: "resend_receipt",
        expectedRevision: detailRevision ?? null,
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
    async onSuccess(answer) {
      const result = answer.result.receiptOutcome;
      if (result?.status === "pdf_generated" && result.snapshotId) {
        await download(receiptSnapshotPdfUrl(result.snapshotId));
      } else if (result?.reason) toast.info(result.reason);
      else toast.success("Receipt send recorded.");
      await invalidateContributionOperationQueries(queryClient);
      onActionSuccess?.();
    },
  });

  return { approveMutation, receiptMutation, retryMutation };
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
  const { approveMutation, receiptMutation, retryMutation } =
    useContributionDetailOverlayActions({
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

  const contribution = detailQuery.data
    ? contributionFromDetail(detailQuery.data)
    : null;
  const pendingAction = resolveOverlayPendingAction({
    approveMutation,
    retryMutation,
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
        crmPostState={detailQuery.data?.crm ?? null}
        recurring={detailQuery.data?.recurring}
        postedChangeIntakeId={
          detailQuery.data?.canReviewPostedChanges ? validDonationId : null
        }
        correctionRequests={detailQuery.data?.correctionRequests}
        detailRevision={detailQuery.data?.revision ?? null}
        stagedGiftUpdatedAt={detailQuery.data?.stagedGift?.updatedAt ?? null}
        receiptDelivery={detailQuery.data?.receiptDelivery ?? null}
        legacyReceipt={detailQuery.data?.legacyReceipt}
        receiptAttempt={detailQuery.data?.receiptAttempt ?? null}
        receiptFileVisible={detailQuery.data?.receiptFileVisible === true}
        correctedReceiptPending={
          detailQuery.data?.correctedReceiptPending === true
        }
        writeHold={detailReread}
        onDecided={onActionSuccess}
        isLoading={Boolean(validDonationId && detailQuery.isPending)}
        isOpen={Boolean(donationId)}
        onClose={onClose}
        onRetry={validDonationId ? detailReread.readAgain : undefined}
        onApproveStagedGift={(stagedGiftId, contributionId) =>
          approveMutation.mutate({ contributionId, stagedGiftId })
        }
        onRetryStagedGift={(stagedGiftId, contributionId) =>
          retryMutation.mutate({ contributionId, stagedGiftId })
        }
        onRetryCrmPost={(scope, stagedGiftId, contributionId) =>
          retryMutation.mutate({ contributionId, stagedGiftId, scope })
        }
        onPrepareLegacyPdf={(stagedGiftId, contributionId, adjustmentId) =>
          receiptMutation.mutate({
            stagedGiftId,
            contributionId,
            currentReceipt: { adjustmentId, choice: "pdf" },
          })
        }
        onSendReceipt={(stagedGiftId, contributionId, resendOf, adjustmentId) =>
          receiptMutation.mutate({
            contributionId,
            stagedGiftId,
            resendOf,
            currentReceipt: adjustmentId
              ? { adjustmentId, choice: "email" }
              : undefined,
          })
        }
        onRefund={(contributionId) => setRefundDonationId(contributionId)}
        isActionPending={
          approveMutation.isPending ||
          retryMutation.isPending ||
          receiptMutation.isPending
        }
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
    </>
  );
}

function resolveOverlayPendingAction({
  approveMutation,
  retryMutation,
  receiptMutation,
}: ReturnType<
  typeof useContributionDetailOverlayActions
>): ContributionDetailPendingAction | null {
  return approveMutation.isPending && approveMutation.variables
    ? {
        actionType: "approve_staged_gift",
        ...approveMutation.variables,
      }
    : retryMutation.isPending && retryMutation.variables
      ? {
          actionType: "retry_staged_gift",
          ...retryMutation.variables,
        }
      : receiptMutation.isPending && receiptMutation.variables
        ? {
            actionType: "resend_receipt",
            ...receiptMutation.variables,
          }
        : null;
}

function resolveOverlayDetailError(
  donationId: string | null,
  validDonationId: string | null,
  isError: boolean,
  error: unknown,
): string | null {
  return donationId && !validDonationId
    ? INVALID_CONTRIBUTION_LINK_MESSAGE
    : isError
      ? error instanceof Error
        ? error.message
        : "Could not load contribution detail."
      : null;
}
