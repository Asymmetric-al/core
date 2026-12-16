import { getAdminClient } from "@asym/database/supabase/admin";
import { createClient } from "@asym/database/supabase/server";
import { serverEnv } from "@asym/env";
import { isProtectedDeployment } from "@asym/env/target-env";

import { isGuestGivingOpen } from "./giving-open";
import { createGuestIntakeHandler } from "./intake-handler";
import type { GuestActor } from "./intake-handler";
import { createRecurringIntakeHandler } from "./recurring-intake-handler";
import type {
  RecurringRpc,
  RecurringCommand,
} from "./recurring-intake-handler";
import type {
  RecurringDispatchPort,
  RecurringInvoiceReader,
} from "../recurring-contract";
import { providerUnavailable } from "../../auth/sign-in-answers";
import {
  paymentClientSecret,
  paymentStateFor,
  sendFirstPayment,
} from "../../workflows/functions/money-schedule";

export function serviceGivingRpc(): RecurringRpc | null {
  const { client, error } = getAdminClient();

  if (error || !client) {
    return null;
  }

  return async (fn, args) => {
    const { data, error: rpcError } = await (
      client as unknown as {
        rpc: (
          name: RecurringCommand,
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

const admission = {
  enabled: () => isGuestGivingOpen(),
  challengeSecret: () => serverEnv.TURNSTILE_SECRET_KEY,
  testingChallengeAllowed: () =>
    !isProtectedDeployment({
      VERCEL_ENV: process.env.VERCEL_ENV,
      VERCEL_TARGET_ENV: process.env.VERCEL_TARGET_ENV,
    }),
  rpc: serviceGivingRpc,
  resolveActor: sessionGiver,
};

const once = createGuestIntakeHandler({
  ...admission,
  sendFirst: sendFirstPayment,
  clientSecret: paymentClientSecret,
  readPayment: (input) => paymentStateFor(input),
});

type MonthlyOperations = {
  recurringDispatch?: RecurringDispatchPort;
  recurringAdapter?: () => RecurringInvoiceReader;
};

export async function recurringPOST(request: Request) {
  const schedule = await import("../../workflows/functions/money-schedule");
  const operations: typeof schedule & MonthlyOperations = schedule;

  if (!operations.recurringDispatch || !operations.recurringAdapter) {
    return Response.json({ error: "giving_unavailable" }, { status: 503 });
  }

  const adapter = operations.recurringAdapter;

  return createRecurringIntakeHandler({
    ...admission,
    dispatch: operations.recurringDispatch,
    invoices: {
      retrieveInvoiceClientSecret: (input) =>
        adapter().retrieveInvoiceClientSecret(input),
    },
  })(request);
}

export async function POST(request: Request) {
  return new URL(request.url).searchParams.get("cadence") === "monthly"
    ? recurringPOST(request)
    : once(request);
}
