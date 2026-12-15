import { NextResponse } from "next/server";
import { z } from "zod";

import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ensureJsonBody,
  errorResponseHeaders,
  reportOperationFailure,
  toApiHttpError,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

import type {
  GiftHoldResolutionAnswer,
  LargeGiftThresholdAnswer,
} from "../contribution-operations/answers";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reasonSchema = z
  .string()
  .trim()
  .min(3, "A reason of 3 to 500 characters is required.")
  .max(500);

const allocationLineSchema = z
  .object({
    fund_id: z.string().regex(UUID_PATTERN).nullable().optional(),
    missionary_id: z.string().regex(UUID_PATTERN).nullable().optional(),
    amount: z.number().int().positive(),
    memo: z.string().max(500).nullable().optional(),
    line_number: z.number().int().min(1).max(100).optional(),
  })
  .refine(
    (line) => Boolean(line.fund_id) !== Boolean(line.missionary_id),
    "Each allocation line must target exactly one fund or missionary.",
  );

const reviewBodySchema = z.object({
  stagedGiftId: z
    .string()
    .regex(UUID_PATTERN, "Valid stagedGiftId is required."),
  allocations: z.array(allocationLineSchema).min(1).max(100),
  expectedUpdatedAt: z.string().min(1, "expectedUpdatedAt is required."),
  reason: reasonSchema,
});

const relinkBodySchema = z.object({
  stagedGiftId: z
    .string()
    .regex(UUID_PATTERN, "Valid stagedGiftId is required."),
  donorId: z.string().regex(UUID_PATTERN, "Valid donorId is required."),
  expectedUpdatedAt: z.string().min(1, "expectedUpdatedAt is required."),
  reason: reasonSchema,
});

const approveBodySchema = z.object({
  stagedGiftId: z
    .string()
    .regex(UUID_PATTERN, "Valid stagedGiftId is required."),
  expectedUpdatedAt: z.string().min(1, "expectedUpdatedAt is required."),
  idempotencyKey: z
    .string()
    .regex(UUID_PATTERN, "Valid idempotencyKey is required."),
  reason: reasonSchema,
});

const autoPostingBodySchema = z.object({
  enabled: z.boolean(),
  reason: reasonSchema,
});

const resolveHoldBodySchema = z.object({
  holdId: z.string().regex(UUID_PATTERN, "Valid holdId is required."),
  reason: reasonSchema,
});

const THRESHOLD_INVALID =
  "The large-gift threshold must be a positive number of cents, or none.";

const largeGiftThresholdBodySchema = z.object({
  thresholdCents: z
    .number(THRESHOLD_INVALID)
    .int(THRESHOLD_INVALID)
    .positive(THRESHOLD_INVALID)
    .max(Number.MAX_SAFE_INTEGER, THRESHOLD_INVALID)
    .nullable(),
  reason: reasonSchema,
});

const resolvedHoldSchema = z.object({
  hold_id: z.string(),
  staged_gift_id: z.string(),
  hold_reason: z.string(),
  open_holds: z.number().int().nonnegative(),
});

const thresholdSetSchema = z.object({
  large_gift_threshold_cents: z.number().int().positive().nullable(),
});

type QueryError = { code?: string; message: string; hint?: string } | null;

