import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { hasNonEmptyString } from "./preview";
import { ApiHttpError } from "../../shared/http-errors";
import { postedExecutionResult } from "../contribution-operations/types";

import type {
  ContributionBatchStatus,
  ProcessContributionBatchInput,
} from "./types";
import { toJson } from "@asym/database/types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { RequestSessionClient } from "../../shared/request-session-client";

const batchIdSchema = z.guid();

/**
 * A bulk request's confirmation token, when it is a GUID, is the id of the
 * batch it creates. The client makes the token once per selection and keeps
 * it across retries, so a retried request finds the batch it already
 * created (the primary key rejects a second one) instead of starting another
 * that would send the same receipts again.
 */
export function contributionBatchIdFromToken(token: string): string | null {
  const trimmed = token.trim();

  return batchIdSchema.safeParse(trimmed).success
    ? trimmed.toLowerCase()
    : null;
}

export function isUniqueViolation(
  error: { code?: string | null } | null | undefined,
): boolean {
  return error?.code === "23505";
}

function recordIdsOf(snapshot: unknown): string[] | null {
  if (!snapshot || typeof snapshot !== "object") {
    return null;
  }

  const records = (snapshot as { records?: unknown }).records;

  if (!Array.isArray(records)) {
    return null;
  }

  const ids: string[] = [];

  for (const record of records) {
    const id =
      record && typeof record === "object"
        ? (record as { id?: unknown }).id
        : undefined;

    if (typeof id !== "string") {
      return null;
    }

    ids.push(id.toLowerCase());
  }

  return ids;
}

function sameIds(left: string[], right: string[]) {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index]?.toLowerCase())
  );
}

function batchItemInputs(snapshot: unknown) {
  const rows = z
    .object({
      records: z.array(
        z.object({
          id: z.string(),
          stagedGiftId: z.string().nullish(),
          payload: z.record(z.string(), z.unknown()).optional(),
        }),
      ),
    })
    .safeParse(snapshot);

  return rows.success
    ? rows.data.records.map((row) => [
        row.id.toLowerCase(),
        row.stagedGiftId?.toLowerCase() ?? null,
        row.payload ?? {},
      ])
    : null;
}

/**
 * The response for a batch this token already created in the tenant, or null
 * when there is none. A token reused for another action, other gifts or
 * another person is refused rather than answered with someone else's batch.
 */
