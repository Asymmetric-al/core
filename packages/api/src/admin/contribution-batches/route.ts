import { toJsonObject } from "@asym/database/types";
import type { TablesInsert } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { getBulkContributionActionPolicy } from "./action-catalog";
import {
  contributionBatchIdFromToken,
  isUniqueViolation,
  replayContributionBatch,
} from "./batch-identity";
import { chooseContributionBatchExecutionMode } from "./preview";
import {
  markContributionBatchFailed,
  processContributionBatch,
  processPersistedContributionBatch,
} from "./process-batch";
import { assertSelectionInTenant } from "./selection";
import { batchPayloadSchema } from "./types";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import { withPlatformOperation } from "../../shared/with-operation";
import type { ContributionDetail } from "../contribution-operations/detail-read-model";
import type { ContributionActionResult } from "../contribution-operations/types";
import type {
  OperationRouteContext,
  PlatformOperationContext,
} from "../../shared/with-operation";
import { executeContributionAction } from "../contribution-operations/actions";
import { parseContributionCommand } from "../contribution-operations/command";
import { createContributionActionDependencies } from "../contribution-operations/dependencies";
import {
  assertContributionActionPermission,
  hasContributionPermission,
  resolveContributionCapabilities,
} from "../contribution-operations/permissions";
import { createMissionControlTaskInSupabase } from "../mission-control-tasks/store";

// GUIDs, like the single-action endpoint: seeded ids such as
// 80000000-0000-0000-0000-000000000001 carry no RFC 4122 version.
const lowerCaseGuid = z.guid().transform((id) => id.toLowerCase());

const batchRecordSchema = z.object({
  id: lowerCaseGuid,
  stagedGiftId: lowerCaseGuid.nullable().optional(),
  receiptStatus: z.string().nullable().optional(),
  payload: batchPayloadSchema.optional().default({}),
});

const previewSnapshotSchema = z.looseObject({
  previewId: z.string().trim().min(1),
  totalCount: z.number().int().positive(),
  selectionHash: z.string().trim().min(1),
});

export const batchRequestSchema = z
  .object({
    actionType: z.enum(["resend_receipt"]),
    confirmationToken: z.string().min(1),
    reason: z.string().trim().min(1).optional(),
    previewSnapshot: previewSnapshotSchema.optional(),
    records: z.array(batchRecordSchema).min(1).max(1000),
  })
  .superRefine((body, ctx) => {
    const seenRecordIds = new Set<string>();

    for (const [index, record] of body.records.entries()) {
      if (seenRecordIds.has(record.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["records", index, "id"],
          message: "Duplicate contribution id in batch request.",
        });
        continue;
      }

      seenRecordIds.add(record.id);
    }
  });

const routeBatchId = z.string().min(1);

async function getBatchIdFromRouteContext(
  routeContext: OperationRouteContext | undefined,
) {
  const params = await routeContext?.params;
  const batchId = params?.batchId;

  if (Array.isArray(batchId)) {
    return batchId[0] ?? null;
  }

  const parsed = routeBatchId.safeParse(batchId);

  return parsed.success ? parsed.data : null;
}

type BatchEffects = {
  executeAction: (
    input: Parameters<typeof executeContributionAction<ContributionDetail>>[0],
  ) => Promise<Pick<ContributionActionResult, "auditEventId" | "taskIds">>;
  createTask: typeof createMissionControlTaskInSupabase;
};

type BatchContext = Pick<
  PlatformOperationContext,
  "auth" | "request" | "requestId" | "supabaseAdmin" | "routeContext"
>;

export function createBatchHandler(effects: BatchEffects) {
  return async ({ auth, request, requestId, supabaseAdmin }: BatchContext) => {
    let replayingDuplicate = false;

    try {
      const body = batchRequestSchema.parse(await ensureJsonBody(request));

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
        replayingDuplicate = true;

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
        const batchRow: TablesInsert<"contribution_operation_batches"> = {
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
        };

        const { data, error } = await supabaseAdmin
          .from("contribution_operation_batches")
          .insert(tokenBatchId ? { id: tokenBatchId, ...batchRow } : batchRow)
          .select("id")
          .single();

        // A concurrent duplicate of this request created the batch first.
        if (isUniqueViolation(error)) {
          return await replayOrConflict();
        }

        if (error) {
          throw new Error(error.message);
        }

        const batchId = data?.id ?? null;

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
          return await replayOrConflict();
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
            const { actionType, payload, ...rest } = actionInput;

            return await effects.executeAction({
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
            const result = await effects.createTask({
              supabaseAdmin,
              tenantId: auth.tenantId,
              title: "Resolve bulk contribution action failure",
              description: reason,
              issueType: "receipt_failed",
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
      if (replayingDuplicate) {
        throw error;
      }

      return toErrorResponse(
        error,
        "Failed to process contribution batch.",
        requestId,
      );
    }
  };
}

export function createProcessBatchHandler(effects: BatchEffects) {
  return async ({
    auth,
    requestId,
    routeContext,
    supabaseAdmin,
  }: BatchContext) => {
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
        assertActionPermission: (actionType) => {
          assertContributionActionPermission(auth, actionType);
        },
        executeContributionAction: async (actionInput) => {
          const { actionType, payload, ...rest } = actionInput;

          return await effects.executeAction({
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
          const result = await effects.createTask({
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
      return toErrorResponse(
        error,
        "Failed to process contribution batch.",
        requestId,
      );
    }
  };
}

const batchEffects = {
  executeAction: executeContributionAction,
  createTask: createMissionControlTaskInSupabase,
};

export const POST = withPlatformOperation(createBatchHandler(batchEffects), {
  capability: "admin.gifts.manage",
});

export const POST_PROCESS_BATCH = withPlatformOperation(
  createProcessBatchHandler(batchEffects),
  { capability: "admin.gifts.manage" },
);
