import { NextResponse } from "next/server";
import { z } from "zod";

import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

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

type QueryError = { code?: string; message: string } | null;

interface PostingCommandsSessionClient {
  rpc(
    fn:
      | "review_staged_gift_allocations"
      | "relink_staged_gift_donor"
      | "approve_and_post_staged_gift"
      | "set_auto_posting_enabled",
    args: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown> | null; error: QueryError }>;
}

function mapStatus(code: string | undefined): number {
  if (code === "42501") return 403;
  if (code === "P0002") return 404;
  if (
    code === "22023" ||
    code === "22P02" ||
    code === "22007" ||
    code === "22008"
  )
    return 400;
  if (
    code === "40001" ||
    code === "23505" ||
    code === "23514" ||
    code === "55000"
  )
    return 409;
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
