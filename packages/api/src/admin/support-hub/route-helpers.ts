import {
  authRefusal,
  hasContextCapability,
  requestScopeOf,
  isTenantAdministrator,
} from "@asym/auth/context";
import { markRouteRefusal } from "@asym/database/request-scope-headers";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { ZodError, z } from "zod";
import type { ZodType } from "zod";

import { supportRouteServices } from "./route-services";
import { SupportCannedResponseError } from "./canned-response-error";
import { matchSupportAgentId, SupportHubForbiddenError } from "./ownership";
import { SupportConflictError } from "./conflict";
import { SupportReplyRefusalError } from "./reply-refusal";
import { runWithSupportHubRequestContext } from "./request-context";
import { orEndedSession } from "../../shared/ended-session-answer";
import {
  ApiHttpError,
  ensureJsonBody,
  respondToSessionOutage,
  toErrorResponse,
} from "../../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";

import type { RequestScope } from "@asym/database/request-scope-headers";
import type { JsonObject } from "@asym/database/types";

export type SupportHubContext = {
  tenantId: string;
  userId: string;
  userEmail: string | null;
  /** Support admins manage every agent’s preferences and saved views. */
  canManageAll: boolean;
};

type AuthResult =
  | { ok: true; context: SupportHubContext; scope: RequestScope | null }
  | { ok: false; response: Response };

type JsonResult<T> = { ok: true; body: T } | { ok: false; response: Response };

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPgCodedError(value: unknown): value is { code: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string"
  );
}

/**
 * Auth gate for every Support Hub route handler. Mirrors
 * `requireMemberCareAccess()` from `@asym/api/admin/member-care/route-helpers`
 * so the access-control posture stays identical to the rest of Mission
 * Control's admin surface.
 *
 * Any staff member works the Support Hub (plan 5.4: a live staff membership
 * of any sub-role), which the registry expresses as `admin.dashboard.access`.
 * The tenant administrator manages every agent's preferences and views
 * (AL-2675).
 */
export async function requireSupportHubAccess(
  request?: Request,
): Promise<AuthResult> {
  const auth = await supportRouteServices()
    .readAuth(request)
    .catch(respondToSessionOutage);

  if (auth instanceof Response) {
    return { ok: false, response: auth };
  }

  if (!auth.isAuthenticated || !auth.userId || !auth.tenantId) {
    return { ok: false, response: toErrorResponse(authRefusal(auth)) };
  }

  if (!hasContextCapability(auth, "admin.dashboard.access")) {
    return {
      ok: false,
      response: Response.json({ error: "Forbidden" }, { status: 403 }),
    };
  }

  return {
    ok: true,
    scope: requestScopeOf(auth),
    context: {
      tenantId: auth.tenantId,
      userId: auth.userId,
      userEmail: auth.email,
      canManageAll: isTenantAdministrator(auth),
    },
  };
}

/**
 * Runs the handler after `requireSupportHubAccess()` succeeds, binding the
 * authenticated tenant that the adapter scopes every read and write to.
 */
export async function withSupportHubAccess(
  request: Request,
  handler: (context: SupportHubContext) => Promise<Response>,
): Promise<Response> {
  const auth = await requireSupportHubAccess(request);

  if (!auth.ok) {
    return markRouteRefusal(auth.response);
  }

  if (!auth.scope) {
    return markRouteRefusal(
      Response.json(
        { error: "Active assignment required" },
        { status: 403, headers: SESSION_CACHE_HEADERS },
      ),
    );
  }

  if (!requestCarriesSupabaseSession(request)) {
    return markRouteRefusal(
      Response.json(
        { error: "A Supabase session is required.", code: "SESSION_REQUIRED" },
        { status: 401, headers: SESSION_CACHE_HEADERS },
      ),
    );
  }

  const sessionClient = await createRequestSessionClient(request, auth.scope);

  const response = await runWithSupportHubRequestContext(
    { tenantId: auth.context.tenantId, sessionClient },
    () => handler(auth.context),
  );

  return markRouteRefusal(await orEndedSession(request, response));
}

export async function resolveCurrentSupportAgentId(
  context: SupportHubContext,
): Promise<string | null> {
  return matchSupportAgentId(
    await supportRouteServices().adapter.agents.list(),
    context,
  );
}

export async function readJsonBody<T>(
  request: Request,
  schema: ZodType<T>,
  limit?: { maxBytes: number },
): Promise<JsonResult<T>>;
export async function readJsonBody(
  request: Request,
): Promise<JsonResult<JsonObject>>;
export async function readJsonBody<T>(
  request: Request,
  schema?: ZodType<T>,
  limit?: { maxBytes: number },
): Promise<JsonResult<T | JsonObject>> {
  try {
    const body: unknown = await ensureJsonBody(request, limit);

    if (!isJsonObject(body)) {
      return {
        ok: false,
        response: Response.json(
          { error: "JSON body must be an object." },
          { status: 400 },
        ),
      };
    }

    if (schema) {
      const parsed = schema.safeParse(body);

      if (!parsed.success) {
        return {
          ok: false,
          response: Response.json(
            {
              error: "Invalid request payload.",
              details: z.flattenError(parsed.error),
            },
            { status: 422 },
          ),
        };
      }

      return { ok: true, body: parsed.data };
    }

    return { ok: true, body };
  } catch (error) {
    // The shared reader refuses a body that is not JSON (fix check G1).
    if (
      error instanceof ApiHttpError &&
      (error.status === 415 || error.status === 413)
    ) {
      return {
        ok: false,
        response: Response.json(
          { error: error.message },
          { status: error.status },
        ),
      };
    }

    return {
      ok: false,
      response: Response.json({ error: "Invalid JSON body." }, { status: 400 }),
    };
  }
}

export function toApiErrorResponse(
  cause: unknown,
  fallbackMessage: string,
  status = 500,
): Response {
  if (cause instanceof SupportCannedResponseError) {
    return Response.json({ error: cause.message }, { status: cause.status });
  }

  if (
    cause instanceof SupportReplyRefusalError ||
    cause instanceof SupportConflictError
  ) {
    return Response.json(
      { error: cause.message, code: cause.code },
      { status: 409 },
    );
  }

  if (cause instanceof SupportHubForbiddenError) {
    return Response.json({ error: cause.message }, { status: 403 });
  }

  if (cause instanceof ZodError) {
    return Response.json(
      { error: "Invalid request payload.", details: z.flattenError(cause) },
      { status: 422 },
    );
  }

  if (
    cause instanceof Error &&
    cause.message === "SUPPORT_HUB_TENANT_MISMATCH"
  ) {
    return Response.json(
      {
        error:
          "Support Hub is not available for this workspace in the current preview.",
      },
      { status: 403 },
    );
  }

  const pgCode = isPgCodedError(cause) ? cause.code : null;

  if (pgCode === "42501") {
    return Response.json({ error: "Forbidden." }, { status: 403 });
  }

  if (pgCode === "P0002") {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  if (pgCode === "22023") {
    return Response.json(
      { error: "Invalid request payload." },
      { status: 422 },
    );
  }

  return Response.json({ error: fallbackMessage }, { status });
}
