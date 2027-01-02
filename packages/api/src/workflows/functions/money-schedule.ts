import { toJsonObject } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import type Stripe from "stripe";
import { z } from "zod";

import {
  AUTO_POSTING_BUDGET_MS,
  DATABASE_CALL_DEADLINE_MS,
  INLINE_SEND_BUDGET_MS,
  boundedScheduleRpc,
  runFailure,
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
import type { RecurringDispatchPort } from "../../donate/recurring-contract";
import { runRecurringOperation } from "../../donate/recurring-operations/run";
import { createStripeRecurringAdapter } from "../../donate/recurring-operations/stripe-adapter";
import { UnfinishedGiftRecoveryError } from "../../field-accounts/gift-recovery";
import { createFieldAccountOperationsService } from "../../field-accounts/service";
import { isObjectValue, isText } from "../../shared/json-coerce";
import { createStripeClient } from "../../stripe/client";
import { fetchConnectedAccountSnapshot } from "../../stripe/connect";
import { ACCOUNT_READ_DEADLINE_MS } from "../../stripe/payment-event-types";
import { assertStripeTestModeKey } from "../../stripe/test-mode-key";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

export function accountReaderFor(secretKey: string): AccountReader {
  const stripe = createStripeClient(secretKey, {
    timeout: ACCOUNT_READ_DEADLINE_MS,
    maxNetworkRetries: 0,
  });

  return {
    retrieve: async (accountId: string) =>
      toJsonObject(await fetchConnectedAccountSnapshot(stripe, accountId)),
  };
}

const LAST_LISTED_SECOND = 99_999_999_999;

const wholeSecond = z.number().int().min(0).max(LAST_LISTED_SECOND);

const listedNumber = z
  .union([
    z.number(),
    z.nan(),
    z.literal([Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]),
  ])
  .nullable()
  .catch(null);

const statusText = z.string().min(1);

const listedText = z.coerce.string();

const invoiceId = z.string().regex(/^in_[A-Za-z0-9]+$/);

const listedMore = z.literal(true);

const unexpandedCharge = z.string().nullish();

const expandedCharge = z.object({ created: wholeSecond });

const providerObjectId = z
  .union([
    z.string(),
    z.object({ id: z.string() }).transform((object) => object.id),
  ])
  .nullable()
  .catch(null);

type ListedItem = { id: string; object: string };

function malformed(item: ListedItem, problem: string) {
  return new Error(
    `provider_listing_malformed ${item.object} ${item.id} ${problem}`,
  );
}

function listedCreated(item: ListedItem & { created: number }): number {
  const created = wholeSecond.safeParse(item.created);

  if (!created.success) {
    throw malformed(item, "has no creation time in whole seconds");
  }

  return created.data;
}

function listedStatus(item: ListedItem & { status: string | null }): string {
  const status = statusText.safeParse(item.status);

  if (!status.success) {
    throw malformed(item, "has no status");
  }

  return status.data;
}

function listedMode(item: ListedItem & { livemode: boolean }): boolean {
  const livemode = z.boolean().safeParse(item.livemode);

  if (!livemode.success) {
    throw malformed(item, "states no mode");
  }

  return livemode.data;
}

function listedObject<T extends string>(item: ListedItem, object: T): T {
  if (item.object !== object) {
    throw malformed(item, `is not a ${object}`);
  }

  return object;
}

function listedPaidAt(intent: Stripe.PaymentIntent): number | null {
  if (unexpandedCharge.safeParse(intent.latest_charge).success) {
    return null;
  }

  const charge = expandedCharge.safeParse(intent.latest_charge);

  if (!charge.success) {
    throw malformed(intent, "has no payment time in whole seconds");
  }

  return charge.data.created;
}

function statedInvoice(
  intent: Stripe.PaymentIntent,
): Pick<ProviderPayment, "invoice_reference"> {
  const named = invoiceId.safeParse(intent.payment_details?.order_reference);

  if (named.success) {
    return { invoice_reference: named.data };
  }

  return intent.customer === null && !intent.customer_account
    ? { invoice_reference: null }
    : {};
}

function providerPayment(intent: Stripe.PaymentIntent): ProviderPayment {
  return {
    id: listedText.parse(intent.id),
    object: intent.object,
    status: intent.status,
    amount: listedNumber.parse(intent.amount),
    amount_received: listedNumber.parse(intent.amount_received),
    currency: listedText.parse(intent.currency),
    livemode: intent.livemode,
    created: listedNumber.parse(intent.created),
    paid_at: listedPaidAt(intent),
    ...statedInvoice(intent),
  };
}

function listedPayment(intent: Stripe.PaymentIntent): ProviderPayment {
  return {
    id: listedText.parse(intent.id),
    object: listedObject(intent, "payment_intent"),
    status: listedStatus(intent),
    amount: listedNumber.parse(intent.amount),
    amount_received: listedNumber.parse(intent.amount_received),
    currency: listedText.parse(intent.currency),
    livemode: listedMode(intent),
    created: listedCreated(intent),
    paid_at: listedPaidAt(intent),
    ...statedInvoice(intent),
  };
}

function providerRefund(refund: Stripe.Refund): ProviderRefund {
  return {
    id: listedText.parse(refund.id),
    object: listedObject(refund, "refund"),
    status: listedStatus(refund),
    amount: listedNumber.parse(refund.amount),
    currency: listedText.parse(refund.currency),
    payment_intent: providerObjectId.parse(refund.payment_intent),
    created: listedCreated(refund),
  };
}

function providerDispute(dispute: Stripe.Dispute): ProviderDispute {
  return {
    id: listedText.parse(dispute.id),
    object: listedObject(dispute, "dispute"),
    status: listedStatus(dispute),
    amount: listedNumber.parse(dispute.amount),
    currency: listedText.parse(dispute.currency),
    payment_intent: providerObjectId.parse(dispute.payment_intent),
    livemode: listedMode(dispute),
    created: listedCreated(dispute),
  };
}

function listParams(page: { startingAfter?: string; createdGte: number }) {
  if (page.startingAfter) {
    return {
      limit: 100,
      starting_after: page.startingAfter,
      created: { gte: page.createdGte },
    };
  }

  return { limit: 100, created: { gte: page.createdGte } };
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
      const listed = await stripe.paymentIntents.list(
        { ...listParams(page), expand: ["data.latest_charge"] },
        { stripeAccount: accountId },
      );

      return {
        payments: listed.data.map(listedPayment),
        hasMore: listedMore.safeParse(listed.has_more).success,
      };
    },
    listRefunds: async (accountId, page) => {
      const listed = await stripe.refunds.list(listParams(page), {
        stripeAccount: accountId,
      });

      return {
        items: listed.data.map(providerRefund),
        hasMore: listedMore.safeParse(listed.has_more).success,
      };
    },
    listDisputes: async (accountId, page) => {
      const listed = await stripe.disputes.list(listParams(page), {
        stripeAccount: accountId,
      });

      return {
        items: listed.data.map(providerDispute),
        hasMore: listedMore.safeParse(listed.has_more).success,
      };
    },
  };
}

