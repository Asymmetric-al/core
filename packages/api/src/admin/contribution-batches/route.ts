import { requestScopeOf } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { after, NextResponse } from "next/server";
import { z } from "zod";

import { requestReceiptResendsArgs } from "./command-args";
import { batchPayloadSchema } from "./types";
import { staffRefusalError } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ApiResponseContractError,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import { isText } from "../../shared/json-coerce";
import { withOperation } from "../../shared/with-operation";
import { dispatchWorkflowEvents } from "../../workflows/dispatch";
import type { WorkflowDispatchInput } from "../../workflows/dispatch";
import { CONTRIBUTION_RECEIPT_RESEND_EVENT } from "../../workflows/events";
import { assertContributionActionPermission } from "../contribution-operations/permissions";

const BATCH_KEY_PATTERN = /^[A-Za-z0-9:_./-]{16,180}$/;

const CONFIRMATION_REUSED =
  "This confirmation was already used for a different batch. Close the dialog and start again.";

const NOT_QUEUED =
  "The receipts could not be queued. Send again to continue the same batch.";

const RETRYABLE_CODES = new Set(["55P03", "40P01", "57014"]);

const CONFIRMATION_REFUSALS = new Set([
  "contribution_batch_creator_required",
  "contribution_batch_key_reused",
]);

const lowerCaseGuid = z.guid().transform((id) => id.toLowerCase());

const batchRecordSchema = z.object({
  id: lowerCaseGuid,
  stagedGiftId: lowerCaseGuid,
  receiptStatus: z.string().nullable().optional(),
  expectedFactsVersion: z.number().int().positive().max(999_999_999).optional(),
  resendOf: lowerCaseGuid.optional(),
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
    confirmationToken: z.string().trim().regex(BATCH_KEY_PATTERN, {
      message:
        "The confirmation is not valid. Close the dialog and start again.",
    }),
    reason: z.string().trim().min(3).max(500),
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

const summarySchema = z.object({
  processed: z.number(),
  succeeded: z.number(),
  skipped: z.number(),
  failed: z.number(),
  followUpTasksCreated: z.number(),
});

const itemResultSchema = z.object({
  batchItemId: z.string(),
  contributionId: z.string().nullable(),
  stagedGiftId: z.string().nullable(),
  status: z.enum(["pending", "running", "succeeded", "skipped", "failed"]),
  skipReason: z.string().nullable(),
  errorCode: z.string().nullable(),
  dispatchRequestId: z.string().nullable(),
  taskId: z.string().nullable(),
  current: z
    .object({
      state: z.string().nullable(),
      facts_version: z.number().int().positive().nullable(),
    })
    .nullish(),
});

const commandAnswerSchema = z.object({
  outcome: z.enum(["completed", "replay", "running"]),
  batch: z.object({
    id: z.string(),
    status: z.enum([
      "running",
      "complete",
      "complete_with_issues",
      "failed",
      "cancelled",
    ]),
    executionMode: z.enum(["immediate", "background"]),
    summary: summarySchema,
    results: z.array(itemResultSchema),
  }),
});

type QueuedBatch = z.infer<typeof commandAnswerSchema>["batch"];

function commandRefusal(error: {
  code?: string;
  message?: string;
  hint?: unknown;
}): ApiHttpError {
  const staff = staffRefusalError({
    code: error.code,
    hint: isText(error.hint) ? error.hint : undefined,
  });

  if (staff) {
    return staff;
  }

  if (CONFIRMATION_REFUSALS.has(error.message ?? "")) {
    return new ApiHttpError(409, CONFIRMATION_REUSED);
  }

  if (error.code === "42501") {
    return new ApiHttpError(
      403,
      "Forbidden: requires contributions.manage_receipts",
    );
  }

  if (error.code === "22023") {
    return new ApiHttpError(
      400,
      `The receipt batch was refused (${error.message ?? "invalid request"}).`,
    );
  }

  if (RETRYABLE_CODES.has(error.code ?? "")) {
    return new ApiResponseContractError(503, NOT_QUEUED);
  }

  return new ApiHttpError(500, "The receipt batch could not be queued.");
}

function queuedResendEvents(
  auth: AuthenticatedContext,
  batch: QueuedBatch,
): WorkflowDispatchInput[] {
  const requestedBy = requestScopeOf(auth)?.assignmentId ?? null;

  return batch.results.flatMap((item) => {
    if (
      item.status !== "succeeded" ||
      !item.dispatchRequestId ||
      !item.stagedGiftId ||
      !item.contributionId
    ) {
      return [];
    }

    return [
      {
        name: CONTRIBUTION_RECEIPT_RESEND_EVENT,
        envelope: {
          tenantId: auth.tenantId,
          workflowName: CONTRIBUTION_RECEIPT_RESEND_EVENT,
          schemaVersion: 1,
          subject: { type: "staged_gift", id: item.stagedGiftId },
          dispatchRequestId: item.dispatchRequestId,
          context: {
            donationId: item.contributionId,
            resendOf: null,
            requestedBy,
          },
        },
        dedupeId: `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${item.dispatchRequestId}`,
      },
    ];
  });
}

async function handOffQueuedResends(events: WorkflowDispatchInput[]) {
  try {
    const handoff = await dispatchWorkflowEvents(events);

    if (handoff.failed > 0) {
      console.error("[contribution-batches] receipt_resend_handoff_failed", {
        count: handoff.failed,
      });
    }
  } catch {
    console.error("[contribution-batches] receipt_resend_handoff_failed", {
      count: events.length,
    });
  }
}

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      const body = batchRequestSchema.parse(await ensureJsonBody(request));
      assertContributionActionPermission(auth, body.actionType);

      const { data, error } = await sessionClient.rpc(
        "request_receipt_resends",
        requestReceiptResendsArgs({
          tenantId: auth.tenantId,
          confirmationToken: body.confirmationToken,
          reason: body.reason,
          records: body.records,
          previewSnapshot: body.previewSnapshot ?? null,
        }),
      );

      if (error) {
        throw commandRefusal(error);
      }

      const answer = commandAnswerSchema.safeParse(data);

      if (!answer.success) {
        throw new ApiResponseContractError(503, NOT_QUEUED);
      }

      const replayed = answer.data.outcome === "replay";

      const events =
        replayed && answer.data.batch.results.some((item) => item.current)
          ? []
          : queuedResendEvents(auth, answer.data.batch);

      if (events.length > 0) {
        after(() => handOffQueuedResends(events));
      }

      return NextResponse.json({
        batch: replayed
          ? { ...answer.data.batch, replayed }
          : answer.data.batch,
        requestId,
      });
    } catch (error) {
      return toErrorResponse(
        error,
        "The receipt batch could not be queued.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);
