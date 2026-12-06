import { getBearerToken } from "@asym/auth/bearer";
import { readBearerStaffSession } from "@asym/auth/staff-bearer-session";
import { readStaffSession } from "@asym/auth/staff-session";
import { createClient } from "@asym/database/supabase/server";

import { refuseUnlessCoreName } from "./core-name-only";
import { noStoreJson } from "./sign-in-answers";

async function answerDeadlines(request: Request) {
  const refused = refuseUnlessCoreName(request);
  if (refused) return refused;
  try {
    const bearer = getBearerToken(request);
    const state = bearer
      ? await readBearerStaffSession(bearer, null, false)
      : await readStaffSession(await createClient(null), null, false);
    if (state.state === "active" || state.state === "unrestricted")
      return noStoreJson(
        (state.state === "active" && state.deadlines) || {
          idleEndsAt: null,
          endsAt: null,
        },
      );
    if (state.state === "unavailable")
      return noStoreJson({ code: "SESSION_UNAVAILABLE" }, 503);
    return noStoreJson(
      { code: "SESSION_EXPIRED", error: "Sign in again." },
      401,
    );
  } catch {
    return noStoreJson({ code: "SESSION_UNAVAILABLE" }, 503);
  }
}

export function GET(request: Request) {
  return answerDeadlines(request);
}

export function POST(request: Request) {
  return answerDeadlines(request);
}
