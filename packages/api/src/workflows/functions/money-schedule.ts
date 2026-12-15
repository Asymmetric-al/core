import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { partialRpcArgs } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import type Stripe from "stripe";
import { z } from "zod";

import {
  ACCOUNT_READ_DEADLINE_MS,
  runMoneySchedule,
  sendOneOperation,
} from "../../donate/money-schedule";
import type {
  AccountReader,
  MoneyScheduleRpc,
  PaymentReader,
  ProviderDispute,
  ProviderPayment,
  ProviderRefund,
} from "../../donate/money-schedule";
import { createStripePaymentAdapter } from "../../donate/provider-operations/stripe-adapter";
import { createStripeClient } from "../../stripe/client";
import { fetchConnectedAccountSnapshot } from "../../stripe/connect";
import { assertStripeTestModeKey } from "../../stripe/test-mode-key";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

const expandedChargeSchema = z.object({ created: z.number() });

const stripeObjectIdSchema = z.union([
  z.string(),
  z.object({ id: z.string() }).transform((value) => value.id),
]);

const moneySchedulePartsSchema = z.object({
  parts: z.array(z.object({ error: z.string().optional() })),
});

const optionalStringArg = z.string().nullable().optional();
const optionalNumberArg = z.number().nullable().optional();
const optionalBooleanArg = z.boolean().nullable().optional();
const optionalJsonArg = z.json().optional();

const abandonUnpaidIntakeArgsSchema = z.object({
  p_donation_id: optionalStringArg,
});

const applyAccountEventArgsSchema = z.object({
  p_attempt: optionalNumberArg,
  p_event_id: optionalStringArg,
  p_snapshot: optionalJsonArg,
});

const eventAttemptArgsSchema = z.object({
  p_attempt: optionalNumberArg,
  p_event_id: optionalStringArg,
});

const autoPostStagedGiftArgsSchema = z.object({
  p_staged_gift_id: optionalStringArg,
});

const eventIdArgsSchema = z.object({
  p_event_id: optionalStringArg,
});

const claimProviderEventArgsSchema = z.object({
  p_event_id: optionalStringArg,
  p_lease_seconds: optionalNumberArg,
});

const claimProviderOperationArgsSchema = z.object({
  p_lease_seconds: optionalNumberArg,
  p_operation_id: optionalStringArg,
});

const compareProviderArgsSchema = z.object({
  p_account_id: optionalStringArg,
  p_page: optionalJsonArg,
});

const endedPaymentComparisonArgsSchema = z.object({
  p_binding_id: optionalStringArg,
  p_reply: optionalJsonArg,
});

const moneyDueWorkArgsSchema = z.object({
  p_limit: optionalNumberArg,
});

const reconcilePaymentAccountArgsSchema = z.object({
  p_account_id: optionalStringArg,
  p_snapshot: optionalJsonArg,
});

const recordProviderEventFailureArgsSchema = z.object({
  p_attempt: optionalNumberArg,
  p_error_code: optionalStringArg,
  p_error_message: optionalStringArg,
  p_event_id: optionalStringArg,
  p_retry_delay_seconds: optionalNumberArg,
  p_retryable: optionalBooleanArg,
});

const recordProviderOperationResultArgsSchema = z.object({
  p_attempt: optionalNumberArg,
  p_operation_id: optionalStringArg,
  p_result: optionalJsonArg,
});

export function accountReaderFor(secretKey: string): AccountReader {
  const stripe = createStripeClient(secretKey, {
    timeout: ACCOUNT_READ_DEADLINE_MS,
    maxNetworkRetries: 0,
  });

  return {
    retrieve: (accountId: string) =>
      fetchConnectedAccountSnapshot(stripe, accountId),
  };
}

function chargeTime(
  charge: Stripe.PaymentIntent["latest_charge"] | undefined,
): number | null {
  const parsed = expandedChargeSchema.safeParse(charge);

  return parsed.success ? parsed.data.created : null;
}

