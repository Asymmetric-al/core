import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import {
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "../session-cookie";
import { getSupabasePublicConfig } from "./config";

import type { Database } from "../types/supabase.generated";

/**
 * @deprecated This helper is legacy-only.
 *
 * Auth protection, redirect decisions, and path/subdomain routing must live in:
 * - app-level `proxy.ts` for app-specific rewrites/normalization
 * - `@asym/auth/middleware` (`createAuthMiddleware`) for shared auth gating
 *
 * Keep this function cookie-refresh only to avoid creating a second auth source
 * of truth.
 */
export async function updateSession(request: NextRequest) {
  const { url, key } = getSupabasePublicConfig();
  const policy = sessionCookiePolicyForRequest(request, { url });

  if (!url || !key || !policy) {
    return NextResponse.next({ request });
  }

  let supabaseResponse = NextResponse.next({ request });
  const refreshHeaders = new Headers();

  const session = sessionCookieClient(policy, {
    getAll() {
      return request.cookies.getAll();
    },
    setAll(cookiesToSet, cacheHeaders) {
      try {
        cookiesToSet.forEach(({ name, value }) => {
          request.cookies.set(name, value);
        });
        Object.entries(cacheHeaders).forEach(([name, value]) => {
          refreshHeaders.set(name, value);
        });
        const previousCookies = supabaseResponse.cookies.getAll();
        supabaseResponse = NextResponse.next({ request });
        previousCookies.forEach((cookie) => {
          supabaseResponse.cookies.set(cookie);
        });
        cookiesToSet.forEach(({ name, value, options }) => {
          supabaseResponse.cookies.set(name, value, options);
        });
        refreshHeaders.forEach((value, name) => {
          supabaseResponse.headers.set(name, value);
        });
      } catch {}
    },
  });

  const supabase = createServerClient<Database>(url, key, session.options);

  await supabase.auth.getSession();
  await session.settle();

  return supabaseResponse;
}
