import type { AuthenticatedContext } from "@asym/auth/context";
import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const updateRouteSchema = z
  .object({
    inboxId: z.string().min(1).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

interface RouteParams {
  params: Promise<{ routeId: string }>;
}

function assertRouteManageError(
  error: { code?: string; message?: string } | null,
) {
  if (!error) {
    return;
  }

  if (error.code === "42501") {
    throw new ApiHttpError(403, "Forbidden");
  }

  if (error.code === "P0002") {
    throw new ApiHttpError(404, "Inbound route not found.");
  }

  throw new ApiHttpError(500, "Inbound route update failed.");
}

/**
 * Tenant Route Management: tenant admins edit or disable an active saved
 * inbound route. Changes apply to future routing; already routed messages
 * keep their historical routing audit trail.
 */
export const PATCH = withOperation<RouteParams>(
  async ({ sessionClient, auth, request }, routeContext) => {
    const ctx = auth as AuthenticatedContext;

    const { routeId } = await (routeContext as RouteParams).params;
    const routeIdParsed = z.string().uuid().safeParse(routeId);
    const parsed = updateRouteSchema.safeParse(await ensureJsonBody(request));

    if (!routeIdParsed.success || !parsed.success) {
      return NextResponse.json(
        { error: "Invalid route update." },
        { status: 400 },
      );
    }

    const { error } = await sessionClient.rpc(
      "support_update_inbound_route",
      rpcArgs("support_update_inbound_route", {
        p_tenant_id: ctx.tenantId,
        p_route_id: routeIdParsed.data,
        p_inbox_id: parsed.data.inboxId ?? null,
        p_is_active: parsed.data.isActive ?? null,
      }),
    );

    assertRouteManageError(error);

    return NextResponse.json({ updated: true });
  },
  { tenantAdministrator: true },
);

/**
 * Deleting a route removes the future active rule only; audit history stays.
 */
export const DELETE = withOperation<RouteParams>(
  async ({ sessionClient, auth }, routeContext) => {
    const ctx = auth as AuthenticatedContext;

    const { routeId } = await (routeContext as RouteParams).params;
    const routeIdParsed = z.string().uuid().safeParse(routeId);

    if (!routeIdParsed.success) {
      return NextResponse.json({ error: "Invalid route id." }, { status: 400 });
    }

    const { error } = await sessionClient.rpc("support_delete_inbound_route", {
      p_tenant_id: ctx.tenantId,
      p_route_id: routeIdParsed.data,
    });

    assertRouteManageError(error);

    return NextResponse.json({ deleted: true });
  },
  { tenantAdministrator: true },
);
