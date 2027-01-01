import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { dispatchInbound, dispatchRowSchema } from "./inbound-dispatch";
import type { DispatchRow } from "./inbound-dispatch";
import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { listInboundRoutes } from "../../workflows/adapters/inbound-routing";
import type { RequestSessionClient } from "../../shared/request-session-client";

const saveRouteSchema = z
  .object({
    inboundEmailRowId: z.guid(),
    inboxId: z.string().min(1),
    scope: z.enum(["recipient", "alias", "domain_default"]),
    matchValue: z.string().min(3).max(320),
    domainDefaultConfirmed: z.boolean().optional(),
  })
  .strict();

const NOTHING_SAVED = {
  confirmation_required:
    "A tenant-domain default route affects many future addresses and needs explicit confirmation.",
  conflict:
    "Another inbox already gets this mail, so nothing was saved. A tenant administrator can change that.",
  reserved:
    "A Support email setup already uses this address, so nothing was saved. A tenant administrator can change that setup.",
  not_waiting:
    "This email is not waiting for a route, so nothing was saved. Reload to see where it is.",
} as const;

const saveRouteCommandPayloadSchema = z.object({
  status: z.enum([
    "saved",
    "confirmation_required",
    "conflict",
    "reserved",
    "not_waiting",
  ]),
  route_id: z.string().nullable().optional().default(null),
  primary_request: dispatchRowSchema.nullable().optional().default(null),
  resumed_requests: z.array(dispatchRowSchema).optional().default([]),
  resumed_pending_reviews: z.number().optional().default(0),
  continuation_request: dispatchRowSchema.nullable().optional().default(null),
});

const finishDispatchPayloadSchema = z.object({
  outcome: z.string().optional(),
  status: z.string().optional(),
  request: z
    .object({
      status: z.string().optional(),
    })
    .nullable()
    .optional(),
});

type RouteDispatchOutcome =
  | "dispatched"
  | "already_dispatched"
  | "queued_for_recovery"
  | "dead_letter";

interface SavedRouteAnswer {
  status: "saved";
  routeId: string | null;
  dispatch: RouteDispatchOutcome | null;
  resumedPendingReviews: number;
  morePendingReviews?: true;
}

async function sendAndFinish(
  sessionClient: RequestSessionClient,
  tenantId: string,
  row: DispatchRow,
): Promise<RouteDispatchOutcome> {
  if (row.status === "dead_letter") {
    return "dead_letter";
  }

  if (row.status === "dispatched") {
    return "already_dispatched";
  }

  const { dispatched, errorCode, errorMessage } = await dispatchInbound(row);

  if (dispatched) {
    return "dispatched";
  }

  const { data, error } = await sessionClient.rpc(
    "support_finish_inbound_dispatch",
    rpcArgs("support_finish_inbound_dispatch", {
      p_tenant_id: tenantId,
      p_request_id: row.id,
      p_claim_id: null,
      p_inbound_email_id: row.subject_id,
      p_kind: null,
      p_error_code: errorCode,
      p_error_message: errorMessage,
    }),
  );

  if (error) {
    console.warn("[support-hub] inbound_route_dispatch_finish_failed", {
      code: error.code ?? "unknown",
    });

    return "queued_for_recovery";
  }

  const parsedFinished = finishDispatchPayloadSchema.safeParse(data);
  const finished = parsedFinished.success ? parsedFinished.data : null;
  const resultingStatus = finished?.status ?? finished?.request?.status;

  if (resultingStatus === "dead_letter") {
    return "dead_letter";
  }

  if (resultingStatus === "dispatched") {
    return "already_dispatched";
  }

  return "queued_for_recovery";
}

/**
 * Tenant admins view saved inbound routes. Route data is tenant-scoped and
 * carries no provider internals.
 */
export const GET = withOperation(
  async ({ sessionClient, auth }) => {
    const routes = await listInboundRoutes(sessionClient, auth.tenantId);

    return NextResponse.json({
      routes: routes.map((route) => ({
        id: route.id,
        scope: route.scope,
        matchValue: route.match_value,
        inboxId: route.inbox_id,
        isActive: route.is_active,
      })),
    });
  },
  { tenantAdministrator: true },
);

/**
 * Route Save And Continue: any authenticated support agent in the owning
 * tenant saves a reviewed route; the same inbound email immediately continues
 * toward Support Hub routing. Tenant-domain defaults require explicit
 * confirmation and the confirmation result is audit logged.
 */
export const POST = withOperation(
  async ({ sessionClient, auth, request }) => {
    const parsed = saveRouteSchema.safeParse(await ensureJsonBody(request));

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid route request." },
        { status: 400 },
      );
    }

    const { data, error } = await sessionClient.rpc(
      "support_save_inbound_route_and_resume",
      {
        p_tenant_id: auth.tenantId,
        p_inbound_email_id: parsed.data.inboundEmailRowId,
        p_inbox_id: parsed.data.inboxId,
        p_scope: parsed.data.scope,
        p_match_value: parsed.data.matchValue,
        p_domain_default_confirmed: parsed.data.domainDefaultConfirmed ?? false,
      },
    );

    if (error) {
      if (error.code === "P0002") {
        return NextResponse.json(
          { error: "Inbound email not found." },
          { status: 404 },
        );
      }

      if (error.code === "42501") {
        throw new ApiHttpError(403, "Forbidden");
      }

      if (error.code === "22023") {
        return NextResponse.json(
          { error: "Invalid route request." },
          { status: 400 },
        );
      }

      throw new ApiHttpError(500, "Failed to save inbound route.");
    }

    const parsedResult = saveRouteCommandPayloadSchema.safeParse(data);

    if (!parsedResult.success) {
      throw new ApiHttpError(500, "Failed to save inbound route.");
    }

    const result = parsedResult.data;

    if (result.status !== "saved") {
      const refusal = {
        status: result.status,
        error: NOTHING_SAVED[result.status],
      };

      return NextResponse.json(
        result.route_id ? { ...refusal, routeId: result.route_id } : refusal,
        { status: 409 },
      );
    }

    const dispatch = result.primary_request
      ? await sendAndFinish(
          sessionClient,
          auth.tenantId,
          result.primary_request,
        )
      : null;

    for (const resumedRow of result.resumed_requests ?? []) {
      await sendAndFinish(sessionClient, auth.tenantId, resumedRow);
    }

    const answer: SavedRouteAnswer = {
      status: "saved",
      routeId: result.route_id,
      dispatch,
      resumedPendingReviews: result.resumed_pending_reviews ?? 0,
    };

    if (result.continuation_request) {
      await dispatchInbound(result.continuation_request);
      answer.morePendingReviews = true;
    }

    if (dispatch === "dead_letter") {
      return NextResponse.json(
        {
          ...answer,
          error:
            "Inbound route saved, but the resume dispatch reached dead-letter status and requires operator intervention.",
        },
        { status: 409 },
      );
    }

    return NextResponse.json(answer);
  },
  { capability: "admin.dashboard.access" },
);
