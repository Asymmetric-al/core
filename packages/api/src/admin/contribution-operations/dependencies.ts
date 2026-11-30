import { ensureCorrectionApprovalWorkflow } from "./approval-notifications";
import { createContributionCorrectionRequestInSupabase } from "./correction-requests";
import { sendContributionCorrectionNotificationFromSupabase } from "./notifications/store";
import { applyContributionCorrection } from "./operations";
import { refundContributionThroughStripe } from "./refunds";
import {
  appendContributionOperationAuditEvent,
  createContributionCorrectionRecord,
  linkPendingContributionRefundAttemptToCorrection,
  loadContributionDetailFromSupabase,
} from "./store";
import { sendStagedGiftReceipt } from "../../giving/receipts";
import { reconcileStripeRefundByProviderId } from "../../stripe/refunds";

import type { ContributionActionDependencies } from "./types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export function createContributionActionDependencies(
  supabaseAdmin: AdminSupabaseClient,
): ContributionActionDependencies {
  return {
    sendReceipt: ({ stagedGiftId, tenantId }) =>
      sendStagedGiftReceipt({ supabaseAdmin, stagedGiftId, tenantId }),
    applyCorrection: (correctionInput) =>
      applyContributionCorrection({ supabaseAdmin, ...correctionInput }),
    refundContribution: (refundInput) =>
      refundContributionThroughStripe({ supabaseAdmin, ...refundInput }),
    linkAndReconcilePendingRefundAttempt: async (linkInput) => {
      await linkPendingContributionRefundAttemptToCorrection({
        supabaseAdmin,
        ...linkInput,
      });
      try {
        await reconcileStripeRefundByProviderId({
          supabaseAdmin,
          tenantId: linkInput.tenantId,
          providerRefundId: linkInput.providerReferenceId,
        });
      } catch {
        // The durable link is the recovery boundary: a failed read must not make a
        // retry create a second correction; the dispatch recovery scan's aged
        // pending refund sweep retries this same linked attempt each half hour.
      }
    },
    createCorrectionRequest: async (request) => {
      const requestId = await createContributionCorrectionRequestInSupabase({
        supabaseAdmin,
        request,
      });
      await ensureCorrectionApprovalWorkflow({
        supabaseAdmin,
        tenantId: request.tenantId,
        requestId,
      });
      return requestId;
    },
    appendAuditEvent: (event) =>
      appendContributionOperationAuditEvent({ supabaseAdmin, event }),
    createCorrectionRecord: (correction) =>
      createContributionCorrectionRecord({ supabaseAdmin, correction }),
    sendCorrectionNotification: async (notificationInput) => {
      const detail = await loadContributionDetailFromSupabase({
        supabaseAdmin,
        tenantId: notificationInput.tenantId,
        contributionId: notificationInput.contributionId,
      });

      return sendContributionCorrectionNotificationFromSupabase({
        supabaseAdmin,
        tenantId: notificationInput.tenantId,
        actionType: notificationInput.actionType,
        contributionId: notificationInput.contributionId,
        correctionId: notificationInput.correctionId,
        auditEventId: notificationInput.auditEventId,
        actorProfileId: notificationInput.actorProfileId,
        providerOutcome: notificationInput.providerOutcome,
        detail,
        beforeSummary: notificationInput.beforeSummary ?? null,
        afterSummary: notificationInput.afterSummary ?? null,
      });
    },
    loadContributionDetail: ({ contributionId, tenantId }) =>
      loadContributionDetailFromSupabase({
        supabaseAdmin,
        tenantId,
        contributionId,
      }),
  };
}
