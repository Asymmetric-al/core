import { serverEnv } from "@asym/env";

import {
  ACCOUNT_READ_DEADLINE_MS,
  DATABASE_CALL_DEADLINE_MS,
  INLINE_SEND_BUDGET_MS,
  boundedScheduleRpc,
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
import { createStripeRecurringAdapter } from "../../donate/recurring-operations/stripe-adapter";
import { runRecurringOperation } from "../../donate/recurring-operations/run";
import type { RecurringDispatchPort } from "../../donate/recurring-contract";
import { createStripeClient } from "../../stripe/client";
import { fetchConnectedAccountSnapshot } from "../../stripe/connect";
import type { StripeConnectClient } from "../../stripe/connect";
import { assertStripeTestModeKey } from "../../stripe/test-mode-key";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

export function accountReaderFor(secretKey: string): AccountReader {
  const stripe = createStripeClient(secretKey, {
    timeout: ACCOUNT_READ_DEADLINE_MS,
    maxNetworkRetries: 0,
  }) as unknown as StripeConnectClient;

  return {
    retrieve: (accountId: string) =>
      fetchConnectedAccountSnapshot(stripe, accountId),
  };
}

type ConnectedList = {
  list(
    params: Record<string, unknown>,
    options: { stripeAccount: string },
  ): Promise<{ data: Record<string, unknown>[]; has_more?: boolean }>;
};

type ConnectedPaymentIntents = {
  refunds: ConnectedList;
  disputes: ConnectedList;
  paymentIntents: {
    retrieve(
      id: string,
      params: { expand: string[] },
      options: { stripeAccount: string },
    ): Promise<Record<string, unknown>>;
    list(
      params: Record<string, unknown>,
      options: { stripeAccount: string },
    ): Promise<{ data: Record<string, unknown>[]; has_more?: boolean }>;
  };
};

function chargeTime(item: Record<string, unknown>): number | null {
  const charge = item.latest_charge;

  if (charge === undefined || charge === null || typeof charge === "string") {
    return null;
  }

  if (
    typeof charge !== "object" ||
    Array.isArray(charge) ||
    !("created" in charge) ||
    typeof charge.created !== "number" ||
    !Number.isInteger(charge.created) ||
    charge.created < 0 ||
    charge.created > LAST_LISTED_SECOND
  ) {
    throw new Error(
      `provider_listing_malformed ${String(item.object)} ${String(item.id)} has no payment time in whole seconds`,
    );
  }

  return charge.created;
}

function asListed(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function providerPayment(intent: Record<string, unknown>): ProviderPayment {
  return {
    id: String(intent.id),
    object: intent.object as ProviderPayment["object"],
    status: intent.status as ProviderPayment["status"],
    amount: asListed(intent.amount),
    amount_received: asListed(intent.amount_received),
    currency: String(intent.currency),
    livemode: intent.livemode as boolean,
    created: asListed(intent.created),
    paid_at: chargeTime(intent),
  };
}

function objectId(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }

  const id =
    typeof value === "object" && value !== null
      ? (value as { id?: unknown }).id
      : null;

  return typeof id === "string" ? id : null;
}

const LAST_LISTED_SECOND = 99_999_999_999;

function malformed(item: Record<string, unknown>, problem: string) {
  return new Error(
    `provider_listing_malformed ${String(item.object)} ${String(item.id)} ${problem}`,
  );
}

function wholeSecond(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= LAST_LISTED_SECOND
  );
}

function listedCreated(item: Record<string, unknown>): number {
  const { created } = item;

  if (!wholeSecond(created)) {
    throw malformed(item, "has no creation time in whole seconds");
  }

  return created;
}

function listedStatus(item: Record<string, unknown>): string {
  const { status } = item;

  if (typeof status !== "string" || status === "") {
    throw malformed(item, "has no status");
  }

  return status;
}

function listedMode(item: Record<string, unknown>): boolean {
  const { livemode } = item;

  if (typeof livemode !== "boolean") {
    throw malformed(item, "states no mode");
  }

  return livemode;
}

function listedObject<T extends string>(
  item: Record<string, unknown>,
  object: T,
): T {
  if (item.object !== object) {
    throw malformed(item, `is not a ${object}`);
  }

  return object;
}

function listedPaidAt(item: Record<string, unknown>): number | null {
  const charge = item.latest_charge;

  if (charge === undefined || charge === null || typeof charge === "string") {
    return null;
  }

  if (
    typeof charge !== "object" ||
    Array.isArray(charge) ||
    !("created" in charge) ||
    !wholeSecond(charge.created)
  ) {
    throw malformed(item, "has no payment time in whole seconds");
  }

  return charge.created;
}

