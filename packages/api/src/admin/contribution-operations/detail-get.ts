import { NextResponse } from "next/server";

import { receiptAvailability } from "./action-availability";
import type { ContributionDetailAnswer } from "./answers";
import { receiptStatusForAction } from "./catalog";
import {
  currentLegacyReceiptEligible,
  loadCorrectionApprovalPolicy,
  loadReceiptDeliveryContext,
} from "./operations";
import { resolveContributionCapabilities } from "./permissions";
import { holdsReceiptSnapshotPdfCapability } from "./receipt-delivery";
import { loadContributionDetailFromSupabase } from "./store";
import { projectContributionDetailForViewer } from "./viewer-projection";
import { loadSharedGiftDisputes } from "../contribution-shared/gift-disputes";
import { openReviewReason } from "../contribution-shared/gift-state";
import {
  loadStaffReceiptDeliveryStates,
  receiptDeliveryStateForViewer,
} from "../contribution-shared/receipt-delivery-state";
import { projectCurrentReceiptFields } from "../contribution-shared/row-contract";
import { readStaffGiftReceiptAttempt } from "../../giving/receipt-attempt";
import { receiptWithheld } from "../../giving/receipt-withheld";
import { needsCorrectedReceiptFile } from "../../receipt-files/mail-attachment";
import { ApiHttpError, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import type { OperationRouteContext } from "../../shared/with-operation";

const CLOSED_STAGED_GIFT_STATUSES = new Set(["refunded", "voided", "failed"]);

const RECEIPT_REFUSALS = [
  "corrected_receipt_file_unavailable",
  "receipt_delivery_requires_review",
] as const;

async function contributionIdOf(
  routeContext: OperationRouteContext | undefined,
): Promise<string> {
  const params = await routeContext?.params;
  const value = params?.contributionId;
  const resolved = Array.isArray(value) ? value[0] : value;

  if (!resolved) {
    throw new ApiHttpError(400, "Missing contribution id.");
  }

  return resolved;
}

export const GET = withOperation(
  async ({ sessionClient, auth, requestId, routeContext }) => {
    try {
      const contributionId = await contributionIdOf(routeContext);

      const [detail, approvalPolicy] = await Promise.all([
        loadContributionDetailFromSupabase({
          sessionClient,
          tenantId: auth.tenantId,
          contributionId,
        }),
        loadCorrectionApprovalPolicy(sessionClient, auth.tenantId, "crm"),
      ]);

      const viewerCapabilities = resolveContributionCapabilities(auth);

      const projected = projectContributionDetailForViewer(
        detail,
        viewerCapabilities,
        { approvalPolicy },
      );

      const receiptContext = await loadReceiptDeliveryContext({
        sessionClient,
        tenantId: auth.tenantId,
        donorId: null,
      });

      const [receiptStates, disputes] = await Promise.all([
        loadStaffReceiptDeliveryStates(sessionClient, [detail.id]),
        loadSharedGiftDisputes(
          sessionClient,
          auth.tenantId,
          detail.isLineBasedGift ? [detail.id] : [],
        ),
      ]);

      const dispute = disputes.get(detail.id);

      const pdfVisible =
        !detail.giver.withheld &&
        holdsReceiptSnapshotPdfCapability({
          policy: receiptContext.policy,
          viewerCapabilities,
        });

      const manages = viewerCapabilities.includes(
        "contributions.manage_receipts",
      );

      const current = receiptStates.get(detail.id);

      const delivery = receiptDeliveryStateForViewer(
        current?.delivery ?? null,
        pdfVisible,
      );

      const withoutDelivery = !delivery || delivery.state === "unavailable";

      const attempt =
        detail.stagedGift && (withoutDelivery || delivery.attemptId) && manages
          ? await readStaffGiftReceiptAttempt(
              sessionClient,
              detail.stagedGift.id,
              delivery?.attemptId,
            )
          : null;

      const refusal =
        attempt?.status === "not_sent" &&
        attempt.recipient_id === detail.donor?.id
          ? RECEIPT_REFUSALS.find((code) => code === attempt.error_code)
          : undefined;

      const matchesSuppression =
        attempt?.status === "suppressed" &&
        attempt.purpose === "receipt" &&
        attempt.id === delivery?.attemptId &&
        attempt.recipient_id === detail.donor?.id;

      const receiptState =
        delivery?.canRetrySuppressed && !matchesSuppression
          ? { ...delivery, canRetrySuppressed: undefined }
          : delivery;

      const shared = current
        ? projectCurrentReceiptFields(
            projected.shared,
            current.receiptStatus,
            receiptState,
          )
        : projected.shared;

      const receiptStatus = receiptState
        ? receiptStatusForAction(shared, receiptState)
        : null;

      const actionAvailability = projected.actionAvailability.map((entry) => {
        if (
          entry.actionType !== "resend_receipt" ||
          !detail.stagedGift ||
          receiptStatus === null
        ) {
          return entry;
        }

        return receiptAvailability(
          { ...detail.stagedGift, receiptStatus },
          detail.effective.paymentStatus,
          detail.isLineBasedGift,
        );
      });

      const eligible = withoutDelivery
        ? currentLegacyReceiptEligible(detail)
        : delivery.state === "unknown";

      const mayReview =
        attempt?.status === "unknown" &&
        !!detail.donor &&
        attempt.recipient_id === detail.donor.id &&
        manages &&
        eligible;

      const needsCorrectedFile =
        (delivery?.factsVersion ?? 0) === 0 &&
        needsCorrectedReceiptFile(detail.adjustments);

      const postedFileUnlinked =
        mayReview &&
        detail.isLineBasedGift &&
        (attempt.purpose === "updated_receipt" || needsCorrectedFile);

      const reconciliation =
        mayReview &&
        !postedFileUnlinked &&
        attempt.purpose === "receipt" &&
        !needsCorrectedFile &&
        detail.stagedGift &&
        ((delivery?.factsVersion ?? 0) > 0 ||
          receiptWithheld({
            intakeFormat: detail.isLineBasedGift ? "line_based" : null,
            status: detail.stagedGift.status ?? "received",
            correctedPaymentStatus: detail.effective.paymentStatus,
          }) === null)
          ? { kind: "ordinary" as const }
          : undefined;

      const contribution = {
        ...projected,
        shared: dispute ? { ...shared, dispute } : shared,
        stagedGift: projected.stagedGift && {
          ...projected.stagedGift,
          receiptStatus: shared.receiptStatus,
          reviewReason: openReviewReason(
            shared,
            projected.stagedGift.reviewReason,
          ),
        },
        receipt: receiptStatus
          ? { ...projected.receipt, status: receiptStatus }
          : projected.receipt,
        actionAvailability,
        canReviewPostedChanges:
          detail.isPostedLineBasedGift &&
          viewerCapabilities.some(
            (cap) =>
              cap === "contributions.request_corrections" ||
              cap === "contributions.approve_corrections",
          ),
        canResolveHolds:
          Boolean(detail.stagedGift) &&
          !CLOSED_STAGED_GIFT_STATUSES.has(detail.stagedGift?.status ?? "") &&
          viewerCapabilities.includes("contributions.apply_corrections"),
        canSetDeductibility:
          !detail.postedOnly &&
          viewerCapabilities.includes("contributions.apply_corrections"),
        receiptDelivery: null,
        correctedReceiptPending: detail.isLineBasedGift && needsCorrectedFile,
        receiptAttempt: attempt
          ? {
              id: attempt.id,
              status: attempt.status,
              refusal,
              reconciliation,
              ...(postedFileUnlinked && { postedFileUnlinked: true }),
            }
          : null,
        receiptFileVisible: pdfVisible && !detail.postedOnly,
        receiptState,
      };

      return NextResponse.json({
        contribution,
        requestId,
      } satisfies ContributionDetailAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load contribution operation detail.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);
