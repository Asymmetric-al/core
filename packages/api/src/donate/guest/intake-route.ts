import { loginMailbox } from "@asym/auth/login-mailbox";
import { getAdminClient } from "@asym/database/supabase/admin";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { createClient } from "@asym/database/supabase/server";
import { rpcArgs } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import { isProtectedDeployment } from "@asym/env/target-env";
import { z } from "zod";

import { providerUnavailable } from "../../auth/sign-in-answers";
import {
  paymentClientSecret,
  paymentStateFor,
  sendFirstPayment,
} from "../../workflows/functions/money-schedule";

import type { CommandCall } from "./command-call";
import { isGuestGivingOpen } from "./giving-open";
import { createGuestIntakeHandler } from "./intake-handler";
import type { GuestActor } from "./intake-handler";
import { createRecurringIntakeHandler } from "./recurring-intake-handler";
import type {
  RecurringCommand,
  RecurringRpc,
} from "./recurring-intake-handler";
import type {
  RecurringDispatchPort,
  RecurringInvoiceReader,
} from "../recurring-contract";

const takeIntakeAttemptArgsSchema = z.object({
  p_address: z.string(),
  p_client_key: z.string(),
  p_host: z.string(),
  p_surface: z.string(),
  p_user_id: z.string().nullable(),
});

const beginLineGiftArgsSchema = z.object({
  p_actor: z.json(),
  p_client_key: z.string(),
  p_contact: z.json(),
  p_entry_surface: z.string(),
  p_fee_cover: z.number(),
  p_host: z.string(),
  p_is_anonymous: z.boolean(),
  p_lines: z.json(),
  p_payment_method: z.string(),
  p_site_id: z.string().nullable(),
  p_source_code: z.string().nullable(),
});

const signedInGiftForFundArgsSchema = z.object({
  p_fund_id: z.string(),
  p_request: z.json(),
  p_step: z.string(),
});

const signedInGiftForWorkerArgsSchema = z.object({
  p_missionary_id: z.string(),
  p_request: z.json(),
  p_step: z.string(),
});

const beginRecurringGiftArgsSchema = z.object({
  p_actor: z.json(),
  p_anon: z.boolean(),
  p_cadence: z.string(),
  p_contact: z.json(),
  p_fee: z.number(),
  p_host: z.string(),
  p_key: z.string(),
  p_lines: z.json(),
  p_pm: z.string(),
  p_site_id: z.string().nullable(),
  p_source: z.string().nullable(),
  p_surface: z.string(),
});

const signedInRecurringGiftForFundArgsSchema = z.object({
  p_fund_id: z.string(),
  p_req: z.json(),
});

const signedInRecurringGiftForWorkerArgsSchema = z.object({
  p_missionary_id: z.string(),
  p_req: z.json(),
});

const restartTermsArgsSchema = z.object({
  p_actor: z.json(),
  p_group: z.string(),
});

const checkoutPaymentArgsSchema = z.object({
  p_account_organization: z.string().nullable(),
  p_fund_id: z.string().nullable(),
  p_host: z.string(),
  p_intake_id: z.string().nullable(),
  p_payment_intent: z.string().nullable(),
  p_key: z.string(),
  p_missionary_id: z.string().nullable(),
  p_monthly: z.boolean(),
  p_user_id: z.string().nullable(),
});

const checkoutShownTermsArgsSchema = z.object({
  p_host: z.string(),
  p_source_site: z.string().nullable(),
  p_targets: z.json(),
});

const nameStartArgsSchema = z.object({
  p_fund_id: z.string().nullable(),
  p_missionary_id: z.string().nullable(),
  p_user_id: z.string(),
});

const checkoutCardFeeArgsSchema = z.object({ p_host: z.string() });

async function runGuestIntakeRpc(
  client: AdminSupabaseClient,
  ...[fn, args]: CommandCall<RecurringCommand>
) {
  switch (fn) {
    case "take_intake_attempt": {
      return await client.rpc(
        "take_intake_attempt",
        rpcArgs("take_intake_attempt", takeIntakeAttemptArgsSchema.parse(args)),
      );
    }

    case "begin_line_gift": {
      return await client.rpc(
        "begin_line_gift",
        rpcArgs("begin_line_gift", beginLineGiftArgsSchema.parse(args)),
      );
    }

    case "signed_in_gift_for_fund": {
      return await client.rpc(
        "signed_in_gift_for_fund",
        signedInGiftForFundArgsSchema.parse(args),
      );
    }

    case "signed_in_gift_for_worker": {
      return await client.rpc(
        "signed_in_gift_for_worker",
        signedInGiftForWorkerArgsSchema.parse(args),
      );
    }

    case "begin_recurring_gift": {
      return await client.rpc(
        "begin_recurring_gift",
        rpcArgs(
          "begin_recurring_gift",
          beginRecurringGiftArgsSchema.parse(args),
        ),
      );
    }

    case "checkout_payment_state": {
      return await client.rpc(
        "checkout_payment_state",
        rpcArgs(
          "checkout_payment_state",
          checkoutPaymentArgsSchema.parse(args),
        ),
      );
    }

    case "checkout_shown_terms": {
      return await client.rpc(
        "checkout_shown_terms",
        rpcArgs(
          "checkout_shown_terms",
          checkoutShownTermsArgsSchema.parse(args),
        ),
      );
    }

    case "checkout_card_fee": {
      return await client.rpc(
        "checkout_card_fee",
        checkoutCardFeeArgsSchema.parse(args),
      );
    }

    case "signed_in_recurring_gift_for_fund": {
      return await client.rpc(
        "signed_in_recurring_gift_for_fund",
        signedInRecurringGiftForFundArgsSchema.parse(args),
      );
    }

    case "signed_in_recurring_gift_for_worker": {
      return await client.rpc(
        "signed_in_recurring_gift_for_worker",
        signedInRecurringGiftForWorkerArgsSchema.parse(args),
      );
    }

    case "recurring_restart_terms": {
      return await client.rpc(
        "recurring_restart_terms",
        restartTermsArgsSchema.parse(args),
      );
    }

    case "signed_in_giver_starts_unnamed": {
      return await client.rpc(
        "signed_in_giver_starts_unnamed",
        rpcArgs(
          "signed_in_giver_starts_unnamed",
          nameStartArgsSchema.parse(args),
        ),
      );
    }

    default: {
      const exhaustive: never = fn;
      throw new Error(`unknown_guest_intake_rpc: ${String(exhaustive)}`);
    }
  }
}

export function serviceGivingRpc(): RecurringRpc | null {
  const { client, error } = getAdminClient();

  if (error || !client) {
    return null;
  }

  return async (...call) => {
    const { data, error: rpcError } = await runGuestIntakeRpc(client, ...call);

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
    email: await loginMailbox(supabase, user),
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
  const operations: MonthlyOperations =
    await import("../../workflows/functions/money-schedule");

  if (!operations.recurringDispatch || !operations.recurringAdapter) {
    return Response.json({ error: "giving_unavailable" }, { status: 503 });
  }

  const adapter = operations.recurringAdapter;

  return await createRecurringIntakeHandler({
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
    ? await recurringPOST(request)
    : await once(request);
}
