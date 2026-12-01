import { getAuthContext, requestScopeOf } from "@asym/auth/context";
import { createClient } from "@asym/database/supabase/server";

import { noStoreJson, providerUnavailable } from "./sign-in-answers";
import { createRequestSessionClient } from "../shared/request-session-client";

import type { User } from "@supabase/supabase-js";

async function readProfile(request: Request, user: User): Promise<unknown> {
  try {
    const context = await getAuthContext(request);
    if (!context.isAuthenticated || context.userId !== user.id) return null;
    const client = await createRequestSessionClient(
      request,
      requestScopeOf(context),
    );
    const { data, error } = await client
      .from("profiles")
      .select("*")
      .eq("user_id", user.id)
      .maybeSingle();
    return error ? null : (data ?? null);
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const withProfile = new URL(request.url).searchParams.get("profile") === "1";
  try {
    const supabase = await createClient(null);
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (error && error.name !== "AuthSessionMissingError") {
      const body = withProfile ? { user: null, profile: null } : { user: null };
      return providerUnavailable(error)
        ? noStoreJson(body, 503)
        : noStoreJson(body);
    }
    if (!withProfile) return noStoreJson({ user: user ?? null });
    return noStoreJson({
      user: user ?? null,
      profile: user ? await readProfile(request, user) : null,
    });
  } catch {
    return noStoreJson(
      withProfile ? { user: null, profile: null } : { user: null },
      503,
    );
  }
}
