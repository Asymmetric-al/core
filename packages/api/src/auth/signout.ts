import {
  getE2EAuthCookieNameForRequest,
  isE2EAuthBypassEnabled,
} from "@asym/auth";
import { markSharedOriginSessionChange } from "@asym/auth/clipboard-reset";
import { requestOrigin } from "@asym/auth/request-headers";
import { clearedWebStudioCookie } from "@asym/auth/web-studio";
import { isServeUnderPathsEnabled } from "@asym/database/document-reload";
import {
  SESSION_CACHE_HEADERS,
  isSessionCookieName,
  preReleaseSessionPolicy,
  sessionCookieClears,
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import type { SessionCookiePolicy } from "@asym/database/session-cookie";
import { sessionEndCookies } from "@asym/database/session-end";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";

import { refuseUnlessCoreName } from "./core-name-only";

type PendingCookie = {
  name: string;
  value: string;
  options?: {
    domain?: string;
    expires?: Date;
    httpOnly?: boolean;
    maxAge?: number;
    path?: string;
    sameSite?: "lax" | "strict" | "none" | boolean;
    secure?: boolean;
  };
};

const LEGACY_E2E_AUTH_COOKIE_NAME = "asym_e2e_auth";

type CurrentSessionSignOutClient = {
  auth: {
    signOut: (options: {
      scope: "local";
    }) => Promise<{ error: { message?: string } | null }>;
  };
};

export function signOutCurrentSession(supabase: CurrentSessionSignOutClient) {
  return supabase.auth.signOut({ scope: "local" });
}

function normalizeCookieOptions(
  options: NonNullable<PendingCookie["options"]>,
) {
  const { sameSite, ...rest } = options;

  if (sameSite === true || sameSite === false || sameSite === undefined) {
    return rest;
  }

  return { ...rest, sameSite };
}

function decodedValue(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseCookieHeader(cookieHeader: string | null) {
  if (!cookieHeader) {
    return [];
  }

  return cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf("=");

      if (idx === -1) {
        return { name: pair, value: "" };
      }

      return {
        name: pair.slice(0, idx),
        value: decodedValue(pair.slice(idx + 1)),
      };
    });
}

async function revokePreReleaseSession(
  request: Request,
  policy: SessionCookiePolicy | null,
  url: string,
  key: string,
) {
  const preRelease = policy ? preReleaseSessionPolicy(policy) : null;

  if (!preRelease) {
    return;
  }

  const cookies = parseCookieHeader(request.headers.get("cookie"));

  if (!cookies.some(({ name }) => isSessionCookieName(preRelease, name))) {
    return;
  }

  const session = sessionCookieClient(preRelease, { getAll: () => cookies });

  try {
    const { error } = await signOutCurrentSession(
      createServerClient<Database>(url, key, session.options),
    );

    if (error) {
      console.error("[auth] pre_release_session_revoke_failed");
    }
  } catch {
    console.error("[auth] pre_release_session_revoke_failed");
  }
}

function createAuthClient(request: Request) {
  const pendingCookies: PendingCookie[] = [];
  const pendingHeaders = new Headers();
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return { supabase: null, settle: null, pendingCookies, pendingHeaders };
  }

  const policy = sessionCookiePolicyForRequest(request);

  if (!policy) {
    return { supabase: null, settle: null, pendingCookies, pendingHeaders };
  }

  const revokePreRelease = () =>
    revokePreReleaseSession(request, policy, url, key);

  const requestCookies = parseCookieHeader(request.headers.get("cookie"));

  const currentCookies = () => {
    const jar = new Map(requestCookies.map((c) => [c.name, c.value]));

    for (const cookie of pendingCookies) {
      if (!cookie.value || cookie.options?.maxAge === 0) {
        jar.delete(cookie.name);
      } else {
        jar.set(cookie.name, cookie.value);
      }
    }

    return [...jar].map(([name, value]) => ({ name, value }));
  };

  const session = sessionCookieClient(policy, {
    getAll: currentCookies,
    setAll(cookiesToSet, cacheHeaders) {
      Object.entries(cacheHeaders).forEach(([name, value]) => {
        pendingHeaders.set(name, value);
      });
      cookiesToSet.forEach((cookie) => {
        pendingCookies.push({
          name: cookie.name,
          value: cookie.value,
          options: cookie.options,
        });
      });
    },
  });

  const supabase = createServerClient<Database>(url, key, session.options);

  return {
    supabase,
    settle: session.settle,
    revokePreRelease,
    pendingCookies,
    pendingHeaders,
  };
}

