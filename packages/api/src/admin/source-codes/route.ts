import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { mapPaymentAndSourceCodeErrorStatus } from "../shared/database-error-status";
import {
  ensureJsonBody,
  logApiError,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createSourceCodeSchema = z.object({
  code: z.string().trim().min(1, "Source code is required.").max(64),
  label: z.string().trim().min(1, "Label is required.").max(120),
  reason: z.string().trim().min(1, "A non-blank reason is required.").max(500),
});

const updateSourceCodeSchema = z
  .object({
    id: z.string().regex(UUID_PATTERN, "Valid source code id is required."),
    label: z.string().trim().min(1).max(120).optional(),
    is_active: z.boolean().optional(),
    reason: z
      .string()
      .trim()
      .min(1, "A non-blank reason is required.")
      .max(500),
  })
  .refine(
    (value) => value.label !== undefined || value.is_active !== undefined,
    { error: "Supply label or is_active to update." },
  );

function safeSourceCodeErrorMessage(status: number, fallback: string): string {
  if (status === 403) {
    return "You do not have permission to manage source codes.";
  }

  if (status === 404) {
    return "Source code not found.";
  }

  if (status === 400) {
    return "Invalid source code request.";
  }

  if (status === 409) {
    return "Conflict with an existing source code.";
  }

  return fallback;
}

export const GET = withOperation(
  async ({ sessionClient, requestId }) => {
    try {
      const { data, error } = await sessionClient
        .from("giving_source_codes")
        .select("id, tenant_id, code, label, is_active, created_at, updated_at")
        .order("code", { ascending: true });

      if (error) {
        const status = mapPaymentAndSourceCodeErrorStatus(error.code);

        if (status >= 500) {
          logApiError("admin.source_codes.list", error);
        }

        return NextResponse.json(
          {
            error: safeSourceCodeErrorMessage(
              status,
              "Failed to load source codes.",
            ),
            requestId,
          },
          { status },
        );
      }

      return NextResponse.json({
        sourceCodes: data ?? [],
        requestId,
      });
    } catch (error) {
      return toErrorResponse(error, "Failed to load source codes.", requestId);
    }
  },
  { capability: "contributions.manage_settings" },
);

export const POST = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = createSourceCodeSchema.safeParse(rawBody);

      if (!parsed.success) {
        return NextResponse.json(
          {
            error: parsed.error.issues[0]?.message ?? "Invalid request body.",
            requestId,
          },
          { status: 400 },
        );
      }

      const { data, error } = await sessionClient.rpc(
        "create_giving_source_code",
        {
          p_tenant_id: auth.tenantId,
          p_code: parsed.data.code,
          p_label: parsed.data.label,
          p_reason: parsed.data.reason,
        },
      );

      if (error || data === null) {
        const status = mapPaymentAndSourceCodeErrorStatus(error?.code);

        if (status >= 500 && error) {
          logApiError("admin.source_codes.create", error);
        }

        return NextResponse.json(
          {
            error: safeSourceCodeErrorMessage(
              status,
              "Failed to create source code.",
            ),
            requestId,
          },
          { status },
        );
      }

      return NextResponse.json(
        { sourceCode: data, requestId },
        { status: 201 },
      );
    } catch (error) {
      return toErrorResponse(error, "Failed to create source code.", requestId);
    }
  },
  { capability: "contributions.manage_settings" },
);

export const PATCH = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    try {
      const rawBody = await ensureJsonBody(request);
      const parsed = updateSourceCodeSchema.safeParse(rawBody);

      if (!parsed.success) {
        return NextResponse.json(
          {
            error: parsed.error.issues[0]?.message ?? "Invalid request body.",
            requestId,
          },
          { status: 400 },
        );
      }

      const { data, error } = await sessionClient.rpc(
        "update_giving_source_code",
        rpcArgs("update_giving_source_code", {
          p_tenant_id: auth.tenantId,
          p_source_code_id: parsed.data.id,
          p_label: parsed.data.label ?? null,
          p_is_active: parsed.data.is_active ?? null,
          p_reason: parsed.data.reason,
        }),
      );

      if (error || data === null) {
        const status = mapPaymentAndSourceCodeErrorStatus(error?.code);

        if (status >= 500 && error) {
          logApiError("admin.source_codes.update", error);
        }

        return NextResponse.json(
          {
            error: safeSourceCodeErrorMessage(
              status,
              "Failed to update source code.",
            ),
            requestId,
          },
          { status },
        );
      }

      return NextResponse.json({ sourceCode: data, requestId });
    } catch (error) {
      return toErrorResponse(error, "Failed to update source code.", requestId);
    }
  },
  { capability: "contributions.manage_settings" },
);
