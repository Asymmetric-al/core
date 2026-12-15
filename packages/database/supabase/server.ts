import { createServerClient } from "@supabase/ssr";
import { createClient as createSessionlessClient } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";

import { requestScopeHeaders } from "../request-scope-headers";
import type { RequestScope } from "../request-scope-headers";
import {
  sessionCookieClient,
  sessionCookiePolicyForHeaders,
  sessionSignalOfCookies,
} from "../session-cookie";
import type { SessionCookiePolicy } from "../session-cookie";
import { getSupabasePublicConfig } from "./config";

import type { Database } from "../types/supabase.generated";
import type {
  SupabaseClient,
  SupabaseClientOptions,
} from "@supabase/supabase-js";

export type { RequestScope } from "../request-scope-headers";

export type ServerSupabaseClient = SupabaseClient<Database>;

export async function requestSessionCookiePolicy(): Promise<SessionCookiePolicy | null> {
  return sessionCookiePolicyForHeaders(await headers());
}

/**
 * Create a Supabase server client bound to the current request cookie store.
 *
 * `scope` is what the request acts under: the tenant and the membership row
 * the resolver selected (`requestScopeOf` in `@asym/auth/context`), never a
 * header the caller sent. Its Data API requests carry both as the
 * `x-asym-tenant` and `x-asym-assignment` headers (plan 5.4; AL-2675). The
 * database already reads `x-asym-assignment` through
 * `tenant_guard.request_assignment_id()`, in the human command lane and in
 * `authz.caller_assignment` (the member directory), which accept only a live
 * membership the caller holds. The rest of the database reads them from the
 * second release of WP2b, after which a read on the caller's token that names
 * no tenant returns nothing, so `null` is only for a client that reads no
 * tenant table: sign-in, the callback, recovery and the health probe.
 *
 * Cookie/session implication: Supabase may refresh auth cookies while handling
 * server-side auth APIs. The `setAll` bridge ensures those cookies are written
 * through when mutation is allowed in the execution context.
 *
 * `cookiePolicy` names and marks the session cookie; a caller holding the
 * request passes the one read from it, and otherwise it is read from the
 * request's headers.
 */
export async function createClient(
  scope: RequestScope | null,
  transport: { fetch?: typeof fetch } = {},
  cookiePolicy?: SessionCookiePolicy | null,
) {
  const cookieStore = await cookies();
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    throw new Error(
      "Supabase client misconfigured: set NEXT_PUBLIC_SUPABASE_URL and either NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY or NEXT_PUBLIC_SUPABASE_ANON_KEY.",
    );
  }

  const policy =
    cookiePolicy === undefined
      ? await requestSessionCookiePolicy()
      : cookiePolicy;

  if (!policy) {
    throw new Error(
      "Supabase client misconfigured: NEXT_PUBLIC_SUPABASE_URL names no project.",
    );
  }

  const session = sessionCookieClient(policy, {
    getAll: () => cookieStore.getAll(),
    setAll(cookiesToSet) {
      try {
        for (const { name, value, options } of cookiesToSet) {
          cookieStore.set(name, value, options);
        }
      } catch {
        // The `setAll` method was called from a Server Component.
        // This can be ignored if proxy/middleware refreshes sessions.
      }
    },
  });

  const global: NonNullable<SupabaseClientOptions<"public">["global"]> = {
    headers: requestScopeHeaders(scope),
  };

  if (transport.fetch !== undefined) {
    global.fetch = transport.fetch;
  }

  return createServerClient<Database>(url, key, {
    ...session.options,
    global,
  });
}

export async function readSessionSignal(): Promise<string | null> {
  const policy = await requestSessionCookiePolicy();

  if (!policy) {
    return null;
  }

  return await sessionSignalOfCookies(policy, (await cookies()).getAll());
}

export function createAnonymousClient(
  transport: { fetch?: typeof fetch } = {},
) {
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return null;
  }

  const options: SupabaseClientOptions<"public"> = {
    auth: { autoRefreshToken: false, persistSession: false },
  };

  if (transport.fetch !== undefined) {
    options.global = { fetch: transport.fetch };
  }

  return createSessionlessClient<Database>(url, key, options);
}
