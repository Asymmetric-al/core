import { sessionProfileOf, sessionUserOf } from "@asym/auth/session-profile";
import type { SessionProfile } from "@asym/auth/session-profile";
import { createClient } from "@asym/database/supabase/server";

import { refuseUnlessCoreName } from "./core-name-only";
import { noStoreJson, providerUnavailable } from "./sign-in-answers";

import type { User } from "@supabase/supabase-js";

type SessionClient = Awaited<ReturnType<typeof createClient>>;

async function readProfile(
  supabase: SessionClient,
  user: User,
): Promise<SessionProfile | null> {
  try {
    const { data, error } = await supabase
      .from("profiles")
      .select(
        "id, user_id, email, first_name, last_name, display_name, avatar_url",
      )
      .eq("user_id", user.id)
      .maybeSingle();

    return error ? null : sessionProfileOf(data);
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const refusal = refuseUnlessCoreName(request);

  if (refusal) {
    return refusal;
  }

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

    if (!withProfile) {
      return noStoreJson({ user: sessionUserOf(user) });
    }

    return noStoreJson({
      user: sessionUserOf(user),
      profile: user ? await readProfile(supabase, user) : null,
    });
  } catch {
    return noStoreJson(
      withProfile ? { user: null, profile: null } : { user: null },
      503,
    );
  }
}
