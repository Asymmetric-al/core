import { getAdminClient } from "@asym/database/supabase/admin";
import { createClient } from "@asym/database/supabase/server";
import { serverEnv } from "@asym/env";
import { isProtectedDeployment } from "@asym/env/target-env";

import { isGuestGivingOpen } from "./giving-open";
import { createGuestIntakeHandler } from "./intake-handler";
import type {
  GuestActor,
  GuestIntakeCommand,
  GuestIntakeRpc,
} from "./intake-handler";
import { providerUnavailable } from "../../auth/sign-in-answers";
import {
  paymentClientSecret,
  paymentStateFor,
  sendFirstPayment,
} from "../../workflows/functions/money-schedule";

export function serviceGivingRpc(): GuestIntakeRpc | null {
  const { client, error } = getAdminClient();

  if (error || !client) {
    return null;
  }

  return async (fn, args) => {
    const { data, error: rpcError } = await (
      client as unknown as {
        rpc: (
          name: GuestIntakeCommand,
          params: Record<string, unknown>,
        ) => Promise<{
          data: unknown;
          error: { code?: string; message: string } | null;
        }>;
      }
    ).rpc(fn, args);

    return { data, error: rpcError };
  };
}

export async function sessionGiver(): Promise<GuestActor | null> {
  const supabase = await createClient(null);

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (
    error &&
    error.name !== "AuthSessionMissingError" &&
    (error.name === "AuthUnknownError" || providerUnavailable(error))
  ) {
    throw new Error("Session unavailable");
  }

  if (error || !user) {
    return null;
  }

  return {
    user_id: user.id,
    email: user.email ?? null,
    email_confirmed: Boolean(user.email_confirmed_at),
  };
}

export const POST = createGuestIntakeHandler({
  enabled: () => isGuestGivingOpen(),
  challengeSecret: () => serverEnv.TURNSTILE_SECRET_KEY,
  testingChallengeAllowed: () =>
    !isProtectedDeployment({
      VERCEL_ENV: process.env.VERCEL_ENV,
      VERCEL_TARGET_ENV: process.env.VERCEL_TARGET_ENV,
    }),
  rpc: serviceGivingRpc,
  resolveActor: sessionGiver,
  sendFirst: sendFirstPayment,
  clientSecret: paymentClientSecret,
  readPayment: (input) => paymentStateFor(input),
});