function listedNumber(value: number | null | undefined): number | null {
  const parsed = z.number().safeParse(value);

  return parsed.success ? parsed.data : null;
}

function providerPayment(intent: Stripe.PaymentIntent): ProviderPayment {
  return {
    id: intent.id,
    object: intent.object,
    status: intent.status,
    amount: listedNumber(intent.amount),
    amount_received: listedNumber(intent.amount_received),
    currency: intent.currency,
    livemode: intent.livemode,
    created: listedNumber(intent.created),
    paid_at: chargeTime(intent.latest_charge),
  };
}

function objectId(
  value: string | { id: string } | null | undefined,
): string | null {
  const parsed = stripeObjectIdSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
}

function listedCreated(item: {
  object: string;
  id: string;
  created: number | null | undefined;
}): number {
  const parsed = z.number().safeParse(item.created);

  if (!parsed.success) {
    throw new Error(
      `provider_listing_malformed ${item.object} ${item.id} has no creation time`,
    );
  }

  return parsed.data;
}

function providerRefund(refund: Stripe.Refund): ProviderRefund {
  return {
    id: refund.id,
    object: refund.object,
    status: refund.status ?? "",
    amount: listedNumber(refund.amount),
    currency: refund.currency,
    payment_intent: objectId(refund.payment_intent),
    created: listedCreated(refund),
  };
}

function providerDispute(dispute: Stripe.Dispute): ProviderDispute {
  return {
    id: dispute.id,
    object: dispute.object,
    status: dispute.status,
    amount: listedNumber(dispute.amount),
    currency: dispute.currency,
    payment_intent: objectId(dispute.payment_intent),
    livemode: dispute.livemode,
    created: listedCreated(dispute),
  };
}

interface ConnectedListPageParams {
  limit: number;
  created: { gte: number };
  starting_after?: string;
}

function buildListPageParams(page: {
  startingAfter?: string;
  createdGte: number;
}): ConnectedListPageParams {
  const params: ConnectedListPageParams = {
    limit: 100,
    created: { gte: page.createdGte },
  };

  if (page.startingAfter) {
    params.starting_after = page.startingAfter;
  }

  return params;
}

export function paymentReaderFor(secretKey: string): Required<PaymentReader> {
  const stripe = createStripeClient(assertStripeTestModeKey(secretKey), {
    timeout: ACCOUNT_READ_DEADLINE_MS,
    maxNetworkRetries: 0,
  });

  return {
    retrieve: async (accountId, intentId) =>
      providerPayment(
        await stripe.paymentIntents.retrieve(
          intentId,
          { expand: ["latest_charge"] },
          { stripeAccount: accountId },
        ),
      ),
    list: async (accountId, page) => {
      const params: Stripe.PaymentIntentListParams = {
        ...buildListPageParams(page),
        expand: ["data.latest_charge"],
      };

      const listed = await stripe.paymentIntents.list(params, {
        stripeAccount: accountId,
      });

      return {
        payments: listed.data.map(providerPayment),
        hasMore: z.literal(true).safeParse(listed.has_more).success,
      };
    },
    listRefunds: async (accountId, page) => {
      const listed = await stripe.refunds.list(buildListPageParams(page), {
        stripeAccount: accountId,
      });

      return {
        items: listed.data.map(providerRefund),
        hasMore: z.literal(true).safeParse(listed.has_more).success,
      };
    },
    listDisputes: async (accountId, page) => {
      const listed = await stripe.disputes.list(buildListPageParams(page), {
        stripeAccount: accountId,
      });

      return {
        items: listed.data.map(providerDispute),
        hasMore: z.literal(true).safeParse(listed.has_more).success,
      };
    },
  };
}

const testKey = () =>
  assertStripeTestModeKey(serverEnv.STRIPE_SECRET_KEY ?? "");

