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
import type { RecurringDispatchPort } from "../recurring-contract";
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

function hasRecurringSender(schedule: object): schedule is {
  sendRecurringOperation: RecurringDispatchPort["sendOperation"];
} {
  return (
    "sendRecurringOperation" in schedule &&
    typeof schedule.sendRecurringOperation === "function"
  );
}

export const recurringPOST = createRecurringIntakeHandler({
  ...admission,
  dispatch: {
    async sendOperation(opId) {
      const schedule = await import("../../workflows/functions/money-schedule");

      if (hasRecurringSender(schedule)) {
        return schedule.sendRecurringOperation(opId);
      }

      throw new Error("Recurring operations unavailable");
    },
  },
  invoices: {
    async retrieveInvoiceClientSecret({ account, invoiceId, timeoutMs }) {
      const { createStripeClient } = await import("../../stripe/client");

      const { assertStripeTestModeKey } =
        await import("../../stripe/test-mode-key");

      const stripe = createStripeClient(
        assertStripeTestModeKey(serverEnv.STRIPE_SECRET_KEY ?? ""),
        { timeout: timeoutMs, maxNetworkRetries: 0 },
      );

      const invoice = await stripe.invoices.retrieve(
        invoiceId,
        { expand: ["confirmation_secret"] },
        { stripeAccount: account },
      );

      if (
        invoice.id !== invoiceId ||
        invoice.livemode ||
        invoice.status !== "open" ||
        invoice.confirmation_secret?.type !== "payment_intent"
      ) {
        return null;
      }

      return invoice.confirmation_secret.client_secret;
    },
  },
});

export async function POST(request: Request) {
  return new URL(request.url).searchParams.get("cadence") === "monthly"
    ? recurringPOST(request)
    : once(request);
}