interface PostingCommandsSessionClient {
  rpc(
    fn: "review_staged_gift_allocations",
    args: {
      p_tenant_id: string;
      p_staged_gift_id: string;
      p_allocations: z.infer<typeof allocationLineSchema>[];
      p_expected_updated_at: string;
      p_reason: string;
    },
  ): Promise<{ data: Record<string, unknown> | null; error: QueryError }>;
  rpc(
    fn: "relink_staged_gift_donor",
    args: {
      p_tenant_id: string;
      p_staged_gift_id: string;
      p_donor_id: string;
      p_expected_updated_at: string;
      p_reason: string;
    },
  ): Promise<{ data: Record<string, unknown> | null; error: QueryError }>;
  rpc(
    fn: "approve_and_post_staged_gift",
    args: {
      p_tenant_id: string;
      p_staged_gift_id: string;
      p_expected_updated_at: string;
      p_idempotency_key: string;
      p_reason: string;
    },
  ): Promise<{ data: Record<string, unknown> | null; error: QueryError }>;
  rpc(
    fn: "set_auto_posting_enabled",
    args: {
      p_tenant_id: string;
      p_enabled: boolean;
      p_reason: string;
    },
  ): Promise<{ data: Record<string, unknown> | null; error: QueryError }>;
  rpc(
    fn: "resolve_gift_hold",
    args: {
      p_tenant_id: string;
      p_hold_id: string;
      p_reason: string;
    },
  ): Promise<{ data: unknown; error: QueryError }>;
  rpc(
    fn: "set_large_gift_threshold",
    args: {
      p_tenant_id: string;
      p_threshold_cents: number | null;
      p_reason: string;
    },
  ): Promise<{ data: unknown; error: QueryError }>;
}

const REASON_REQUIRED = "A reason of 3 to 500 characters is required.";
const RESOLVE_HOLD_FAILED = "Failed to resolve gift hold.";
const THRESHOLD_FAILED = "Failed to update the large-gift threshold.";

type CommandRefusal = { status: number; message: string };

function resolveHoldRefusal(
  error: NonNullable<QueryError>,
): CommandRefusal | null {
  switch (error.code) {
    case "42501": {
      return error.message === "not_found"
        ? {
            status: 404,
            message: "This hold was not found in your organization.",
          }
        : {
            status: 403,
            message:
              "Resolving a gift hold needs a finance assignment that can apply corrections.",
          };
    }

    case "55000": {
      return {
        status: 409,
        message:
          "This hold is already resolved. Reload the gift to see its current holds.",
      };
    }

    case "22023": {
      return { status: 400, message: REASON_REQUIRED };
    }

    case "23514": {
      return error.message === "staged_gift_refunded_or_closed"
        ? {
            status: 409,
            message:
              "This gift is closed, so its holds stay as evidence and cannot be resolved.",
          }
        : null;
    }

    case "40001":
    case "40P01": {
      return {
        status: 409,
        message:
          "The gift changed while the hold was being resolved. Reload the gift and try again.",
      };
    }

    default: {
      return null;
    }
  }
}

function thresholdRefusal(
  error: NonNullable<QueryError>,
): CommandRefusal | null {
  switch (error.code) {
    case "42501": {
      return {
        status: 403,
        message:
          "Changing the large-gift threshold needs an assignment that can manage contribution settings.",
      };
    }

    case "22023": {
      return {
        status: 400,
        message:
          error.message === "large_gift_threshold_invalid"
            ? THRESHOLD_INVALID
            : REASON_REQUIRED,
      };
    }

    case "40001":
    case "40P01":
    case "23505": {
      return {
        status: 409,
        message: "The setting changed at the same time. Reload and try again.",
      };
    }

    default: {
      return null;
    }
  }
}

function refusalResponse(
  status: number,
  message: string,
  requestId: string,
): NextResponse {
  return NextResponse.json(
    { error: message, requestId },
    { status, headers: errorResponseHeaders(status) },
  );
}

async function commandErrorResponse(
  operation: string,
  error: NonNullable<QueryError>,
  refusalOf: (error: NonNullable<QueryError>) => CommandRefusal | null,
  fallback: string,
  requestId: string,
): Promise<NextResponse> {
  const staffRefusal = databaseStaffRefusal(error);

  if (staffRefusal) {
    return staffRefusal;
  }

  const refusal = refusalOf(error);

  if (refusal) {
    return refusalResponse(refusal.status, refusal.message, requestId);
  }

  return await reportedFailureResponse(operation, error, fallback, requestId);
}

