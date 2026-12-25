import { AsyncLocalStorage } from "node:async_hooks";
import { getBearerToken } from "@asym/auth/bearer";
import {
  getAuthContext,
  requestScopeOf,
  requireAuth,
  requireCapability,
  requireRoleClass,
  requireTenantAdministrator,
} from "@asym/auth/context";
import type {
  AuthenticatedContext,
  Capability,
  RoleClass,
} from "@asym/auth/context";
import {
  FILE_BYTES_TYPE,
  mutationMediaType,
  requestOrigin,
} from "@asym/auth/request-headers";
import { markRouteRefusal } from "@asym/database/request-scope-headers";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { getAdminClient as defaultAdminClient } from "@asym/database/supabase/admin";
import { createAuditLogger as defaultAuditLogger } from "@asym/lib/audit/logger";
import { NextResponse } from "next/server";

import { orEndedSession } from "./ended-session-answer";
import {
  ApiHttpError,
  errorResponseHeaders,
  reportOperationFailure,
  toApiHttpError,
  toErrorResponse,
} from "./http-errors";
import { isText } from "./json-coerce";
import { isNextPrerenderControlFlowError } from "./prerender-control-flow";
import { confirmPlatformOperator } from "./platform-operator";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "./request-session-client";
import type { RequestSessionClient } from "./request-session-client";
import { FieldPolicyReadError } from "../field-policies/reader";
import { requireFreshProof } from "../identity/require-fresh-proof";

import type { NextRequest } from "next/server";

interface OperationResources {
  readonly createAuditLogger: typeof defaultAuditLogger;
  readonly getAdminClient: typeof defaultAdminClient;
}

function operationResources(defaults: OperationResources) {
  const scope = new AsyncLocalStorage<OperationResources>();
  const current = () => scope.getStore() ?? defaults;

  return {
    runWithOperationResources: <T>(
      resources: OperationResources,
      run: () => T,
    ) => scope.run(resources, run),
    createAuditLogger: (...args: Parameters<typeof defaultAuditLogger>) =>
      current().createAuditLogger(...args),
    getAdminClient: () => current().getAdminClient(),
  };
}

const { createAuditLogger, getAdminClient, runWithOperationResources } =
  operationResources({
    createAuditLogger: defaultAuditLogger,
    getAdminClient: defaultAdminClient,
  });

export { runWithOperationResources };

type AdminSupabaseClient = Exclude<
  ReturnType<typeof getAdminClient>["client"],
  null
>;

export interface OperationRouteContext {
  params?: Promise<Record<string, string | string[] | undefined>>;
}

interface BaseOperationContext {
  auth: AuthenticatedContext;
  audit: ReturnType<typeof createAuditLogger>;
  request: NextRequest;
  requestId: string;
  routeContext?: OperationRouteContext;
  /**
   * Whether the caller is a platform operator whose session passed a second
   * factor: the shared operator check (plan 5.4), run in the database on the
   * caller's own token, at most once per request (AL-2675 WP2c).
   */
  isPlatformOperator: () => Promise<boolean>;
}

export interface OperationContext extends BaseOperationContext {
  sessionClient: RequestSessionClient;
}

export interface PlatformOperationContext extends BaseOperationContext {
  supabaseAdmin: AdminSupabaseClient;
}

/**
 * Who may run the operation (AL-2675). Each option given must pass. A handler
 * names the registry capability its action needs (plan 5.4), the tenant
 * administrator where the plan makes the action theirs, the membership
 * classes it serves, or, for a platform gate, the platform operator.
 */
export interface OperationOptions {
  capability?: Capability;
  freshProof?: true;
  tenantAdministrator?: true;
  roleClasses?: readonly RoleClass[];
  /**
   * A platform gate (WP2c): the caller must pass the shared operator and
   * second-factor check in the database. It replaces the `super_admin` role
   * name, which no membership holds; a handler names no role name.
   */
  platformOperator?: true;
  fileBytes?: true;
}

const NOT_AN_OPERATOR =
  "Forbidden: requires a platform operator whose session passed a second factor";

function isJsonErrorBody(
  body: unknown,
): body is { error: string; requestId?: unknown } {
  return (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "string"
  );
}

