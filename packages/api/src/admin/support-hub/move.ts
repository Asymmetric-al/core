import { type AuthenticatedContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

import type {
  BulkMoveResult,
  MoveConversationResult,
  RetryFailedBulkMoveResult,
} from "./move-service";

const moveSchema = z
  .object({
    conversationId: z.string().min(1),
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
    batchOperationId: z.string().uuid(),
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

type BulkMoveCommandResult = Omit<BulkMoveResult, "batchOperationId"> & {
  batchOperationId: string | null;
};

/**
 * Explicit audited Support Hub conversation move. Tenant scoping, reason
 * validation, retention rules, markers, and audit live in the move service.
 */
export const POST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const ctx = auth as AuthenticatedContext;

    const parsed = moveSchema.safeParse(await ensureJsonBody(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid move request." },
        { status: 400 },
      );
    }

    const { data, error } = await sessionClient.rpc(
      "support_move_conversation",
      {
        p_tenant_id: ctx.tenantId,
        p_conversation_id: parsed.data.conversationId,
        p_destination_inbox_id: parsed.data.destinationInboxId,
        p_reason: parsed.data.reason,
        p_confirm_resolved: parsed.data.confirmResolved ?? false,
      },
    );

    assertMoveCommand(error);
    const result = data as MoveConversationResult;

    if (result.status === "failed") {
      const statusCode =
        result.code === "resolved_confirmation_required" ? 409 : 400;

      return NextResponse.json(
        { status: result.status, code: result.code, error: result.message },
        { status: statusCode },
      );
    }

    return NextResponse.json(result);
  },
  { capability: "admin.dashboard.access" },
);

export const bulkMovePOST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const ctx = auth as AuthenticatedContext;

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
        p_tenant_id: ctx.tenantId,
        p_conversation_ids: parsed.data.conversationIds,
        p_destination_inbox_id: parsed.data.destinationInboxId,
        p_reason: parsed.data.reason,
        p_confirm_resolved: parsed.data.confirmResolved ?? false,
      },
    );

    assertMoveCommand(error);

    return NextResponse.json(data as BulkMoveCommandResult);
  },
  { capability: "admin.dashboard.access" },
);

export const retryPOST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const ctx = auth as AuthenticatedContext;

    const parsed = retrySchema.safeParse(await ensureJsonBody(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid retry request." },
        { status: 400 },
      );
    }

    const { data, error } = await sessionClient.rpc("support_retry_bulk_move", {
      p_tenant_id: ctx.tenantId,
      p_batch_operation_id: parsed.data.batchOperationId,
      p_confirm_resolved: parsed.data.confirmResolved ?? false,
    });

    assertMoveCommand(error);

    return NextResponse.json(data as RetryFailedBulkMoveResult);
  },
  { capability: "admin.dashboard.access" },
);
