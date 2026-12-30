import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const moveFailureCodeSchema = z.enum([
  "reason_invalid",
  "conversation_not_found",
  "destination_not_found",
  "same_inbox",
  "resolved_confirmation_required",
  "move_failed",
]);

const moveRefusalStatuses = new Map([
  ["conversation_not_found", 404],
  ["source_inbox_changed", 409],
  ["resolved_confirmation_required", 409],
]);

const moveConversationResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("moved"),
    conversationId: z.string(),
    sourceInboxId: z.string(),
    destinationInboxId: z.string(),
    assigneeCleared: z.boolean(),
  }),
  z.object({
    status: z.literal("failed"),
    conversationId: z.string(),
    code: moveFailureCodeSchema.or(z.literal("source_inbox_changed")),
    message: z.string(),
  }),
]);

const retryFailedBulkMoveResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("active_retry_in_progress") }),
  z.object({ status: z.literal("nothing_to_retry") }),
  z.object({
    status: z.literal("retried"),
    batchOperationId: z.string(),
    moved: z.number(),
    failed: z.number(),
    items: z.array(
      z.object({
        conversationId: z.string(),
        status: z.enum(["moved", "failed", "skipped_claimed"]),
        code: moveFailureCodeSchema.optional(),
        message: z.string().optional(),
      }),
    ),
  }),
]);

const moveSchema = z
  .object({
    conversationId: z.string().min(1),
    sourceInboxId: z.string().regex(/\S/).optional(),
    destinationInboxId: z.string().min(1),
    reason: z.string(),
    confirmResolved: z.boolean().optional(),
  })
  .strict();

const bulkMoveSchema = z
  .object({
    conversationIds: z.array(z.string().min(1)).min(1).max(100),
    destinationInboxId: z.string().min(1),
    reason: z.string(),
    confirmResolved: z.boolean().optional(),
  })
  .strict();

const retrySchema = z
  .object({
    batchOperationId: z.guid(),
    confirmResolved: z.boolean().optional(),
  })
  .strict();

function assertMoveCommand(error: { code?: string; message?: string } | null) {
  if (!error) {
    return;
  }

  if (error.code === "42501") {
    throw new ApiHttpError(403, "Forbidden");
  }

  if (error.code === "22023") {
    throw new ApiHttpError(400, "Invalid move request.");
  }

  throw new ApiHttpError(500, "Support move command failed.");
}

export const POST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const parsed = moveSchema.safeParse(await ensureJsonBody(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid move request." },
        { status: 400 },
      );
    }

    const args = {
      p_tenant_id: auth.tenantId,
      p_conversation_id: parsed.data.conversationId,
      p_destination_inbox_id: parsed.data.destinationInboxId,
      p_reason: parsed.data.reason,
      p_confirm_resolved: parsed.data.confirmResolved ?? false,
    };

    const { data, error } = await sessionClient.rpc(
      "support_move_conversation",
      parsed.data.sourceInboxId === undefined
        ? args
        : { ...args, p_source_inbox_id: parsed.data.sourceInboxId },
    );

    assertMoveCommand(error);
    const parsedResult = moveConversationResultSchema.safeParse(data);

    if (
      !parsedResult.success ||
      parsedResult.data.conversationId !== parsed.data.conversationId
    ) {
      throw new ApiHttpError(500, "Support move command failed.");
    }

    const result = parsedResult.data;

    if (result.status === "failed") {
      return NextResponse.json(
        { status: result.status, code: result.code, error: result.message },
        { status: moveRefusalStatuses.get(result.code) ?? 400 },
      );
    }

    return NextResponse.json(result);
  },
  { capability: "admin.dashboard.access" },
);

export const bulkMovePOST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const parsed = bulkMoveSchema.safeParse(await ensureJsonBody(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid bulk move request." },
        { status: 400 },
      );
    }

    const { data, error } = await sessionClient.rpc(
      "support_bulk_move_conversations",
      {
        p_tenant_id: auth.tenantId,
        p_conversation_ids: parsed.data.conversationIds,
        p_destination_inbox_id: parsed.data.destinationInboxId,
        p_reason: parsed.data.reason,
        p_confirm_resolved: parsed.data.confirmResolved ?? false,
      },
    );

    assertMoveCommand(error);

    return NextResponse.json(data);
  },
  { capability: "admin.dashboard.access" },
);

export const retryPOST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const parsed = retrySchema.safeParse(await ensureJsonBody(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid retry request." },
        { status: 400 },
      );
    }

    const { data, error } = await sessionClient.rpc("support_retry_bulk_move", {
      p_tenant_id: auth.tenantId,
      p_batch_operation_id: parsed.data.batchOperationId,
      p_confirm_resolved: parsed.data.confirmResolved ?? false,
    });

    assertMoveCommand(error);
    const parsedResult = retryFailedBulkMoveResultSchema.safeParse(data);

    if (!parsedResult.success) {
      throw new ApiHttpError(500, "Support move command failed.");
    }

    return NextResponse.json(parsedResult.data);
  },
  { capability: "admin.dashboard.access" },
);