export async function replayContributionBatch(input: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
  batchId: string;
  actorProfileId: string | null;
  actionType: string;
  recordIds: string[];
  records?: {
    id: string;
    stagedGiftId?: string | null;
    payload?: Record<string, unknown>;
  }[];
  reason?: string | null;
}) {
  const { data, error } = await input.supabaseAdmin
    .from("contribution_operation_batches")
    .select(
      "id, operation, status, execution_mode, created_by_profile_id, reason, selection_snapshot, processed_count, succeeded_count, skipped_count, failed_count, follow_up_task_count",
    )
    .eq("tenant_id", input.tenantId)
    .eq("id", input.batchId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (!data) {
    return null;
  }

  const row = data as Record<string, unknown>;

  const storedIds = recordIdsOf(row.selection_snapshot);

  if (
    row.operation !== input.actionType ||
    row.created_by_profile_id !== input.actorProfileId ||
    !storedIds ||
    !sameIds(storedIds, input.recordIds) ||
    (input.records !== undefined &&
      (!isDeepStrictEqual(
        batchItemInputs(row.selection_snapshot),
        batchItemInputs({ records: input.records }),
      ) ||
        (row.reason ?? null) !== (input.reason ?? null)))
  ) {
    throw new ApiHttpError(
      409,
      "This confirmation was already used for a different batch. Close the dialog and start again.",
    );
  }

  const status = String(row.status) as ContributionBatchStatus;

  const executionMode =
    row.execution_mode === "background" ? "background" : "immediate";

  if (executionMode === "immediate" && status === "running") {
    throw new ApiHttpError(
      409,
      "This batch is still being sent. Refresh the gifts in a moment to see the result.",
    );
  }

  const summary = {
    processed: Number(row.processed_count ?? 0),
    succeeded: Number(row.succeeded_count ?? 0),
    skipped: Number(row.skipped_count ?? 0),
    failed: Number(row.failed_count ?? 0),
    followUpTasksCreated: Number(row.follow_up_task_count ?? 0),
  };

  const id = String(row.id);

  return {
    batch:
      executionMode === "background"
        ? { id, status, executionMode, summary }
        : { id, status, executionMode, results: [], summary },
    nextAction:
      executionMode === "background" && status === "running"
        ? {
            method: "POST" as const,
            href: `/api/admin/contribution-batches/${id}/process`,
          }
        : null,
  };
}

interface StaffItemSession {
  rpc(
    name: "apply_posted_gift_item",
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { code: string; hint?: string | null } | null;
  }>;
}

type Item = Parameters<
  ProcessContributionBatchInput["executeContributionAction"]
>[0];

export function isPostedBatchAction(action: string) {
  return [
    "refund",
    "amount_correction",
    "designation_correction",
    "fund_correction",
  ].includes(action);
}

export async function executePostedBatchItem(
  input: Item,
  batchIdentity: string,
  findGift: (donationId: string) => Promise<string | null>,
  staffSession: () => Promise<RequestSessionClient | StaffItemSession>,
): Promise<boolean> {
  const { actionType, payload } = input;

  if (!isPostedBatchAction(actionType)) {
    return false;
  }

  const giftId = await findGift(input.contributionId);

  if (!giftId) {
    return false;
  }

  if (!batchIdentity || !input.confirmationToken || !input.reason) {
    throw new ApiHttpError(400, "Confirm this batch and give a reason.");
  }

  const revision = z.number().int().nonnegative().safeParse(payload.revision);

  if (!revision.success) {
    throw new ApiHttpError(
      400,
      "Review the posted gift revision before continuing.",
    );
  }

  const session = await staffSession();

  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        input.tenantId,
        batchIdentity,
        input.contributionId.toLowerCase(),
      ]),
    )
    .digest("hex");

  const key = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `8${hash.slice(13, 16)}`,
    `b${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join("-");

  const action =
    actionType === "designation_correction" &&
    !hasNonEmptyString(payload.designation)
      ? "fund_correction"
      : actionType;

  const line = payload.lineId === undefined ? {} : { lineId: payload.lineId };

  const proposal =
    action === "refund" || action === "amount_correction"
      ? {
          amountCents: payload.amount,
          ...(action === "refund" && payload.lines !== undefined
            ? { lines: payload.lines }
            : {}),
        }
      : action === "designation_correction"
        ? { designation: payload.designation, ...line }
        : { fundId: payload.fundId, ...line };

  const { data, error } = await ("from" in session
    ? session.rpc("apply_posted_gift_item", {
        p_gift_id: giftId,
        p_command: key,
        p_action: action,
        p_proposal: toJson(proposal),
        p_revision: revision.data,
        p_reason: input.reason,
        p_confirmed: true,
      })
    : session.rpc("apply_posted_gift_item", {
        p_gift_id: giftId,
        p_command: key,
        p_action: action,
        p_proposal: proposal,
        p_revision: revision.data,
        p_reason: input.reason,
        p_confirmed: true,
      }));

  if (error) {
    if (error.code === "42501") {
      throw new ApiHttpError(
        error.hint === "SESSION_EXPIRED" ? 401 : 403,
        error.hint === "SESSION_EXPIRED"
          ? "Sign in again."
          : "A current, permitted staff assignment is required.",
      );
    }

    throw new ApiHttpError(
      error.code === "P0002" ? 404 : error.code === "22023" ? 400 : 409,
      "The posted gift could not be changed. Refresh the gift before retrying.",
    );
  }

  if (!postedExecutionResult.safeParse(data).success) {
    throw new ApiHttpError(
      502,
      "Could not confirm the posted change. Retry the same batch.",
    );
  }

  return true;
}