/**
 * When the handler returns a non-OK JSON body with `{ error: string }` and no
 * `requestId`, merge `requestId` so clients get a consistent correlation shape.
 * Other JSON shapes pass through unchanged.
 */
async function normalizeHandlerErrorResponse(
  response: NextResponse,
  requestId: string,
): Promise<NextResponse> {
  if (response.ok) {
    return response;
  }

  const contentType = response.headers.get("content-type");

  if (!contentType?.includes("application/json")) {
    return response;
  }

  try {
    const body: unknown = await response.clone().json();

    if (!isJsonErrorBody(body) || isText(body.requestId)) {
      return response;
    }

    const headers = new Headers(response.headers);
    headers.delete("content-length");

    return NextResponse.json(
      { ...body, requestId },
      {
        status: response.status,
        statusText: response.statusText,
        headers: errorResponseHeaders(response.status, headers),
      },
    );
  } catch {
    return response;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const MUTATION_MEDIA_TYPES = new Set([
  "application/json",
  "multipart/form-data",
]);

const MUTATION_TYPE_REFUSAL = "Check the form and try again.";
const MUTATION_TYPE_REFUSAL_CODE = "INVALID_INPUT";
const MUTATION_TYPE_REFUSAL_HEADERS = { "Cache-Control": "no-store" };

function carriesBody(request: NextRequest): boolean {
  if (request.headers.has("transfer-encoding")) {
    return true;
  }

  const length = request.headers.get("content-length");

  return length !== null && length !== "0";
}

function requireMutationAdmission(
  request: NextRequest,
  { fileBytes }: OperationOptions = {},
): void {
  if (SAFE_METHODS.has(request.method)) {
    return;
  }

  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");

  const nonBrowser =
    origin === null &&
    !request.headers.has("cookie") &&
    getBearerToken(request) !== null;

  if (
    (site !== null &&
      site !== "same-origin" &&
      !(site === "none" && nonBrowser)) ||
    (origin !== null && origin !== requestOrigin(request))
  ) {
    throw new ApiHttpError(403, "Mutation origin not accepted.");
  }

  const type = mutationMediaType(request);

  const accepted =
    type === undefined
      ? !carriesBody(request)
      : MUTATION_MEDIA_TYPES.has(type) ||
        (fileBytes === true && type === FILE_BYTES_TYPE);

  if (!accepted) {
    throw new ApiHttpError(
      415,
      MUTATION_TYPE_REFUSAL,
      MUTATION_TYPE_REFUSAL_HEADERS,
      MUTATION_TYPE_REFUSAL_CODE,
    );
  }
}

interface OperationPorts {
  readonly readAuth: typeof getAuthContext;
  readonly captureError?: typeof import("@asym/lib/monitoring/sentry").captureError;
}

const defaultOperationPorts: OperationPorts = { readAuth: getAuthContext };

function authenticatedOperation<
  RouteContext extends OperationRouteContext = OperationRouteContext,
>(
  handler: (
    ctx: BaseOperationContext,
    routeContext?: RouteContext,
  ) => Promise<NextResponse>,
  options?: OperationOptions,
  ports: OperationPorts = defaultOperationPorts,
): (
  request: NextRequest,
  routeContext?: RouteContext,
) => Promise<NextResponse> {
  return async function operationHandler(
    request: NextRequest,
    routeContext?: RouteContext,
  ) {
    const requestId = crypto.randomUUID();

    const settled = async (response: NextResponse) =>
      markRouteRefusal(
        await normalizeHandlerErrorResponse(
          await orEndedSession(request, response),
          requestId,
        ),
      );

    try {
      // With `cacheComponents`, GET Route Handlers can enter the same prerender model
      // as pages. Touching the incoming request opts the handler out of static
      // prerender *before* `next/headers` `cookies()` runs (see Next.js Route Handlers
      // + Cache Components docs: request headers/url stop prerendering).
      void request.headers.get("cookie");

      const { readAuth } = ports;
      const authContext = await readAuth(request);
      requireAuth(authContext);
      requireMutationAdmission(request, options);

      if (options?.roleClasses) {
        requireRoleClass(authContext, options.roleClasses);
      }

      if (options?.capability) {
        requireCapability(authContext, options.capability);
      }

      if (options?.tenantAdministrator) {
        requireTenantAdministrator(authContext);
      }

      let operatorCheck: Promise<boolean> | null = null;

      const isPlatformOperator = () =>
        (operatorCheck ??= confirmPlatformOperator({
          request,
          userId: authContext.userId,
          scope: requestScopeOf(authContext),
        }));

      if (options?.platformOperator && !(await isPlatformOperator())) {
        throw new Error(NOT_AN_OPERATOR);
      }

      const auth = authContext;
      const audit = createAuditLogger(auth, request);

      const response = await handler(
        {
          auth,
          audit,
          request,
          requestId,
          routeContext,
          isPlatformOperator,
        },
        routeContext,
      );

      return await settled(response);
    } catch (error) {
      /**
       * Next.js Cache Components may prerender GET Route Handlers. Control-flow errors
       * (bail out / resume at request time) must propagate — never map them to JSON 500s.
       */
      if (isNextPrerenderControlFlowError(error)) {
        throw error;
      }

      const normalized = toApiHttpError(error, "Internal error");

      if (normalized.status >= 500 || error instanceof FieldPolicyReadError) {
        await reportOperationFailure(
          "withOperation",
          error,
          requestId,
          normalized.status,
          ports.captureError,
        );
      }

      return await settled(toErrorResponse(error, "Internal error", requestId));
    }
  };
}

type OperationHandler<Context, RouteContext extends OperationRouteContext> = (
  ctx: Context,
  routeContext?: RouteContext,
) => Promise<NextResponse>;

type CallerSession =
  | { readonly refusal: NextResponse }
  | {
      readonly refusal?: undefined;
      readonly sessionClient: RequestSessionClient;
    };

async function openCallerSession(
  context: BaseOperationContext,
  options: OperationOptions | undefined,
): Promise<CallerSession> {
  const scope = requestScopeOf(context.auth);

  if (!scope) {
    return {
      refusal: NextResponse.json(
        { error: "Active assignment required" },
        { status: 403, headers: SESSION_CACHE_HEADERS },
      ),
    };
  }

  if (!requestCarriesSupabaseSession(context.request)) {
    return {
      refusal: NextResponse.json(
        {
          error: "A Supabase session is required.",
          code: "SESSION_REQUIRED",
        },
        { status: 401, headers: SESSION_CACHE_HEADERS },
      ),
    };
  }

  const sessionClient = await createRequestSessionClient(
    context.request,
    scope,
  );

  if (options?.freshProof) {
    const refusal = await requireFreshProof(
      context.request,
      context.auth,
      sessionClient,
    );

    if (refusal) {
      return { refusal };
    }
  }

  return { sessionClient };
}

export function withOperation<
  RouteContext extends OperationRouteContext = OperationRouteContext,
>(
  handler: OperationHandler<OperationContext, RouteContext>,
  options?: OperationOptions,
  ports?: OperationPorts,
) {
  return authenticatedOperation<RouteContext>(
    async (context, routeContext) => {
      const session = await openCallerSession(context, options);

      if (session.refusal) {
        return session.refusal;
      }

      return await handler(
        { ...context, sessionClient: session.sessionClient },
        routeContext,
      );
    },
    options,
    ports,
  );
}

export function withPlatformOperation<
  RouteContext extends OperationRouteContext = OperationRouteContext,
>(
  handler: OperationHandler<PlatformOperationContext, RouteContext>,
  options?: OperationOptions,
  ports?: OperationPorts,
) {
  return authenticatedOperation<RouteContext>(
    async (context, routeContext) => {
      if (options?.freshProof) {
        const { refusal } = await openCallerSession(context, options);

        if (refusal) {
          return refusal;
        }
      }

      const { client: supabaseAdmin, error } = getAdminClient();

      if (!supabaseAdmin) {
        return NextResponse.json({ error }, { status: 503 });
      }

      return await handler({ ...context, supabaseAdmin }, routeContext);
    },
    options,
    ports,
  );
}