type MoneyScheduleRpcArgs = Parameters<MoneyScheduleRpc>[1];

function startMoneyScheduleRpc(
  client: AdminSupabaseClient,
  fn: string,
  args: MoneyScheduleRpcArgs,
) {
  switch (fn) {
    case "abandon_unpaid_intake": {
      return client.rpc(
        "abandon_unpaid_intake",
        partialRpcArgs(
          "abandon_unpaid_intake",
          abandonUnpaidIntakeArgsSchema.parse(args),
        ),
      );
    }

    case "apply_account_event": {
      return client.rpc(
        "apply_account_event",
        partialRpcArgs(
          "apply_account_event",
          applyAccountEventArgsSchema.parse(args),
        ),
      );
    }

    case "apply_payment_outcome": {
      return client.rpc(
        "apply_payment_outcome",
        partialRpcArgs(
          "apply_payment_outcome",
          eventAttemptArgsSchema.parse(args),
        ),
      );
    }

    case "auto_post_staged_gift": {
      return client.rpc(
        "auto_post_staged_gift",
        partialRpcArgs(
          "auto_post_staged_gift",
          autoPostStagedGiftArgsSchema.parse(args),
        ),
      );
    }

    case "claim_deferred_dispute": {
      return client.rpc(
        "claim_deferred_dispute",
        partialRpcArgs("claim_deferred_dispute", eventIdArgsSchema.parse(args)),
      );
    }

    case "claim_deferred_refund": {
      return client.rpc(
        "claim_deferred_refund",
        partialRpcArgs("claim_deferred_refund", eventIdArgsSchema.parse(args)),
      );
    }

    case "claim_provider_event": {
      return client.rpc(
        "claim_provider_event",
        partialRpcArgs(
          "claim_provider_event",
          claimProviderEventArgsSchema.parse(args),
        ),
      );
    }

    case "claim_provider_operation": {
      return client.rpc(
        "claim_provider_operation",
        partialRpcArgs(
          "claim_provider_operation",
          claimProviderOperationArgsSchema.parse(args),
        ),
      );
    }

    case "compare_provider_payments": {
      return client.rpc(
        "compare_provider_payments",
        partialRpcArgs(
          "compare_provider_payments",
          compareProviderArgsSchema.parse(args),
        ),
      );
    }

    case "compare_provider_reversals": {
      return client.rpc(
        "compare_provider_reversals",
        partialRpcArgs(
          "compare_provider_reversals",
          compareProviderArgsSchema.parse(args),
        ),
      );
    }

    case "defer_payment_event": {
      return client.rpc(
        "defer_payment_event",
        partialRpcArgs(
          "defer_payment_event",
          eventAttemptArgsSchema.parse(args),
        ),
      );
    }

    case "ended_payment_comparison": {
      return client.rpc(
        "ended_payment_comparison",
        partialRpcArgs(
          "ended_payment_comparison",
          endedPaymentComparisonArgsSchema.parse(args),
        ),
      );
    }

    case "money_due_work": {
      return client.rpc(
        "money_due_work",
        partialRpcArgs("money_due_work", moneyDueWorkArgsSchema.parse(args)),
      );
    }

    case "purge_intake_attempts": {
      return client.rpc("purge_intake_attempts", {});
    }

    case "reconcile_payment_account": {
      return client.rpc(
        "reconcile_payment_account",
        partialRpcArgs(
          "reconcile_payment_account",
          reconcilePaymentAccountArgsSchema.parse(args),
        ),
      );
    }

    case "record_provider_event_failure": {
      return client.rpc(
        "record_provider_event_failure",
        partialRpcArgs(
          "record_provider_event_failure",
          recordProviderEventFailureArgsSchema.parse(args),
        ),
      );
    }

    case "record_provider_operation_result": {
      return client.rpc(
        "record_provider_operation_result",
        partialRpcArgs(
          "record_provider_operation_result",
          recordProviderOperationResultArgsSchema.parse(args),
        ),
      );
    }

    case "reduce_deferred_dispute": {
      return client.rpc(
        "reduce_deferred_dispute",
        partialRpcArgs(
          "reduce_deferred_dispute",
          eventAttemptArgsSchema.parse(args),
        ),
      );
    }

    case "reduce_deferred_refund": {
      return client.rpc(
        "reduce_deferred_refund",
        partialRpcArgs(
          "reduce_deferred_refund",
          eventAttemptArgsSchema.parse(args),
        ),
      );
    }

    default: {
      throw new Error(`unknown_money_schedule_rpc: ${fn}`);
    }
  }
}