function parseOrigin(value: string | null) {
  if (!value) {
    return null;
  }

  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isEquivalentLoopbackOrigin(
  expectedOrigin: string,
  headerOrigin: string | null,
) {
  if (!headerOrigin) {
    return false;
  }

  try {
    const requestUrl = new URL(expectedOrigin);
    const headerUrl = new URL(headerOrigin);

    return (
      requestUrl.protocol === headerUrl.protocol &&
      requestUrl.port === headerUrl.port &&
      LOOPBACK_HOSTS.has(requestUrl.hostname) &&
      LOOPBACK_HOSTS.has(headerUrl.hostname)
    );
  } catch {
    return false;
  }
}

function isAllowedSignoutRequest(request: Request) {
  const expectedOrigin = requestOrigin(request);

  if (!expectedOrigin) {
    return false;
  }

  const rawOrigin = request.headers.get("origin");

  if (rawOrigin !== null) {
    const originHeader = parseOrigin(rawOrigin);

    return (
      originHeader !== null &&
      rawOrigin === originHeader &&
      (rawOrigin === expectedOrigin ||
        isEquivalentLoopbackOrigin(expectedOrigin, rawOrigin))
    );
  }

  const rawReferer = request.headers.get("referer");

  if (rawReferer !== null) {
    const refererHeader = parseOrigin(rawReferer);

    return (
      refererHeader !== null &&
      (refererHeader === expectedOrigin ||
        isEquivalentLoopbackOrigin(expectedOrigin, refererHeader))
    );
  }

  return (
    request.headers.get("sec-fetch-site")?.trim().toLowerCase() ===
    "same-origin"
  );
}

function clearSharedWebStudioCookieWhenUnderPaths(response: NextResponse) {
  if (!isServeUnderPathsEnabled()) {
    return;
  }

  response.cookies.set(
    clearedWebStudioCookie({ secure: process.env.NODE_ENV === "production" }),
  );
}

function noStoreJson<TBody>(body: TBody, init?: ResponseInit) {
  const response = NextResponse.json(body, init);

  for (const [name, value] of Object.entries(SESSION_CACHE_HEADERS)) {
    response.headers.set(name, value);
  }

  return response;
}

function clearSessionCookies(request: Request, response: NextResponse) {
  const policy = sessionCookiePolicyForRequest(request);

  if (!policy) {
    return;
  }

  const present = parseCookieHeader(request.headers.get("cookie"));

  for (const { name, value, options } of sessionCookieClears(policy, present)) {
    response.cookies.set(name, value, options);
  }
}

async function recordSignOut(request: Request, response: NextResponse) {
  const policy = sessionCookiePolicyForRequest(request);

  if (!policy) {
    return;
  }

  const present = parseCookieHeader(request.headers.get("cookie"));

  for (const { name, value, options } of await sessionEndCookies(
    policy,
    "signed_out",
    present,
  )) {
    response.cookies.set(name, value, options);
  }
}

export async function endBrowserSession(
  request: Request,
  answer: (headers: Headers) => NextResponse,
): Promise<NextResponse | "unconfigured" | "failed"> {
  if (isE2EAuthBypassEnabled()) {
    const response = answer(new Headers());
    await recordSignOut(request, response);
    // The legacy cookie and this app's own (`E2E_AUTH_COOKIE_NAMES`), which
    // the E2E sign-in and Demo Access set and the proxy reads first. The
    // other apps' cookies share the host and keep their own sessions.
    const appCookie = getE2EAuthCookieNameForRequest(request);

    for (const name of new Set([LEGACY_E2E_AUTH_COOKIE_NAME, appCookie])) {
      if (!name) {
        continue;
      }

      response.cookies.set(name, "", {
        httpOnly: true,
        maxAge: 0,
        path: "/",
        sameSite: "lax",
      });
    }

    clearSessionCookies(request, response);
    clearSharedWebStudioCookieWhenUnderPaths(response);

    return markSharedOriginSessionChange(response);
  }

  const { supabase, settle, revokePreRelease, pendingCookies, pendingHeaders } =
    createAuthClient(request);

  if (!supabase) {
    return "unconfigured";
  }

  const { error } = await signOutCurrentSession(supabase);

  if (error) {
    return "failed";
  }

  await revokePreRelease();
  await settle();
  const response = answer(pendingHeaders);
  await recordSignOut(request, response);
  pendingCookies.forEach((cookie) => {
    response.cookies.set(
      cookie.name,
      cookie.value,
      cookie.options ? normalizeCookieOptions(cookie.options) : undefined,
    );
  });
  clearSharedWebStudioCookieWhenUnderPaths(response);

  return markSharedOriginSessionChange(response);
}

/**
 * Signs the user out server-side so Supabase auth cookies are cleared.
 */
export async function POST(request: Request) {
  const refusal = refuseUnlessCoreName(request);

  if (refusal) {
    return refusal;
  }

  if (!isAllowedSignoutRequest(request)) {
    return noStoreJson(
      { ok: false, error: "Invalid sign-out request origin." },
      { status: 403 },
    );
  }

  const ended = await endBrowserSession(request, (headers) =>
    noStoreJson({ ok: true }, { headers }),
  );

  if (ended === "unconfigured") {
    return noStoreJson(
      { ok: false, error: "Supabase auth is not configured." },
      { status: 503 },
    );
  }

  if (ended === "failed") {
    return noStoreJson(
      { ok: false, error: "Unable to sign out." },
      { status: 500 },
    );
  }

  return ended;
}
