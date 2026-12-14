import { createHash } from "node:crypto";

import { requestScopeOf } from "@asym/auth/context";
import { toJsonObject } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { getBulkContributionActionPolicy } from "./action-catalog";
import {
  contributionBatchIdFromToken,
  executePostedBatchItem,
  isUniqueViolation,
  isPostedBatchAction,
  replayContributionBatch,
} from "./batch-identity";
import { chooseContributionBatchExecutionMode } from "./preview";
import {
  markContributionBatchFailed,
  processContributionBatch,
  processPersistedContributionBatch,
} from "./process-batch";
import { assertSelectionInTenant } from "./selection";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";
import { withPlatformOperation } from "../../shared/with-operation";
import type { OperationRouteContext } from "../../shared/with-operation";
import { executeContributionAction } from "../contribution-operations/actions";
import { parseContributionCommand } from "../contribution-operations/command";
import { createContributionActionDependencies } from "../contribution-operations/dependencies";
import { findPostedGiftId } from "../contribution-operations/operations";
import {
  assertContributionActionPermission,
  hasContributionPermission,
  resolveContributionCapabilities,
} from "../contribution-operations/permissions";
import { requireRefundProof } from "../contribution-operations/refund-proof";
import { createMissionControlTaskInSupabase } from "../mission-control-tasks/store";

// GUIDs, like the single-action endpoint: seeded ids such as
// 80000000-0000-0000-0000-000000000001 carry no RFC 4122 version.
const lowerCaseGuid = z.guid().transform((id) => id.toLowerCase());

const batchRecordSchema = z.object({
  id: lowerCaseGuid,
  stagedGiftId: lowerCaseGuid.nullable().optional(),
  receiptStatus: z.string().nullable().optional(),
  payload: z.record(z.string(), z.unknown()).optional().default({}),
});

const previewSnapshotSchema = z
  .object({
    previewId: z.string().trim().min(1),
    totalCount: z.number().int().positive(),
    selectionHash: z.string().trim().min(1),
  })
  .passthrough();

export const batchRequestSchema = z
  .object({
    actionType: z.enum([
      "resend_receipt",
      "refund",
      "donor_relink",
      "amount_correction",
      "designation_correction",
      "fund_correction",
      "allocation_correction",
      "payment_state_correction",
    ]),
    confirmationToken: z.string().min(1),
    reason: z.string().trim().min(1).optional(),
    previewSnapshot: previewSnapshotSchema.optional(),
    records: z.array(batchRecordSchema).min(1).max(1000),
  })
  .superRefine((body, ctx) => {
    if (
      isPostedBatchAction(body.actionType) &&
      !contributionBatchIdFromToken(body.confirmationToken)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["confirmationToken"],
        message: "Start a new confirmation for this batch.",
      });
    }

    const seenRecordIds = new Set<string>();

    for (const [index, record] of body.records.entries()) {
      if (seenRecordIds.has(record.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["records", index, "id"],
          message: "Duplicate contribution id in batch request.",
        });
        continue;
      }

      seenRecordIds.add(record.id);
    }
  });

type BatchRequestBody = z.infer<typeof batchRequestSchema>;

function normalizeSelectionValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeSelectionValue(item));
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, normalizeSelectionValue(item)]),
    );
  }

  return value;
}

export function createContributionBatchSelectionHash(input: {
  actionType: BatchRequestBody["actionType"];
  records: BatchRequestBody["records"];
}) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        actionType: input.actionType,
        records: input.records.map((record) => ({
          id: record.id,
          stagedGiftId: record.stagedGiftId ?? null,
          payload: normalizeSelectionValue(record.payload ?? {}),
        })),
      }),
    )
    .digest("hex");
}

export function assertPreviewSnapshotMatchesBatchSelection(input: {
  actionType: BatchRequestBody["actionType"];
  previewSnapshot: BatchRequestBody["previewSnapshot"] | undefined;
  records: BatchRequestBody["records"];
}) {
  if (!input.previewSnapshot) {
    throw new ApiHttpError(
      400,
      "High-risk bulk contribution actions require a preview snapshot.",
    );
  }

  if (input.previewSnapshot.totalCount !== input.records.length) {
    throw new ApiHttpError(
      400,
      "Preview snapshot does not match the selected contribution count.",
    );
  }

  const expectedHash = createContributionBatchSelectionHash({
    actionType: input.actionType,
    records: input.records,
  });

  if (input.previewSnapshot.selectionHash !== expectedHash) {
    throw new ApiHttpError(
      400,
      "Preview snapshot does not match the selected contributions.",
    );
  }
}

