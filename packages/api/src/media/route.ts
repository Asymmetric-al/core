import {
  getAuthContext,
  requestScopeOf,
  requireCapability,
  type AuthenticatedContext,
} from "@asym/auth/context";
import {
  ASSIGNMENT_HEADER,
  ROLE_CLASS_HEADER,
} from "@asym/auth/request-headers";
import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import {
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { captureError } from "@asym/lib/monitoring/sentry";
import { createServerClient, parseCookieHeader } from "@supabase/ssr";
import { unstable_rethrow } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";

import { ApiHttpError } from "../shared/api-http-error";
import {
  createRequestSessionClient,
  type RequestSessionClient,
} from "../shared/request-session-client";
import { isMediaVariantName } from "../storage/media-constants";
import { readMediaVariant } from "../storage/media-store";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PRIVATE_NO_CACHE_HEADERS = {
  "Cache-Control": "private, no-cache",
  "X-Content-Type-Options": "nosniff",
} as const;

function getBearerToken(request: Request): string | null {
  const authorizationHeader = request.headers.get("authorization")?.trim();
  if (!authorizationHeader) {
    return null;
  }
  const [scheme, ...tokenParts] = authorizationHeader.split(" ");
  if (scheme?.toLowerCase() !== "bearer") {
    return null;
  }
  const token = tokenParts.join(" ").trim();
  return token || null;
}

function emptyResponse(status: 401 | 404 | 503): NextResponse {
  return new NextResponse(null, {
    status,
    headers: PRIVATE_NO_CACHE_HEADERS,
  });
}

async function createMediaSessionClient(
  request: Request,
): Promise<RequestSessionClient> {
  try {
    return await createRequestSessionClient(request, null);
  } catch (error) {
    unstable_rethrow(error);
    const { url, key } = getSupabasePublicConfig();
    if (!url || !key) {
      throw new ApiHttpError(503, "Media auth unavailable");
    }
    const requestCookies = parseCookieHeader(
      request.headers.get("cookie") ?? "",
    ).flatMap(({ name, value }) =>
      typeof value === "string" ? [{ name, value }] : [],
    );
    const policy = sessionCookiePolicyForRequest(request);
    if (!policy) {
      throw new ApiHttpError(503, "Media auth unavailable");
    }
    return createServerClient(
      url,
      key,
      sessionCookieClient(policy, { getAll: () => requestCookies }).options,
    ) as unknown as RequestSessionClient;
  }
}

function reportMediaFailure(error: unknown, stage: string): void {
  captureError(
    error instanceof Error ? error : new Error(`media route ${stage} failure`),
    { route: "media", stage },
  );
}

function isAuthServiceFailure(error: unknown): boolean {
  const value = error as { name?: unknown; status?: unknown } | null;
  if (!value) return false;
  if (value.name === "AuthRetryableFetchError") return true;
  return (
    typeof value.status === "number" &&
    (value.status === 0 || value.status >= 500)
  );
}

function parseMediaAccessRow(data: unknown): {
  tenantId: string;
  assignmentId: string;
} | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") {
    return null;
  }
  const tenantId =
    "tenant_id" in row && typeof row.tenant_id === "string"
      ? row.tenant_id
      : null;
  const assignmentId =
    "assignment_id" in row && typeof row.assignment_id === "string"
      ? row.assignment_id
      : null;
  if (!tenantId || !assignmentId) {
    return null;
  }
  return { tenantId, assignmentId };
}

function parseTenantRow(data: unknown): string | null {
  const row = Array.isArray(data) ? data[0] : data;
  return row &&
    typeof row === "object" &&
    "tenant_id" in row &&
    typeof row.tenant_id === "string"
    ? row.tenant_id
    : null;
}