async function reportedFailureResponse(
  operation: string,
  error: unknown,
  fallback: string,
  requestId: string,
): Promise<NextResponse> {
  await reportOperationFailure(operation, error, requestId, 500);

  return refusalResponse(500, fallback, requestId);
}

const UNEXPECTED_ANSWER = "The command answered in an unexpected shape.";

async function unexpectedFailureResponse(
  operation: string,
  error: unknown,
  fallback: string,
  requestId: string,
): Promise<NextResponse> {
  const normalized = toApiHttpError(error, fallback);

  if (normalized.status >= 500) {
    await reportOperationFailure(
      operation,
      error,
      requestId,
      normalized.status,
    );
  }

  return toErrorResponse(error, fallback, requestId);
}

function mapStatus(code: string | undefined): number {
  if (code === "42501") {
    return 403;
  }

  if (code === "P0002") {
    return 404;
  }

  if (
    code === "22023" ||
    code === "22P02" ||
    code === "22007" ||
    code === "22008"
  ) {
    return 400;
  }

  if (
    code === "40001" ||
    code === "23505" ||
    code === "23514" ||
    code === "55000"
  ) {
    return 409;
  }

  return 500;
}

function errorResponse(
  error: { code?: string; message: string },
  fallback: string,
  requestId: string,
) {
  const status = mapStatus(error.code);

  return NextResponse.json(
    { error: status >= 500 ? fallback : error.message, requestId },
    { status },
  );
}

export const reviewPOST = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = reviewBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              parsed.error.issues[0]?.message ??
              "Invalid allocation review payload.",
            requestId,
          },
          { status: 400 },
        );
      }

      const session = sessionClient as unknown as PostingCommandsSessionClient;

      const { data, error } = await session.rpc(
        "review_staged_gift_allocations",
        {
          p_tenant_id: auth.tenantId,
          p_staged_gift_id: parsed.data.stagedGiftId,
          p_allocations: parsed.data.allocations,
          p_expected_updated_at: parsed.data.expectedUpdatedAt,
          p_reason: parsed.data.reason,
        },
      );

      if (error) {
        return errorResponse(
          error,
          "Failed to review staged gift allocations.",
          requestId,
        );
      }

      return NextResponse.json({ result: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to review staged gift allocations.",
        requestId,
      );
    }
  },
  { capability: "contributions.apply_corrections" },
);

export const relinkPOST = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = relinkBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              parsed.error.issues[0]?.message ??
              "Invalid donor relink payload.",
            requestId,
          },
          { status: 400 },
        );
      }

      const session = sessionClient as unknown as PostingCommandsSessionClient;

      const { data, error } = await session.rpc("relink_staged_gift_donor", {
        p_tenant_id: auth.tenantId,
        p_staged_gift_id: parsed.data.stagedGiftId,
        p_donor_id: parsed.data.donorId,
        p_expected_updated_at: parsed.data.expectedUpdatedAt,
        p_reason: parsed.data.reason,
      });

      if (error) {
        return errorResponse(
          error,
          "Failed to relink staged gift donor.",
          requestId,
        );
      }

      return NextResponse.json({ result: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to relink staged gift donor.",
        requestId,
      );
    }
  },
  { capability: "contributions.apply_corrections" },
);

export const approvePOST = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = approveBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              parsed.error.issues[0]?.message ?? "Invalid approval payload.",
            requestId,
          },
          { status: 400 },
        );
      }

      const session = sessionClient as unknown as PostingCommandsSessionClient;

      const { data, error } = await session.rpc(
        "approve_and_post_staged_gift",
        {
          p_tenant_id: auth.tenantId,
          p_staged_gift_id: parsed.data.stagedGiftId,
          p_expected_updated_at: parsed.data.expectedUpdatedAt,
          p_idempotency_key: parsed.data.idempotencyKey,
          p_reason: parsed.data.reason,
        },
      );

      if (error) {
        return errorResponse(
          error,
          "Failed to approve and post staged gift.",
          requestId,
        );
      }

      return NextResponse.json({ result: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to approve and post staged gift.",
        requestId,
      );
    }
  },
  { capability: "contributions.apply_corrections" },
);

