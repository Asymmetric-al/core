import { STAFF_DEADLINES_HEADER } from "@asym/database/session-activity";
import {
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import {
  PATHNAME_HEADER,
  ROLE_CLASS_HEADER,
  setVerifiedNameHeaders,
  stripTrustedProxyHeaders,
} from "./request-headers";
import type { VerifiedNameFacts } from "./request-headers";
import {
  WEB_STUDIO_CHOOSER_PATH,
  WEB_STUDIO_ENTRY_ASSIGNMENT_PARAM,
  WEB_STUDIO_ENTRY_ROLE_PARAM,
  WEB_STUDIO_ENTRY_TENANT_PARAM,
  WEB_STUDIO_FROM_PARAM,
  WEB_STUDIO_REFUSED_PARAM,
} from "./web-studio";
import type { Database } from "@asym/database/types";
import type { WebStudioDecision } from "./web-studio";

export async function refreshWebStudioApiSession(
  request: NextRequest,
  pathname: string,
  roleClass: string | null,
  name: VerifiedNameFacts = {},
): Promise<NextResponse> {
  const requestHeaders = new Headers(request.headers);
  stripTrustedProxyHeaders(requestHeaders, { keepApiScopeClaims: true });
  requestHeaders.set(PATHNAME_HEADER, pathname);

  if (roleClass) {
    requestHeaders.set(ROLE_CLASS_HEADER, roleClass);
  } else {
    requestHeaders.delete(ROLE_CLASS_HEADER);
  }

  requestHeaders.delete(STAFF_DEADLINES_HEADER);
  setVerifiedNameHeaders(requestHeaders, name);

  let response = NextResponse.next({ request: { headers: requestHeaders } });
  const refreshHeaders = new Headers();
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return response;
  }

  const policy = sessionCookiePolicyForRequest(request, { url });

  if (!policy) {
    return response;
  }

  const session = sessionCookieClient(policy, {
    getAll() {
      return request.cookies.getAll();
    },
    setAll(cookiesToSet, cacheHeaders) {
      cookiesToSet.forEach(({ name: cookieName, value }) => {
        request.cookies.set(cookieName, value);
      });
      const cookieHeader = request.headers.get("cookie");

      if (cookieHeader === null) {
        requestHeaders.delete("cookie");
      } else {
        requestHeaders.set("cookie", cookieHeader);
      }

      const previousCookies = response.cookies.getAll();
      response = NextResponse.next({ request: { headers: requestHeaders } });
      previousCookies.forEach((cookie) => {
        response.cookies.set(cookie);
      });
      cookiesToSet.forEach(({ name: cookieName, value, options }) => {
        response.cookies.set(cookieName, value, options);
      });
      Object.entries(cacheHeaders).forEach(([headerName, value]) => {
        refreshHeaders.set(headerName, value);
      });
      refreshHeaders.forEach((value, headerName) => {
        response.headers.set(headerName, value);
      });
    },
  });

  const supabase = createServerClient<Database>(url, key, session.options);
  await supabase.auth.getUser();
  await session.settle();

  return response;
}

export function webStudioChooserUrl(
  request: NextRequest,
  next: string,
  from?: string | null,
  refused = false,
): URL {
  const base = request.nextUrl.basePath || "";

  const url = new URL(
    `${base}${WEB_STUDIO_CHOOSER_PATH}`,
    request.nextUrl.origin,
  );

  url.searchParams.set("next", next);

  if (refused) {
    url.searchParams.set(WEB_STUDIO_REFUSED_PARAM, "1");
  }

  if (from) {
    url.searchParams.set(WEB_STUDIO_FROM_PARAM, from);
  }

  return url;
}

const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function nameEntryRedirect(
  request: NextRequest,
  pathname: string,
  decision: WebStudioDecision,
  search: URLSearchParams,
): URL | null {
  if (!search.has(WEB_STUDIO_ENTRY_ROLE_PARAM)) {
    return null;
  }

  if (decision.kind === "refuse") {
    return null;
  }

  const roles = search.getAll(WEB_STUDIO_ENTRY_ROLE_PARAM);
  search.delete(WEB_STUDIO_ENTRY_ROLE_PARAM);
  const query = search.toString();
  const address = query ? `${pathname}?${query}` : pathname;

  if (
    roles.length === 1 &&
    decision.kind === "allow" &&
    decision.assignment.staffRole === roles[0]
  ) {
    const base = request.nextUrl.basePath || "";

    return new URL(`${base}${address}`, request.nextUrl.origin);
  }

  return webStudioChooserUrl(
    request,
    address,
    null,
    decision.kind === "choose" && decision.refused === true,
  );
}

export function webStudioEntryRedirect(
  request: NextRequest,
  pathname: string,
  decision: WebStudioDecision,
  nameTenantId?: string,
): URL | null {
  const search = new URLSearchParams(request.nextUrl.search);

  if (nameTenantId !== undefined) {
    return nameEntryRedirect(request, pathname, decision, search);
  }

  if (
    !search.has(WEB_STUDIO_ENTRY_TENANT_PARAM) &&
    !search.has(WEB_STUDIO_ENTRY_ASSIGNMENT_PARAM)
  ) {
    return null;
  }

  if (decision.kind === "refuse") {
    return null;
  }

  const tenantId = search.get(WEB_STUDIO_ENTRY_TENANT_PARAM) ?? "";
  const assignmentId = search.get(WEB_STUDIO_ENTRY_ASSIGNMENT_PARAM) ?? "";
  search.delete(WEB_STUDIO_ENTRY_TENANT_PARAM);
  search.delete(WEB_STUDIO_ENTRY_ASSIGNMENT_PARAM);
  const query = search.toString();
  const address = query ? `${pathname}?${query}` : pathname;

  if (
    decision.kind === "allow" &&
    decision.assignment.tenantId === tenantId &&
    decision.assignment.assignmentId === assignmentId
  ) {
    const base = request.nextUrl.basePath || "";

    return new URL(`${base}${address}`, request.nextUrl.origin);
  }

  return webStudioChooserUrl(
    request,
    address,
    CANONICAL_ID.test(tenantId) &&
      (nameTenantId === undefined || tenantId === nameTenantId)
      ? tenantId
      : null,
    decision.kind === "choose" && decision.refused === true,
  );
}
