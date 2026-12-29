import { getBearerToken } from "@asym/auth/bearer";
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
import type { Database } from "@asym/database/types";

import type { CommandClient } from "../posts/command-client";

export type RequestSessionClient = Awaited<ReturnType<typeof createClient>>;

const requestSessions = new WeakSet<RequestSessionClient>();

function ofThisRequest(client: RequestSessionClient): RequestSessionClient {
  requestSessions.add(client);

  return client;
}

export function isRequestSessionClient(
  client: RequestSessionClient,
): client is RequestSessionClient & CommandClient {
  return requestSessions.has(client);
}

const refusedRequests = new WeakSet<Request>();
const preserveStatus = new WeakSet<Request>();

export function preserveDataApiErrors(request: Request): void {
  preserveStatus.add(request);
}

export function databaseRefused(request: Request): boolean {
  return refusedRequests.has(request);
}

function notingRefusals(request: Request): typeof fetch {
  return async (input, init) => {
    const answer = await fetch(input, init);

    if (answer.status === 403) {
      refusedRequests.add(request);
    }

    if (
      preserveStatus.has(request) &&
      [401, 403, 404].includes(answer.status) &&
      new URL(input instanceof Request ? input.url : input).pathname.startsWith(
        "/rest/v1/",
      )
    ) {
      answer.body?.cancel().catch(() => undefined);

      return Response.json(
        { message: "Data API request failed" },
        { status: answer.status },
      );
    }

    return answer;
  };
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

  return ofThisRequest(
    createServerClient<Database>(url, key, {
      ...sessionCookieClient(policy, { getAll: () => [] }).options,
      global: {
        fetch: notingRefusals(request),
        headers: {
          ...requestScopeHeaders(scope),
          Authorization: `Bearer ${bearerToken}`,
        },
      },
    }),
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
    ofThisRequest(
      await createClient(
        scope,
        { fetch: notingRefusals(request) },
        sessionCookiePolicyForRequest(request),
      ),
    )
  );
}