async function serveVariant(
  request: NextRequest,
  auth: AuthenticatedContext,
  assetId: string,
  variant: string | null,
): Promise<NextResponse> {
  try {
    const result = await readMediaVariant(auth, {
      assetId,
      variant,
      ifNoneMatch: request.headers.get("if-none-match"),
    });
    if (result.notModified) {
      return new NextResponse(null, {
        status: 304,
        headers: { ...PRIVATE_NO_CACHE_HEADERS, ETag: result.etag },
      });
    }
    return new NextResponse(result.stream, {
      status: 200,
      headers: {
        ...PRIVATE_NO_CACHE_HEADERS,
        "Content-Type": result.mimeType,
        "Content-Length": String(result.byteSize),
        ETag: result.etag,
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiHttpError && error.status === 404) {
      return emptyResponse(404);
    }
    if (error instanceof ApiHttpError && error.status === 401) {
      return emptyResponse(401);
    }
    throw error;
  }
}

async function serveSignedIn(
  request: NextRequest,
  sessionClient: RequestSessionClient,
  assetId: string,
  variant: string | null,
): Promise<NextResponse> {
  const { data: tenantRows, error: tenantError } = await sessionClient.rpc(
    "resolve_signed_in_media_tenant",
    { p_asset_id: assetId },
  );
  if (tenantError) {
    reportMediaFailure(tenantError, "access");
    return emptyResponse(503);
  }
  const tenantId = parseTenantRow(tenantRows);
  if (!tenantId) {
    return emptyResponse(404);
  }

  const row = Array.isArray(tenantRows) ? tenantRows[0] : tenantRows;
  const reviewer = row?.reviewer_assignment_id;
  const useReviewer =
    typeof reviewer === "string" &&
    request.headers.get(ROLE_CLASS_HEADER) === "staff" &&
    !request.headers.has(ASSIGNMENT_HEADER);
  const authContext = await getAuthContext(request, {
    ...(useReviewer ? { proposedAssignmentId: reviewer } : {}),
    expectedTenantId: tenantId,
    ...(isServeUnderPathsEnabled()
      ? { allowAbsentScopeGeneration: true as const }
      : {}),
  });
  const scope = authContext.isAuthenticated
    ? requestScopeOf(authContext)
    : null;
  if (!scope || scope.tenantId !== tenantId) {
    return emptyResponse(404);
  }

  const scopedClient = await createRequestSessionClient(request, scope);
  const { data: readable, error: accessError } = await scopedClient.rpc(
    "resolve_signed_in_media_access",
    { p_asset_id: assetId },
  );
  if (accessError) {
    reportMediaFailure(accessError, "access");
    return emptyResponse(503);
  }
  if (readable !== true) {
    return emptyResponse(404);
  }
  return serveVariant(
    request,
    authContext as AuthenticatedContext,
    assetId,
    variant,
  );
}

export interface MediaRouteContext {
  params: Promise<{ assetId: string }>;
}

export async function GET(
  request: NextRequest,
  routeContext: MediaRouteContext,
): Promise<NextResponse> {
  void request.headers.get("cookie");

  const bearerToken = getBearerToken(request);
  let sessionClient: RequestSessionClient;
  try {
    sessionClient = await createMediaSessionClient(request);
  } catch (error) {
    unstable_rethrow(error);
    reportMediaFailure(error, "auth-service");
    return emptyResponse(503);
  }

  const {
    data: { user },
    error: userError,
  } = await sessionClient.auth.getUser(bearerToken ?? undefined);

  if (userError && isAuthServiceFailure(userError)) {
    reportMediaFailure(userError, "auth-service");
    return emptyResponse(503);
  }
  if (userError || !user) {
    return emptyResponse(401);
  }

  const { assetId } = await routeContext.params;
  if (!UUID_RE.test(assetId)) {
    return emptyResponse(404);
  }

  const rawVariant = request.nextUrl.searchParams.get("variant");
  if (
    rawVariant !== null &&
    rawVariant !== "" &&
    !isMediaVariantName(rawVariant)
  ) {
    return emptyResponse(404);
  }

  const { data: accessRows, error: accessError } = await sessionClient.rpc(
    "resolve_staff_media_access",
    { p_asset_id: assetId },
  );
  if (accessError) {
    reportMediaFailure(accessError, "access");
    return emptyResponse(503);
  }

  const access = parseMediaAccessRow(accessRows);
  if (!access) {
    return serveSignedIn(request, sessionClient, assetId, rawVariant);
  }

  const authContext = await getAuthContext(request, {
    roleClass: "staff",
    expectedTenantId: access.tenantId,
    proposedAssignmentId: access.assignmentId,
    ...(isServeUnderPathsEnabled()
      ? { allowAbsentScopeGeneration: true as const }
      : {}),
  });

  try {
    requireCapability(authContext, "web_studio.edit");
  } catch {
    return emptyResponse(404);
  }

  if (
    authContext.tenantId !== access.tenantId ||
    authContext.assignment?.assignmentId !== access.assignmentId
  ) {
    return emptyResponse(404);
  }

  return serveVariant(request, authContext, assetId, rawVariant);
}