async function getBatchIdFromRouteContext(
  routeContext: OperationRouteContext | undefined,
) {
  const params = await routeContext?.params;
  const batchId = params?.batchId;

  if (Array.isArray(batchId)) {
    return batchId[0] ?? null;
  }

  return typeof batchId === "string" && batchId.length > 0 ? batchId : null;
}

function callerSession(
  request: Request,
  auth: Parameters<typeof requestScopeOf>[0],
) {
  const scope = requestScopeOf(auth);

  if (!scope) {
    throw new ApiHttpError(403, "Select a staff assignment.");
  }

  if (!requestCarriesSupabaseSession(request)) {
    throw new ApiHttpError(401, "Sign in again.");
  }

  return createRequestSessionClient(request, scope);
}

export const POST = withPlatformOperation(
  async ({ auth, request, requestId, supabaseAdmin }) => {
    try {
      const body = batchRequestSchema.parse(await ensureJsonBody(request));
      const refusal = await requireRefundProof(body.actionType, request, auth);

      if (refusal) {
        return refusal;
      }

      const executionMode = chooseContributionBatchExecutionMode({
        actionType: body.actionType,
        selectedCount: body.records.length,
      });

      const bulkPolicy = getBulkContributionActionPolicy(body.actionType);
      assertContributionActionPermission(auth, body.actionType);

      const actorPermissions = hasContributionPermission(
        auth,
        "finance:manage_contributions",
      )
        ? (["finance:manage_contributions"] as const)
        : [];

      const actorCapabilities = resolveContributionCapabilities(auth);

      if (bulkPolicy.riskLevel === "high" && !body.reason) {
        throw new ApiHttpError(
          400,
          "High-risk bulk contribution actions require a reason.",
        );
      }

      if (bulkPolicy.riskLevel === "high") {
        assertPreviewSnapshotMatchesBatchSelection({
          actionType: body.actionType,
          previewSnapshot: body.previewSnapshot,
          records: body.records,
        });
      }

      // A retry of a request whose response was lost carries the same token,
      // so it gets the batch it already created instead of a second one.
      const tokenBatchId = contributionBatchIdFromToken(body.confirmationToken);

      const replayInput = tokenBatchId
        ? {
            supabaseAdmin,
            tenantId: auth.tenantId,
            batchId: tokenBatchId,
            actorProfileId: auth.profileId,
            actionType: body.actionType,
            recordIds: body.records.map((record) => record.id),
            records: body.records,
            reason: body.reason ?? null,
          }
        : null;

      const replayOrConflict = async () => {
        const replayed = replayInput
          ? await replayContributionBatch(replayInput)
          : null;

        if (!replayed) {
          throw new ApiHttpError(
            409,
            "This confirmation was already used. Close the dialog and start again.",
          );
        }

        return NextResponse.json({ ...replayed, requestId });
      };

      if (replayInput) {
        const replayed = await replayContributionBatch(replayInput);

        if (replayed) {
          return NextResponse.json({ ...replayed, requestId });
        }
      }

      await assertSelectionInTenant({
        supabaseAdmin,
        tenantId: auth.tenantId,
        records: body.records,
      });

      if (executionMode === "background") {
        const { data, error } = await supabaseAdmin
          .from("contribution_operation_batches")
          .insert({
            ...(tokenBatchId ? { id: tokenBatchId } : {}),
            tenant_id: auth.tenantId,
            operation: body.actionType,
            risk_level: bulkPolicy.riskLevel,
            source_surface: "bulk_action",
            status: "running",
            execution_mode: "background",
            total_count: body.records.length,
            reason: body.reason ?? null,
            selection_snapshot: toJsonObject({
              records: body.records,
            }),
            preview_snapshot: toJsonObject(body.previewSnapshot ?? {}),
            confirmation_snapshot: {
              confirmationToken: body.confirmationToken,
            },
            created_by_profile_id: auth.profileId,
            started_at: new Date().toISOString(),
          })
          .select("id")
          .single();

        // A concurrent duplicate of this request created the batch first.
        if (isUniqueViolation(error)) {
          return replayOrConflict();
        }

        if (error) {
          throw new Error(error.message);
        }

        const batchId = (data as { id?: string } | null)?.id ?? null;

        if (batchId) {
          const { error: itemError } = await supabaseAdmin
            .from("contribution_operation_batch_items")
            .insert(
              body.records.map((record, index) => ({
                batch_id: batchId,
                tenant_id: auth.tenantId,
                record_index: index,
                resource_type: "donation",
                resource_id: record.id,
                donation_id: record.id,
                staged_gift_id: record.stagedGiftId ?? null,
                payload: toJsonObject(record.payload ?? {}),
                status: "pending",
                result: {},
              })),
            );

          if (itemError) {
            // The batch row already exists as `running`; without this it
            // would be stranded there forever after the item insert failed.
            await markContributionBatchFailed({
              supabaseAdmin,
              tenantId: auth.tenantId,
              batchId,
            });
            throw new Error(itemError.message);
          }
        }

        return NextResponse.json({
          batch: {
            id: batchId,
            status: "running",
            executionMode,
            summary: {
              processed: 0,
              succeeded: 0,
              skipped: 0,
              failed: 0,
              followUpTasksCreated: 0,
            },
          },
          nextAction: batchId
            ? {
                method: "POST",
                href: `/api/admin/contribution-batches/${batchId}/process`,
              }
            : null,
          requestId,
        });
      }

      // Immediate batches keep a row too when the token names one, so a
      // retried request returns this outcome instead of sending again.
      if (tokenBatchId) {
        const { error } = await supabaseAdmin
          .from("contribution_operation_batches")
          .insert({
            id: tokenBatchId,
            tenant_id: auth.tenantId,
            operation: body.actionType,
            risk_level: bulkPolicy.riskLevel,
            source_surface: "bulk_action",
            status: "running",
            execution_mode: "immediate",
            total_count: body.records.length,
            reason: body.reason ?? null,
            selection_snapshot: toJsonObject({
              records: body.records,
            }),
            preview_snapshot: toJsonObject(body.previewSnapshot ?? {}),
            confirmation_snapshot: {
              confirmationToken: body.confirmationToken,
            },
            created_by_profile_id: auth.profileId,
            started_at: new Date().toISOString(),
          });

        if (isUniqueViolation(error)) {
          return replayOrConflict();
        }

        if (error) {
          throw new Error(error.message);
        }
      }

      const contributionActionDependencies =
        createContributionActionDependencies(supabaseAdmin);

      let batch: Awaited<ReturnType<typeof processContributionBatch>>;

      try {
        batch = await processContributionBatch({
          tenantId: auth.tenantId,
          actorProfileId: auth.profileId,
          actionType: body.actionType,
          sourceSurface: "bulk_action",
          reason: body.reason ?? null,
          confirmationToken: body.confirmationToken,
          actorPermissions: [...actorPermissions],
          actorCapabilities,
          records: body.records.map((record) => ({
            id: record.id,
            receiptStatus: record.receiptStatus,
            stagedGiftId: record.stagedGiftId ?? null,
            payload: record.payload ?? {},
          })),
          executeContributionAction: async (actionInput) => {
            const posted = await executePostedBatchItem(
              actionInput,
              tokenBatchId ??
                body.previewSnapshot?.previewId ??
                body.confirmationToken,
              (contributionId) =>
                findPostedGiftId({
                  supabaseAdmin,
                  tenantId: auth.tenantId,
                  contributionId,
                }),
              () => callerSession(request, auth),
            );

            if (posted) {
              return {};
            }

            const { actionType, payload, ...rest } = actionInput;

            return await executeContributionAction({
              ...rest,
              command: parseContributionCommand(actionType, payload),
              actorPermissions: actionInput.actorPermissions ?? [],
              actorCapabilities: actionInput.actorCapabilities,
              confirmationToken: body.confirmationToken,
              reason: body.reason ?? actionInput.reason,
              dependencies: contributionActionDependencies,
            });
          },
          createFollowUpTask: async ({ contributionId, reason }) => {
            const result = await createMissionControlTaskInSupabase({
              supabaseAdmin,
              tenantId: auth.tenantId,
              title: "Resolve bulk contribution action failure",
              description: reason,
              issueType:
                body.actionType === "resend_receipt"
                  ? "receipt_failed"
                  : "provider_failed",
              actorProfileId: auth.profileId,
              linkedRecords: [
                {
                  type: "contribution",
                  id: contributionId,
                },
              ],
            });

            return result.taskId;
          },
        });
      } catch (processError) {
        // Never leave the row running: a retry would wait on it forever.
        if (tokenBatchId) {
          await markContributionBatchFailed({
            supabaseAdmin,
            tenantId: auth.tenantId,
            batchId: tokenBatchId,
          });
        }

        throw processError;
      }

      if (tokenBatchId) {
        // The receipts are already sent: a failed record of the outcome is
        // logged, not returned as a failure the client would retry.
        const { error } = await supabaseAdmin
          .from("contribution_operation_batches")
          .update({
            status: batch.status,
            processed_count: batch.summary.processed,
            succeeded_count: batch.summary.succeeded,
            skipped_count: batch.summary.skipped,
            failed_count: batch.summary.failed,
            follow_up_task_count: batch.summary.followUpTasksCreated,
            finished_at: new Date().toISOString(),
          })
          .eq("tenant_id", auth.tenantId)
          .eq("id", tokenBatchId);

        if (error) {
          console.error(
            "[contribution-batches] Could not record immediate batch outcome",
            { batchId: tokenBatchId, error: error.message },
          );
        }
      }

      return NextResponse.json({ batch, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to process contribution batch.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);

class RefundBatchRefusal extends Error {
  constructor(readonly response: NextResponse) {
    super("Staff verification required.");
  }
}

export const POST_PROCESS_BATCH = withPlatformOperation(
  async ({ auth, request, requestId, routeContext, supabaseAdmin }) => {
    try {
      const batchId = await getBatchIdFromRouteContext(routeContext);

      if (!batchId) {
        throw new ApiHttpError(400, "Missing batch id.");
      }

      const contributionActionDependencies =
        createContributionActionDependencies(supabaseAdmin);

      const batch = await processPersistedContributionBatch({
        supabaseAdmin,
        tenantId: auth.tenantId,
        batchId,
        actorProfileId: auth.profileId,
        actorPermissions: hasContributionPermission(
          auth,
          "finance:manage_contributions",
        )
          ? ["finance:manage_contributions"]
          : [],
        actorCapabilities: resolveContributionCapabilities(auth),
        assertActionPermission: async (actionType) => {
          assertContributionActionPermission(auth, actionType);
          const refusal = await requireRefundProof(actionType, request, auth);

          if (refusal) {
            throw new RefundBatchRefusal(refusal);
          }
        },
        executeContributionAction: async (actionInput) => {
          const posted = await executePostedBatchItem(
            actionInput,
            batchId,
            (contributionId) =>
              findPostedGiftId({
                supabaseAdmin,
                tenantId: auth.tenantId,
                contributionId,
              }),
            () => callerSession(request, auth),
          );

          if (posted) {
            return {};
          }

          const { actionType, payload, ...rest } = actionInput;

          return await executeContributionAction({
            ...rest,
            command: parseContributionCommand(actionType, payload),
            actorPermissions: actionInput.actorPermissions ?? [],
            actorCapabilities: actionInput.actorCapabilities,
            confirmationToken: actionInput.confirmationToken,
            reason: actionInput.reason,
            dependencies: contributionActionDependencies,
          });
        },
        createFollowUpTask: async ({ contributionId, reason, actionType }) => {
          const result = await createMissionControlTaskInSupabase({
            supabaseAdmin,
            tenantId: auth.tenantId,
            title: "Resolve bulk contribution action failure",
            description: reason,
            issueType:
              actionType === "resend_receipt"
                ? "receipt_failed"
                : "provider_failed",
            actorProfileId: auth.profileId,
            linkedRecords: [
              {
                type: "contribution",
                id: contributionId,
              },
            ],
          });

          return result.taskId;
        },
      });

      return NextResponse.json({ batch, requestId });
    } catch (error) {
      if (error instanceof RefundBatchRefusal) {
        return error.response;
      }

      return toErrorResponse(
        error,
        "Failed to process contribution batch.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);
