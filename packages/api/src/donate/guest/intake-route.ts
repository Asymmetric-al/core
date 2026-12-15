import { getAdminClient } from "@asym/database/supabase/admin";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { createClient } from "@asym/database/supabase/server";
import { partialRpcArgs } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import { isProtectedDeployment } from "@asym/env/target-env";
import { z } from "zod";

import { providerUnavailable } from "../../auth/sign-in-answers";
import {
  paymentClientSecret,
  paymentStateFor,
  sendFirstPayment,
} from "../../workflows/functions/money-schedule";

import { isGuestGivingOpen } from "./giving-open";
import { createGuestIntakeHandler } from "./intake-handler";
import type {
  GuestActor,
  GuestIntakeCommand,
  GuestIntakeRpc,
} from "./intake-handler";

const optionalStringArg = z.string().nullable().optional();
const optionalNumberArg = z.number().nullable().optional();
const optionalBooleanArg = z.boolean().nullable().optional();
const optionalJsonArg = z.json().optional();

const takeIntakeAttemptArgsSchema = z.object({
  p_address: optionalStringArg,
  p_client_key: optionalStringArg,
  p_host: optionalStringArg,
  p_surface: optionalStringArg,
  p_user_id: optionalStringArg,
});

const beginLineGiftArgsSchema = z.object({
  p_actor: optionalJsonArg,
  p_client_key: optionalStringArg,
  p_contact: optionalJsonArg,
  p_entry_surface: optionalStringArg,
  p_fee_cover: optionalNumberArg,
  p_host: optionalStringArg,
  p_is_anonymous: optionalBooleanArg,
  p_lines: optionalJsonArg,
  p_payment_method: optionalStringArg,
  p_site_id: optionalStringArg,
  p_source_code: optionalStringArg,
});

const signedInGiftForFundArgsSchema = z.object({
  p_fund_id: optionalStringArg,
  p_request: optionalJsonArg,
  p_step: optionalStringArg,
});

const signedInGiftForWorkerArgsSchema = z.object({
  p_missionary_id: optionalStringArg,
  p_request: optionalJsonArg,
  p_step: optionalStringArg,
});

async function runGuestIntakeRpc(
  client: AdminSupabaseClient,
  fn: GuestIntakeCommand,
  args: JsonObject,
) {
  switch (fn) {
    case "take_intake_attempt": {
      return await client.rpc(
        "take_intake_attempt",
        partialRpcArgs(
          "take_intake_attempt",
          takeIntakeAttemptArgsSchema.parse(args),
        ),
      );
    }

    case "begin_line_gift": {
      return await client.rpc(
        "begin_line_gift",
        partialRpcArgs("begin_line_gift", beginLineGiftArgsSchema.parse(args)),
      );
    }

    case "signed_in_gift_for_fund": {
      return await client.rpc(
        "signed_in_gift_for_fund",
        partialRpcArgs(
          "signed_in_gift_for_fund",
          signedInGiftForFundArgsSchema.parse(args),
        ),
      );
    }

    case "signed_in_gift_for_worker": {
      return await client.rpc(
        "signed_in_gift_for_worker",
        partialRpcArgs(
          "signed_in_gift_for_worker",
          signedInGiftForWorkerArgsSchema.parse(args),
        ),
      );
    }

    default: {
      const exhaustive: never = fn;
      throw new Error(`unknown_guest_intake_rpc: ${String(exhaustive)}`);
    }
  }
}

export function serviceGivingRpc(): GuestIntakeRpc | null {
  const { client, error } = getAdminClient();

  if (error || !client) {
    return null;
  }

  return async (fn, args) => {
    const { data, error: rpcError } = await runGuestIntakeRpc(client, fn, args);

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