const testKey = () =>
  assertStripeTestModeKey(serverEnv.STRIPE_SECRET_KEY ?? "");

export function scheduleRpc(): MoneyScheduleRpc {
  const client = requireWorkflowAdminClient("money_schedule");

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

async function recoverGifts(rpc: MoneyScheduleRpc) {
  const deadline = performance.now() + DATABASE_CALL_DEADLINE_MS;
  const remaining = () => deadline - performance.now();
  let cutOff = false;

  const worker = createFieldAccountOperationsService.forWorker(
    boundedScheduleRpc(rpc, remaining, () => {
      cutOff = true;
    }),
    () => !cutOff && remaining() > 0,
  );

  try {
    const { failures } = await worker.settleDueGifts();

    if (failures > 0) {
      console.error("[money-schedule] field_account_retry_failed", {
        failures,
      });
    }
  } catch (error) {
    console.error("[money-schedule] field_account_recovery_unfinished", {
      failures:
        error instanceof UnfinishedGiftRecoveryError ? error.failures : 0,
    });
  }
}

const ACCOUNT_CHECKS_BUDGET_MS = 120_000;
const ACCOUNT_CHECK_DEADLINE_MS = 55_000;
const LOGGED_CASES = 20;

async function checkFieldAccounts(rpc: MoneyScheduleRpc) {
  const deadline = performance.now() + ACCOUNT_CHECKS_BUDGET_MS;
  const remaining = () => deadline - performance.now();

  const worker = createFieldAccountOperationsService.forWorker(
    boundedScheduleRpc(rpc, remaining),
  );

  try {
    const { opened, failures, left } = await worker.checkDueAccounts(
      () => remaining() >= ACCOUNT_CHECK_DEADLINE_MS,
    );

    if (opened.length > 0) {
      console.error("[money-schedule] field_account_cases_opened", {
        opened: opened.length,
        cases: opened.slice(0, LOGGED_CASES),
      });
    }

    if (failures.length > 0) {
      console.error("[money-schedule] field_account_check_failed", {
        failures: failures.length,
        codes: [...new Set(failures)],
      });
    }

    if (left > 0) {
      console.error("[money-schedule] field_account_checks_left", { left });
    }
  } catch {
    console.error("[money-schedule] field_account_checks_unfinished");
  }
}

async function keepFieldAccounts(rpc: MoneyScheduleRpc) {
  await recoverGifts(rpc);
  await checkFieldAccounts(rpc);
}

async function runWithAdminClient() {
  const rpc = scheduleRpc();

  const [result] = await Promise.all([
    runMoneySchedule({
      rpc,
      paymentAdapter: createSchedulePaymentAdapter,
      accountReader: () => accountReaderFor(testKey()),
      paymentReader: () => paymentReaderFor(testKey()),
      recurringAdapter,
      postingBudgetMs: AUTO_POSTING_BUDGET_MS,
    }),
    keepFieldAccounts(rpc),
  ]);

  return result;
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

  return isText(intent.client_secret) ? intent.client_secret : null;
}

type ScheduleResult = { parts?: Parameters<typeof runFailure>[0] };

class MoneyScheduleFailedError extends Error {
  readonly result: ScheduleResult;

  constructor(message: string, result: ScheduleResult) {
    super(message);
    this.name = "MoneyScheduleFailedError";
    this.result = result;
  }
}

export async function moneyScheduleHandler(
  _context: { step: unknown },
  run: () => Promise<ScheduleResult | null | undefined> = runWithAdminClient,
) {
  const result = await run();

  if (!isObjectValue(result) || !("parts" in result)) {
    return result;
  }

  if (!Array.isArray(result.parts)) {
    throw new TypeError("The money schedule did not return a list of parts.");
  }

  const failure = runFailure(result.parts);

  if (failure) {
    throw new MoneyScheduleFailedError(failure, result);
  }

  return result;
}

const SLOT_MS = 30 * 60 * 1000;

export async function runScheduledTick<Result>(
  tick: () => Promise<Result>,
  at = Date.now(),
): Promise<Result | (ScheduleResult & { failed: string })> {
  const mayFail = Math.floor(at / SLOT_MS) % 2 === 0;

  try {
    return await tick();
  } catch (error) {
    const told = error instanceof MoneyScheduleFailedError;

    const failed = told
      ? error.message
      : `run_stopped ${error instanceof Error ? error.name : "unknown"}`;

    console.error("[money-schedule] run_failed", { failed });

    if (mayFail) {
      throw error;
    }

    return told ? { ...error.result, failed } : { failed };
  }
}

export const moneySchedule = inngest.createFunction(
  {
    id: "money-schedule",
    triggers: [{ cron: "*/30 * * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async ({ event, step }) =>
    await runScheduledTick(() => moneyScheduleHandler({ step }), event.ts),
);