function listedPayment(intent: Record<string, unknown>): ProviderPayment {
  return {
    id: String(intent.id),
    object: listedObject(intent, "payment_intent"),
    status: listedStatus(intent),
    amount: asListed(intent.amount),
    amount_received: asListed(intent.amount_received),
    currency: String(intent.currency),
    livemode: listedMode(intent),
    created: listedCreated(intent),
    paid_at: listedPaidAt(intent),
  };
}

function providerRefund(refund: Record<string, unknown>): ProviderRefund {
  return {
    id: String(refund.id),
    object: listedObject(refund, "refund"),
    status: listedStatus(refund),
    amount: asListed(refund.amount),
    currency: String(refund.currency),
    payment_intent: objectId(refund.payment_intent),
    created: listedCreated(refund),
  };
}

function providerDispute(dispute: Record<string, unknown>): ProviderDispute {
  return {
    id: String(dispute.id),
    object: listedObject(dispute, "dispute"),
    status: listedStatus(dispute),
    amount: asListed(dispute.amount),
    currency: String(dispute.currency),
    payment_intent: objectId(dispute.payment_intent),
    livemode: listedMode(dispute),
    created: listedCreated(dispute),
  };
}

async function listConnected<T>(
  source: ConnectedList,
  accountId: string,
  page: { startingAfter?: string; createdGte: number },
  map: (item: Record<string, unknown>) => T,
) {
  const listed = await source.list(
    {
      limit: 100,
      ...(page.startingAfter ? { starting_after: page.startingAfter } : {}),
      created: { gte: page.createdGte },
    },
    { stripeAccount: accountId },
  );

  return { items: listed.data.map(map), hasMore: listed.has_more === true };
}

export function paymentReaderFor(secretKey: string): Required<PaymentReader> {
  const stripe = createStripeClient(assertStripeTestModeKey(secretKey), {
    timeout: ACCOUNT_READ_DEADLINE_MS,
    maxNetworkRetries: 0,
  }) as unknown as ConnectedPaymentIntents;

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
      const listed = await stripe.paymentIntents.list(
        {
          limit: 100,
          ...(page.startingAfter ? { starting_after: page.startingAfter } : {}),
          created: { gte: page.createdGte },
          expand: ["data.latest_charge"],
        },
        { stripeAccount: accountId },
      );

      return {
        payments: listed.data.map(listedPayment),
        hasMore: listed.has_more === true,
      };
    },
    listRefunds: (accountId, page) =>
      listConnected(stripe.refunds, accountId, page, providerRefund),
    listDisputes: (accountId, page) =>
      listConnected(stripe.disputes, accountId, page, providerDispute),
  };
}

const testKey = () =>
  assertStripeTestModeKey(serverEnv.STRIPE_SECRET_KEY ?? "");

type ScheduleAnswer = Awaited<ReturnType<MoneyScheduleRpc>>;

type ScheduleClient = {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<ScheduleAnswer> & {
    abortSignal(signal: AbortSignal): PromiseLike<ScheduleAnswer>;
  };
};

export function scheduleRpc(): MoneyScheduleRpc {
  const client = requireWorkflowAdminClient(
    "money_schedule",
  ) as unknown as ScheduleClient;

  return async (fn, args, options) => {
    const call = client.rpc(fn, args);

    return options?.signal
      ? await call.abortSignal(options.signal)
      : await call;
  };
}

const createSchedulePaymentAdapter = () =>
  createStripePaymentAdapter({ secretKey: testKey() });

export const recurringAdapter = () =>
  createStripeRecurringAdapter({ secretKey: testKey() });

export const recurringDispatch: RecurringDispatchPort = {
  sendOperation(opId) {
    const deadline = performance.now() + INLINE_SEND_BUDGET_MS;

    const rpc = boundedScheduleRpc(scheduleRpc(), () =>
      Math.min(DATABASE_CALL_DEADLINE_MS, deadline - performance.now()),
    );

    const adapter = recurringAdapter();

    return runRecurringOperation({
      rpc,
      adapter,
      opId,
      budgetMs: deadline - performance.now(),
    });
  },
};

async function runWithAdminClient() {
  return await runMoneySchedule({
    rpc: scheduleRpc(),
    ...(serverEnv.STRIPE_SECRET_KEY ? { recurringAdapter } : {}),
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

  return typeof intent.client_secret === "string" ? intent.client_secret : null;
}

export async function moneyScheduleHandler(
  _context: { step: unknown },
  run: () => Promise<unknown> = runWithAdminClient,
) {
  const result = await run();

  const parts =
    typeof result === "object" && result !== null && "parts" in result
      ? (result as { parts: { error?: string }[] }).parts
      : [];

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
