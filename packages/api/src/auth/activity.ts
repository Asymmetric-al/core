import { getBearerToken } from "@asym/auth/bearer";
import { readBearerStaffSession } from "@asym/auth/staff-bearer-session";
import { readStaffSession } from "@asym/auth/staff-session";
import {
  isSessionCookieName,
  preReleaseSessionPolicy,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import { sessionEndCookies } from "@asym/database/session-end";
import { createClient } from "@asym/database/supabase/server";
import { cookies } from "next/headers";

import { refuseUnlessCoreName } from "./core-name-only";
import { noStoreJson } from "./sign-in-answers";

const SIGNED_OUT = { code: "SESSION_EXPIRED", error: "Sign in again." };

function carriesNoSessionCookie(request: Request): boolean {
  const cookie = request.headers.get("cookie");

  if (!cookie) {
    return true;
  }

  const policy = sessionCookiePolicyForRequest(request);

  if (!policy) {
    return false;
  }

  const names = [policy, preReleaseSessionPolicy(policy)];

  return !cookie.split(";").some((pair) => {
    const [name = "", ...value] = pair.split("=");

    return (
      value.join("").trim() !== "" &&
      names.some((named) => named && isSessionCookieName(named, name.trim()))
    );
  });
}

export async function readStaffSessionOf(request: Request) {
  const bearer = getBearerToken(request);

  return bearer
    ? await readBearerStaffSession(bearer, null, false)
    : await readStaffSession(await createClient(null), null, false);
}

export async function answerEndedStaffSession(request: Request) {
  const response = noStoreJson(SIGNED_OUT, 401);
  const policy = sessionCookiePolicyForRequest(request);

  if (getBearerToken(request) || !policy) {
    return response;
  }

  const carried = (await cookies()).getAll();

  for (const { name, value, options } of await sessionEndCookies(
    policy,
    "expired",
    carried,
  )) {
    response.cookies.set(name, value, options);
  }

  return response;
}

async function answerDeadlines(request: Request) {
  const refused = refuseUnlessCoreName(request);

  if (refused) {
    return refused;
  }

  try {
    if (!getBearerToken(request) && carriesNoSessionCookie(request)) {
      return noStoreJson(SIGNED_OUT, 401);
    }

    const state = await readStaffSessionOf(request);

    if (state.state === "active" || state.state === "unrestricted") {
      return noStoreJson(
        (state.state === "active" && state.deadlines) || {
          idleEndsAt: null,
          endsAt: null,
        },
      );
    }

    if (state.state === "unavailable") {
      return noStoreJson({ code: "SESSION_UNAVAILABLE" }, 503);
    }

    return await answerEndedStaffSession(request);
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
