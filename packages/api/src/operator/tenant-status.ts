import { NextResponse } from "next/server";
import { z } from "zod";

import { withOperatorOperation } from "../shared/with-operator-operation";
import type { OperatorRouteContext } from "../shared/with-operator-operation";

const tenantStatusSchema = z.enum(["active", "suspended", "closed"]);

const tenantIdSchema = z.guid();

const setTenantStatusBodySchema = z.object({
  status: tenantStatusSchema,
  reason: z.string().trim().min(1).max(500),
});

const setTenantStatusAnswerSchema = z.object({
  tenantId: z.guid(),
  previousStatus: tenantStatusSchema,
  status: tenantStatusSchema,
  changed: z.boolean(),
  updatedAt: z.string().min(1),
});

type TenantStatusRpcError = { code?: string; message?: string } | null;

interface OperatorTenantStatusClient {
  rpc(
    fn: "set_tenant_status",
    args: {
      p_tenant_id: string;
      p_status: z.infer<typeof tenantStatusSchema>;
      p_reason: string;
    },
  ): PromiseLike<{
    data: unknown;
    error: TenantStatusRpcError;
  }>;
}

async function extractTenantId(
  routeContext?: OperatorRouteContext,
): Promise<string> {
  const params = routeContext?.params ? await routeContext.params : undefined;
  const raw = params?.tenantId;

  return typeof raw === "string" ? raw : "";
}

function mapTenantStatusRpcError(
  error: NonNullable<TenantStatusRpcError>,
  requestId: string,
): NextResponse {
  if (error.code === "42501") {
    return NextResponse.json(
      {
        error: "Platform operator permission denied.",
        code: "FORBIDDEN",
        requestId,
      },
      { status: 403 },
    );
  }

  if (error.code === "P0002") {
    return NextResponse.json(
      {
        error: "Organization not found.",
        code: "NOT_FOUND",
        requestId,
      },
      { status: 404 },
    );
  }

  if (error.code === "22023") {
    return NextResponse.json(
      {
        error: "Invalid tenant status request.",
        code: "INVALID_INPUT",
        requestId,
      },
      { status: 400 },
    );
  }

  if (error.code === "40001") {
    if (error.message?.includes("tenant_has_active_obligations")) {
      return NextResponse.json(
        {
          error:
            "Organization cannot be closed while active commitments or pending financial obligations remain.",
          code: "TENANT_HAS_ACTIVE_OBLIGATIONS",
          requestId,
        },
        { status: 409 },
      );
    }

    if (error.message?.includes("tenant_closed_is_terminal")) {
      return NextResponse.json(
        {
          error: "A closed organization cannot transition to another status.",
          code: "TENANT_CLOSED_IS_TERMINAL",
          requestId,
        },
        { status: 409 },
      );
    }

    return NextResponse.json(
      {
        error: "Organization status transition conflict.",
        code: "CONFLICT",
        requestId,
      },
      { status: 409 },
    );
  }

  return NextResponse.json(
    {
      error: "Failed to update organization status.",
      code: "INTERNAL_ERROR",
      requestId,
    },
    { status: 500 },
  );
}

export const POST = withOperatorOperation(
  async ({ request, sessionClient, requestId }, routeContext) => {
    const rawTenantId = await extractTenantId(routeContext);
    const parsedTenantId = tenantIdSchema.safeParse(rawTenantId);

    if (!parsedTenantId.success) {
      return NextResponse.json(
        {
          error: "A valid tenantId path parameter is required.",
          code: "INVALID_INPUT",
          requestId,
        },
        { status: 400 },
      );
    }

    let rawBody: unknown;

    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        {
          error: "Invalid JSON request body.",
          code: "INVALID_INPUT",
          requestId,
        },
        { status: 400 },
      );
    }

    const parsedBody = setTenantStatusBodySchema.safeParse(rawBody);

    if (!parsedBody.success) {
      return NextResponse.json(
        {
          error:
            parsedBody.error.issues[0]?.message ??
            "Invalid tenant status payload.",
          code: "INVALID_INPUT",
          requestId,
        },
        { status: 400 },
      );
    }

    const client = sessionClient as unknown as OperatorTenantStatusClient;

    const { data, error } = await client.rpc("set_tenant_status", {
      p_tenant_id: parsedTenantId.data,
      p_status: parsedBody.data.status,
      p_reason: parsedBody.data.reason,
    });

    if (error) {
      return mapTenantStatusRpcError(error, requestId);
    }

    const parsedAnswer = setTenantStatusAnswerSchema.safeParse(data);

    if (!parsedAnswer.success) {
      return NextResponse.json(
        {
          error: "Invalid response from tenant status command.",
          code: "INTERNAL_ERROR",
          requestId,
        },
        { status: 500 },
      );
    }

    return NextResponse.json(parsedAnswer.data, { status: 200 });
  },
);
