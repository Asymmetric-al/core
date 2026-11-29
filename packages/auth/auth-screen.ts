import { createClient } from "@asym/database/supabase/server";
import { connection } from "next/server";

import { getDefaultPostLoginPathForApp, safeNextParam } from "./demo-login";
import { passwordRecoverySecondsLeft } from "./password-recovery";
import { redirectInTenant } from "./tenant-server";

import type { AppId } from "./demo-login";

type AuthScreenSearchParams = Record<string, string | string[] | undefined>;

export async function requireAnonymousVisitor(params: {
  appId: AppId;
  searchParams?: AuthScreenSearchParams;
}): Promise<{ nextPath: string | null }> {
  const rawNext = params.searchParams?.next;
  const firstNext = Array.isArray(rawNext) ? rawNext[0] : rawNext;
  const nextPath = safeNextParam(firstNext ?? null);

  const supabase = await createClient(null);
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    return redirectInTenant(
      nextPath ?? getDefaultPostLoginPathForApp(params.appId),
    );
  }

  return { nextPath };
}

export interface PasswordRecovery {
  email: string | null;
  secondsLeft: number;
}

export type PasswordRecoveryRead = PasswordRecovery | null | "unavailable";

function providerRefusedTheSession(error: unknown): boolean {
  const { name, status } = (error ?? {}) as {
    name?: unknown;
    status?: unknown;
  };
  return (
    name !== "AuthRetryableFetchError" &&
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    status !== 429
  );
}

const KEY_SET_PATH = /\/\.well-known\/jwks\.json(?:[?#]|$)/;

function keySetWatch() {
  const watch = {
    failed: false,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const keySet = KEY_SET_PATH.test(url);
      try {
        const response = await fetch(input, init);
        if (keySet && !response.ok) watch.failed = true;
        return response;
      } catch (error) {
        if (keySet) watch.failed = true;
        throw error;
      }
    }) as typeof fetch,
  };
  return watch;
}

export async function readPasswordRecovery(): Promise<PasswordRecoveryRead> {
  await connection();
  const keySet = keySetWatch();
  let read;
  try {
    const supabase = await createClient(null, { fetch: keySet.fetch });
    read = await supabase.auth.getClaims();
  } catch {
    return "unavailable";
  }
  const { data, error } = read;
  if (error) {
    return keySet.failed || !providerRefusedTheSession(error)
      ? "unavailable"
      : null;
  }
  if (!data?.claims) {
    return null;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const secondsLeft = passwordRecoverySecondsLeft(data.claims.amr, nowSeconds);
  if (secondsLeft === null) {
    return null;
  }

  const { email } = data.claims;
  return {
    email: typeof email === "string" && email ? email : null,
    secondsLeft,
  };
}
