import { sessionEndReasonOf } from "@asym/database/session-end";
import type { SessionEndReason } from "@asym/database/session-end";
import { createClient } from "@asym/database/supabase/server";
import { connection } from "next/server";

import { getDefaultPostLoginPathForApp, safeNextParam } from "./demo-login";
import { loginMailbox } from "./login-mailbox";
import { passwordRecoverySecondsLeft } from "./password-recovery";
import type { MailboxProofMethod } from "./password-recovery";
import { keySetWatch } from "./password-recovery-session";
import { providerDidNotAnswer } from "./provider-answer";
import { redirectInTenant } from "./tenant-server";

import type { AppId } from "./demo-login";

type AuthScreenSearchParams = Record<string, string | string[] | undefined>;

export async function requireAnonymousVisitor(params: {
  appId: AppId;
  searchParams?: AuthScreenSearchParams;
}): Promise<{ nextPath: string | null; endReason: SessionEndReason | null }> {
  await connection();
  const rawNext = params.searchParams?.next;
  const firstNext = Array.isArray(rawNext) ? rawNext[0] : rawNext;
  const nextPath = safeNextParam(firstNext ?? null);

  const supabase = await createClient(null);

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    return await redirectInTenant(
      nextPath ?? getDefaultPostLoginPathForApp(params.appId),
    );
  }

  return {
    nextPath,
    endReason: sessionEndReasonOf(params.searchParams?.reason),
  };
}

export interface PasswordRecovery {
  email: string | null;
  secondsLeft: number;
}

export type PasswordRecoveryRead = PasswordRecovery | null | "unavailable";

export async function readPasswordRecovery(
  methods?: readonly MailboxProofMethod[],
): Promise<PasswordRecoveryRead> {
  await connection();
  const keySet = keySetWatch();
  let supabase;
  let read;

  try {
    supabase = await createClient(null, { fetch: keySet.fetch });
    read = await supabase.auth.getClaims();
  } catch {
    return "unavailable";
  }

  const { data, error } = read;

  if (error) {
    return keySet.failed || providerDidNotAnswer(error) ? "unavailable" : null;
  }

  if (!data?.claims) {
    return null;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);

  const secondsLeft = passwordRecoverySecondsLeft(
    data.claims.amr,
    nowSeconds,
    methods,
  );

  if (secondsLeft === null) {
    return null;
  }

  try {
    return { email: await loginMailbox(supabase, data.claims), secondsLeft };
  } catch {
    return "unavailable";
  }
}
