import { requestScopeHeaders } from "@asym/database/request-scope-headers";
import {
  isSessionCookieName,
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { createClient } from "@asym/database/supabase/server";
import { createServerClient } from "@supabase/ssr";

import type { RequestScope } from "@asym/database/request-scope-headers";

export type RequestSessionClient = Awaited<ReturnType<typeof createClient>>;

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

/**
 * Whether the request carries a Supabase session the request's own client
 * could act as: a bearer token, or the session cookie. A request without one
 * (the test-only E2E bypass identity is one) would reach PostgREST as `anon`.
 */
export function requestCarriesSupabaseSession(request: Request): boolean {
  if (getBearerToken(request)) {
    return true;
  }
  const policy = sessionCookiePolicyForRequest(request);
  if (!policy) {
    return false;
  }
  const cookieHeader = request.headers.get("cookie") ?? "";
  return cookieHeader
    .split(";")
    .some((pair) =>
      isSessionCookieName(policy, pair.split("=", 1)[0]?.trim() ?? ""),
    );
}

/**
 * Supabase client that acts as the request's own session (anon key plus the
 * caller's JWT), so RPCs see `auth.uid()`. Resolves the session the same way
 * `getAuthContext` does: an `Authorization: Bearer` header first, otherwise
 * the request cookies.
 *
 * Its Data API requests carry `scope`, the tenant and assignment the resolver
 * selected for this request (`requestScopeOf` in `@asym/auth/context`), and
 * never the tenant headers the caller sent (plan 5.4; AL-2675).
 */
export async function createRequestSessionClient(
  request: Request,
  scope: RequestScope | null,
): Promise<RequestSessionClient> {
  return (
    createBearerSessionClient(request, scope) ??
    createClient(scope, {}, sessionCookiePolicyForRequest(request))
  );
}

/**
 * The bearer half of `createRequestSessionClient`: a client acting as the
 * request's `Authorization: Bearer` token, or `null` when the request has
 * none. For a handler that keeps a cookie client of its own (the missionary
 * metrics route refreshes its cookies itself), so a bearer request still
 * reads as the credential `getAuthContext` authenticated (council on the
 * joined release, JB13).
 */
export function createBearerSessionClient(
  request: Request,
  scope: RequestScope | null,
): RequestSessionClient | null {
  const bearerToken = getBearerToken(request);
  if (!bearerToken) {
    return null;
  }

  const { url, key } = getSupabasePublicConfig();
  const policy = sessionCookiePolicyForRequest(request);
  if (!url || !key || !policy) {
    throw new Error(
      "Supabase client misconfigured: set NEXT_PUBLIC_SUPABASE_URL and either NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY or NEXT_PUBLIC_SUPABASE_ANON_KEY.",
    );
  }

  return createServerClient(url, key, {
    ...sessionCookieClient(policy, { getAll: () => [] }).options,
    global: {
      headers: {
        ...requestScopeHeaders(scope),
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });
}
