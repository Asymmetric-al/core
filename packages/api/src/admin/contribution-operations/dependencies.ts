import { createHash, randomUUID } from "node:crypto";

import { ensureCorrectionApprovalWorkflow } from "./approval-notifications";
import { describePostingCommandRefusal } from "./catalog";
import { createContributionCorrectionRequestInSupabase } from "./correction-requests";
import { sendContributionCorrectionNotificationFromSupabase } from "./notifications/store";
import {
  applyContributionCorrection,
  deliverCurrentLegacyReceipt,
  assertNotPostedLineBasedGift,
  isActionBlockedOnPostedLineBasedGift,
} from "./operations";
import { refundContributionThroughStripe } from "./refunds";
import {
  appendContributionOperationAuditEvent,
  createContributionCorrectionRecord,
  linkPendingContributionRefundAttemptToCorrection,
  loadContributionDetailFromSupabase,
} from "./store";
import { sendStagedGiftReceipt } from "../../giving/receipts";
import { ApiHttpError } from "../../shared/http-errors";
import { asString, isRecord } from "../../shared/json-coerce";
import { reconcileStripeRefundByProviderId } from "../../stripe/refunds";

import type { ContributionActionDependencies } from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_APPROVAL_REASON = "Approved and posted from Mission Control";

type RpcQueryError = { code?: string; message: string } | null;

interface PostingSessionRpcClient {
  rpc(
    fn: "approve_and_post_staged_gift" | "relink_staged_gift_donor",
    args: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown> | null; error: RpcQueryError }>;
}

function throwPostingRpcError(
  error: { code?: string; message: string },
  fallback: string,
): never {
  const described = describePostingCommandRefusal(error, fallback);
  throw new ApiHttpError(described.status, described.message);
}

function normalizeApproveIdempotencyKey(
  rawKey: string | null | undefined,
  tenantId: string,
  stagedGiftId: string,
): string {
  const trimmed = rawKey?.trim() ?? "";
  if (!trimmed) {
    return randomUUID();
  }
  if (UUID_PATTERN.test(trimmed)) {
    return trimmed;
  }
  const hex = createHash("sha256")
    .update(`approve_staged_gift:${tenantId}:${stagedGiftId}:${trimmed}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function loadStagedGiftIdentityForRelink(input: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
  contributionId: string;
  stagedGiftId?: string | null;
}): Promise<{ id: string; donorId: string | null }> {
  let query = input.supabaseAdmin
    .from("staged_gifts")
    .select("id, donor_id")
    .eq("tenant_id", input.tenantId)
    .eq("donation_id", input.contributionId);
  if (input.stagedGiftId) {
    query = query.eq("id", input.stagedGiftId);
  }
  const { data, error } = await query.maybeSingle();
  if (error) {
    throw new ApiHttpError(500, "Failed to load staged gift.");
  }
  const row = isRecord(data) ? data : null;
  const id = asString(row?.id);
  if (!id) {
    throw new ApiHttpError(
      404,
      "This staged gift could not be found in your organization. Reload the list and try again.",
    );
  }
  return {
    id,
    donorId: asString(row?.donor_id),
  };
}

export interface CreateContributionActionDependenciesOptions {
  sessionClient?: RequestSessionClient;
}

export function createContributionActionDependencies(
  supabaseAdmin: AdminSupabaseClient,
  options: CreateContributionActionDependenciesOptions = {},
): ContributionActionDependencies {
  const sessionRpc = options.sessionClient
    ? (options.sessionClient as unknown as PostingSessionRpcClient)
    : null;

  return {
    deliverCurrentReceipt: (input) =>
      deliverCurrentLegacyReceipt({ ...input, supabaseAdmin }),
    sendReceipt: ({ stagedGiftId, tenantId, resendOf }) =>
      sendStagedGiftReceipt({
        supabaseAdmin,
        stagedGiftId,
        tenantId,
        resendOf,
      }),
    ...(sessionRpc
      ? {
          approveStagedGift: async ({
            tenantId,
            stagedGiftId,
            note,
            expectedStagedGiftUpdatedAt,
            idempotencyKey,
          }) => {
            const expectedUpdatedAt = expectedStagedGiftUpdatedAt?.trim() ?? "";
            if (!expectedUpdatedAt) {
              throw new ApiHttpError(
                400,
                "Required approval details are missing. Reload the gift detail and try again.",
              );
            }
            const trimmedNote = note?.trim() ?? "";
            const reason =
              trimmedNote.length > 0 ? trimmedNote : DEFAULT_APPROVAL_REASON;
            const { data, error } = await sessionRpc.rpc(
              "approve_and_post_staged_gift",
              {
                p_tenant_id: tenantId,
                p_staged_gift_id: stagedGiftId,
                p_expected_updated_at: expectedUpdatedAt,
                p_idempotency_key: normalizeApproveIdempotencyKey(
                  idempotencyKey,
                  tenantId,
                  stagedGiftId,
                ),
                p_reason: reason,
              },
            );
            if (error) {
              throwPostingRpcError(
                error,
                "Failed to approve and post staged gift.",
              );
            }
            return data;
          },
          relinkDonor: async ({
            tenantId,
            contributionId,
            donorId,
            reason,
            stagedGiftId,
            expectedStagedGiftUpdatedAt,
          }) => {
            const expectedUpdatedAt = expectedStagedGiftUpdatedAt?.trim() ?? "";
            if (!expectedUpdatedAt) {
              throw new ApiHttpError(
                400,
                "Required donor relink details are missing. Reload the gift detail and try again.",
              );
            }
            const staged = await loadStagedGiftIdentityForRelink({
              supabaseAdmin,
              tenantId,
              contributionId,
              stagedGiftId,
            });
            const trimmedReason = reason?.trim() ?? "";
            if (trimmedReason.length < 3 || trimmedReason.length > 500) {
              throw new ApiHttpError(
                400,
                "Enter a relink reason between 3 and 500 characters before saving.",
              );
            }
            const { error } = await sessionRpc.rpc("relink_staged_gift_donor", {
              p_tenant_id: tenantId,
              p_staged_gift_id: staged.id,
              p_donor_id: donorId,
              p_expected_updated_at: expectedUpdatedAt,
              p_reason: trimmedReason,
            });
            if (error) {
              throwPostingRpcError(
                error,
                "Failed to relink staged gift donor.",
              );
            }
            return {
              before: { donorId: staged.donorId },
              after: { donorId },
            };
          },
        }
      : {}),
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
      if (isActionBlockedOnPostedLineBasedGift(request.actionType)) {
        await assertNotPostedLineBasedGift({
          supabaseAdmin,
          tenantId: request.tenantId,
          contributionId: request.contributionId,
          actionType: request.actionType,
        });
      }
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