export const autoPostingPATCH = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = autoPostingBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              parsed.error.issues[0]?.message ??
              "Invalid auto-posting setting payload.",
            requestId,
          },
          { status: 400 },
        );
      }

      const session = sessionClient as unknown as PostingCommandsSessionClient;

      const { data, error } = await session.rpc("set_auto_posting_enabled", {
        p_tenant_id: auth.tenantId,
        p_enabled: parsed.data.enabled,
        p_reason: parsed.data.reason,
      });

      if (error) {
        return errorResponse(
          error,
          "Failed to update auto-posting setting.",
          requestId,
        );
      }

      return NextResponse.json({ result: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to update auto-posting setting.",
        requestId,
      );
    }
  },
  { capability: "contributions.manage_settings" },
);

export const resolveHoldPOST = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = resolveHoldBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return refusalResponse(
          400,
          parsed.error.issues[0]?.message ?? "Invalid hold resolution payload.",
          requestId,
        );
      }

      const session = sessionClient as unknown as PostingCommandsSessionClient;

      const { data, error } = await session.rpc("resolve_gift_hold", {
        p_tenant_id: auth.tenantId,
        p_hold_id: parsed.data.holdId,
        p_reason: parsed.data.reason,
      });

      if (error) {
        return commandErrorResponse(
          "resolveGiftHold",
          error,
          resolveHoldRefusal,
          RESOLVE_HOLD_FAILED,
          requestId,
        );
      }

      const resolved = resolvedHoldSchema.safeParse(data);

      if (!resolved.success) {
        return reportedFailureResponse(
          "resolveGiftHold",
          new Error(UNEXPECTED_ANSWER),
          RESOLVE_HOLD_FAILED,
          requestId,
        );
      }

      return NextResponse.json({
        result: {
          holdId: resolved.data.hold_id,
          stagedGiftId: resolved.data.staged_gift_id,
          holdReason: resolved.data.hold_reason,
          openHolds: resolved.data.open_holds,
        },
        requestId,
      } satisfies GiftHoldResolutionAnswer);
    } catch (error) {
      return await unexpectedFailureResponse(
        "resolveGiftHold",
        error,
        RESOLVE_HOLD_FAILED,
        requestId,
      );
    }
  },
  { capability: "contributions.apply_corrections" },
);

export const largeGiftThresholdPATCH = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = largeGiftThresholdBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        return refusalResponse(
          400,
          parsed.error.issues[0]?.message ??
            "Invalid large-gift threshold payload.",
          requestId,
        );
      }

      const session = sessionClient as unknown as PostingCommandsSessionClient;

      const { data, error } = await session.rpc("set_large_gift_threshold", {
        p_tenant_id: auth.tenantId,
        p_threshold_cents: parsed.data.thresholdCents,
        p_reason: parsed.data.reason,
      });

      if (error) {
        return commandErrorResponse(
          "setLargeGiftThreshold",
          error,
          thresholdRefusal,
          THRESHOLD_FAILED,
          requestId,
        );
      }

      const set = thresholdSetSchema.safeParse(data);

      if (!set.success) {
        return reportedFailureResponse(
          "setLargeGiftThreshold",
          new Error(UNEXPECTED_ANSWER),
          THRESHOLD_FAILED,
          requestId,
        );
      }

      return NextResponse.json({
        result: {
          largeGiftThresholdCents: set.data.large_gift_threshold_cents,
        },
        requestId,
      } satisfies LargeGiftThresholdAnswer);
    } catch (error) {
      return await unexpectedFailureResponse(
        "setLargeGiftThreshold",
        error,
        THRESHOLD_FAILED,
        requestId,
      );
    }
  },
  { capability: "contributions.manage_settings" },
);
