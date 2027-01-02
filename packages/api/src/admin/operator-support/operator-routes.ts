import { trustedMutationSource } from "@asym/auth/request-headers";
import { NextResponse } from "next/server";
import { z } from "zod";

import { supportEndOutcomeSchema } from "./contract";
import {
  SUPPORT_PAGE_ROWS,
  SUPPORT_RESOURCES,
  isSupportResource,
  readSupportContext,
} from "./support-context";
import type { CommandRpcError } from "../../shared/command-rpc";
import { ensureJsonBody } from "../../shared/http-errors";
import { isText } from "../../shared/json-coerce";
import { createRequestSessionClient } from "../../shared/request-session-client";
import { withOperatorOperation } from "../../shared/with-operator-operation";
import type { OperatorRouteContext } from "../../shared/with-operator-operation";

const openBodySchema = z.strictObject({
  tenantId: z.guid().toLowerCase(),
  reason: z.string().trim().min(1).max(500),
  minutes: z.int().min(1).max(60).optional(),
});

const openArgs = ({
  tenantId,
  reason,
  minutes,
}: z.infer<typeof openBodySchema>) => {
  const args = { p_tenant_id: tenantId, p_reason: reason };

  return minutes === undefined ? args : { ...args, p_minutes: minutes };
};

const grantSchema = z.object({
  grant_id: z.guid(),
  tenant_id: z.guid(),
  operator_id: z.guid(),
  reason: z.string().min(1),
  opened_at: z.string().min(1),
  expires_at: z.string().min(1),
});

const endedSchema = grantSchema.extend({
  outcome: supportEndOutcomeSchema,
  ended_at: z.string().min(1),
});

const openGrantsSchema = z.array(
  grantSchema.extend({ tenant_name: z.string(), own: z.boolean() }),
);

const grantView = (grant: z.infer<typeof grantSchema>) => ({
  grantId: grant.grant_id,
  tenantId: grant.tenant_id,
  operatorId: grant.operator_id,
  reason: grant.reason,
  openedAt: grant.opened_at,
  expiresAt: grant.expires_at,
});

const refuse = (
  status: number,
  code: string,
  error: string,
  requestId: string,
) => NextResponse.json({ error, code, requestId }, { status });

const invalid = (requestId: string) =>
  refuse(400, "INVALID_INPUT", "Invalid support access request.", requestId);

function refuseCommand(error: CommandRpcError, requestId: string) {
  if (error.code === "42501") {
    return refuse(
      403,
      "FORBIDDEN",
      "Platform operator permission denied.",
      requestId,
    );
  }

  if (error.code === "P0002") {
    return refuse(404, "NOT_FOUND", "Not found.", requestId);
  }

  if (error.code === "22023") {
    return invalid(requestId);
  }

  if (error.code === "55000" && error.hint === "ALREADY_OPEN") {
    return refuse(
      409,
      "ALREADY_OPEN",
      "Your support access to this organization is already open.",
      requestId,
    );
  }

  if (error.code === "55000" && error.hint === "ORGANIZATION_NOT_ACTIVE") {
    return refuse(
      409,
      "ORGANIZATION_NOT_ACTIVE",
      "This organization isn't active.",
      requestId,
    );
  }

  return refuse(
    500,
    "INTERNAL_ERROR",
    "The support access request failed.",
    requestId,
  );
}

async function pathValue(
  context: OperatorRouteContext | undefined,
  name: string,
) {
  const value = (await context?.params)?.[name];

  return isText(value) ? value : "";
}

async function grantIdOf(context: OperatorRouteContext | undefined) {
  return z
    .guid()
    .toLowerCase()
    .safeParse(await pathValue(context, "grantId"));
}

export const operatorSupportGET = withOperatorOperation(
  async ({ sessionClient, requestId }) => {
    const { data, error } = await sessionClient.rpc("open_support_grants");

    if (error) {
      return refuseCommand(error, requestId);
    }

    return NextResponse.json({
      grants: openGrantsSchema.parse(data).map((grant) => ({
        ...grantView(grant),
        tenantName: grant.tenant_name,
        own: grant.own,
      })),
    });
  },
);

export const operatorSupportPOST = withOperatorOperation(
  async ({ request, sessionClient, requestId }) => {
    if (!trustedMutationSource(request)) {
      return refuse(403, "FORBIDDEN", "Request refused.", requestId);
    }

    const body = openBodySchema.safeParse(
      await ensureJsonBody(request).catch(() => null),
    );

    if (!body.success) {
      return invalid(requestId);
    }

    const { data, error } = await sessionClient.rpc(
      "open_support_access",
      openArgs(body.data),
    );

    return error
      ? refuseCommand(error, requestId)
      : NextResponse.json(grantView(grantSchema.parse(data)), { status: 201 });
  },
);

export const operatorSupportEndPOST = withOperatorOperation(
  async ({ request, sessionClient, requestId }, routeContext) => {
    if (!trustedMutationSource(request)) {
      return refuse(403, "FORBIDDEN", "Request refused.", requestId);
    }

    const grantId = await grantIdOf(routeContext);

    if (!grantId.success) {
      return invalid(requestId);
    }

    const { data, error } = await sessionClient.rpc("end_support_access", {
      p_grant_id: grantId.data,
    });

    if (error) {
      return refuseCommand(error, requestId);
    }

    const ended = endedSchema.parse(data);

    return NextResponse.json({
      ...grantView(ended),
      outcome: ended.outcome,
      endedAt: ended.ended_at,
    });
  },
);

export const operatorSupportReadGET = withOperatorOperation(
  async ({ request, operatorId, requestId }, routeContext) => {
    const resource = await pathValue(routeContext, "resource");

    if (!isSupportResource(resource)) {
      return refuse(404, "NOT_FOUND", "Not found.", requestId);
    }

    const grantId = await grantIdOf(routeContext);

    const tenantId = z
      .guid()
      .toLowerCase()
      .safeParse(new URL(request.url).searchParams.get("tenantId"));

    if (!grantId.success || !tenantId.success) {
      return invalid(requestId);
    }

    const scoped = await createRequestSessionClient(request, {
      tenantId: tenantId.data,
      assignmentId: grantId.data,
    });

    const { data, error } = await SUPPORT_RESOURCES[resource](
      scoped,
      tenantId.data,
    );

    const context = await readSupportContext(scoped, {
      grantId: grantId.data,
      tenantId: tenantId.data,
      operatorId,
    });

    if (!context) {
      return refuse(
        403,
        "SUPPORT_ACCESS_OVER",
        "This support access is over. Open it again to go on.",
        requestId,
      );
    }

    if (error) {
      return refuse(
        503,
        "UNAVAILABLE",
        "The organization's records couldn't be read.",
        requestId,
      );
    }

    return NextResponse.json({
      tenantId: context.tenantId,
      expiresAt: context.expiresAt,
      rows: data.slice(0, SUPPORT_PAGE_ROWS),
      more: data.length > SUPPORT_PAGE_ROWS,
    });
  },
);