export function scheduleRpc(): MoneyScheduleRpc {
  const client = requireWorkflowAdminClient("money_schedule");

  return async (fn, args, options) => {
    const call = startMoneyScheduleRpc(client, fn, args);

    return options?.signal
      ? await call.abortSignal(options.signal)
      : await call;
  };
}

const createSchedulePaymentAdapter = () =>
  createStripePaymentAdapter({ secretKey: testKey() });

async function runWithAdminClient() {
  return await runMoneySchedule({
    rpc: scheduleRpc(),
    paymentAdapter: createSchedulePaymentAdapter,
    accountReader: () => accountReaderFor(testKey()),
    paymentReader: () => paymentReaderFor(testKey()),
  });
}

export async function sendFirstPayment(operationId: string) {
  return await sendOneOperation(
    { rpc: scheduleRpc(), paymentAdapter: createSchedulePaymentAdapter },
    operationId,
  );
}

export async function sendCancelPayment(operationId: string) {
  await sendOneOperation(
    { rpc: scheduleRpc(), paymentAdapter: createSchedulePaymentAdapter },
    operationId,
  );
}

export const REPEAT_READ_DEADLINE_MS = 5000;

export async function paymentStateFor(
  input: { account: string; paymentIntentId: string },
  secretKey: string = serverEnv.STRIPE_SECRET_KEY ?? "",
) {
  const stripe = createStripeClient(assertStripeTestModeKey(secretKey), {
    timeout: REPEAT_READ_DEADLINE_MS,
    maxNetworkRetries: 0,
  });

  const intent = await stripe.paymentIntents.retrieve(
    input.paymentIntentId,
    undefined,
    { stripeAccount: input.account },
  );

  return {
    id: intent.id,
    status: intent.status,
    amount: intent.amount,
    currency: intent.currency,
    livemode: intent.livemode,
  };
}

export async function paymentClientSecret(input: {
  account: string;
  paymentIntentId: string;
}): Promise<string | null> {
  const stripe = createStripeClient(testKey(), {
    timeout: ACCOUNT_READ_DEADLINE_MS,
    maxNetworkRetries: 1,
  });

  const intent = await stripe.paymentIntents.retrieve(
    input.paymentIntentId,
    undefined,
    { stripeAccount: input.account },
  );

  return intent.client_secret ?? null;
}

type MoneyScheduleHandlerResult =
  | Awaited<ReturnType<typeof runWithAdminClient>>
  | { parts: { error?: string }[] };

export async function moneyScheduleHandler(
  _context: { step: unknown },
  run: () => Promise<MoneyScheduleHandlerResult> = runWithAdminClient,
): Promise<MoneyScheduleHandlerResult> {
  const result = await run();
  const parsed = moneySchedulePartsSchema.safeParse(result);
  const parts = parsed.success ? parsed.data.parts : [];

  const refused = parts.find((p) =>
    /^comparison_(refused|unrecorded)/.test(p.error ?? ""),
  );

  if (refused?.error) {
    throw new Error(refused.error);
  }

  return result;
}

export const moneySchedule = inngest.createFunction(
  {
    id: "money-schedule",
    triggers: [{ cron: "*/30 * * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async ({ step }) => await moneyScheduleHandler({ step }),
);
