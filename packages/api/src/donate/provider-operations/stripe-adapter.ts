import { Stripe } from "stripe";
import { z } from "zod";

import {
  CONNECTED_ACCOUNT,
  MIN_SEND_MS,
  PAYMENT_INTENT_ID,
  REFUND_ID,
  listedRefund,
} from "./contract";
import type { ListedRefund } from "./contract";
import { createOneSend } from "./one-send";
import type { OneSend, OneSendHeaders, OneSendTransport } from "./one-send";
import { STRIPE_API_VERSION } from "../../stripe/api-version";
import { assertStripeTestModeKey } from "../../stripe/test-mode-key";

import type {
  PaymentProviderAdapter,
  PaymentProviderAnswer,
  RefundListInput,
} from "./run";

export type StripeAnswer =
  | {
      kind: "resolved";
      value: unknown;
      status?: number;
      headers?: OneSendHeaders;
    }
  | {
      kind: "rejected";
      error: unknown;
      status?: number;
      headers?: OneSendHeaders;
    }
  | { kind: "timed_out" };

export type ClassifiedRequest = {
  amount: number;
  currency: string;
  metadata: { asym_operation: string; asym_intake: string };
};

export type StripePaymentAdapterOptions = {
  secretKey: string;
  transport?: OneSendTransport;
};

const RATE_LIMITED_REASONS = new Set([
  "global-rate",
  "endpoint-rate",
  "global-concurrency",
  "endpoint-concurrency",
  "resource-specific",
]);

const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

const unknownAnswer = (errorCode: string): PaymentProviderAnswer => ({
  result: "unknown",
  errorCode,
});

const plainObjectSchema = z.object({}).loose();

const headerValueSchema = z.union([
  z.string(),
  z.number(),
  z.array(z.union([z.string(), z.number()])),
]);

const headersRecordSchema = z.record(z.string(), headerValueSchema.optional());

const resolvedPaymentIntentSchema = z.object({
  object: z.literal("payment_intent"),
  id: z.string().regex(PAYMENT_INTENT_ID),
  livemode: z.literal(false),
  amount: z.number(),
  currency: z.string(),
  metadata: z.object({
    asym_operation: z.string(),
    asym_intake: z.string(),
  }),
});

const resolvedCanceledIntentSchema = z.object({
  object: z.literal("payment_intent"),
  id: z.string(),
  livemode: z.literal(false),
  status: z.string(),
});

const resolvedRefundSchema = z.object({
  object: z.literal("refund"),
  id: z.string().regex(REFUND_ID),
  livemode: z.literal(false).optional(),
  payment_intent: z.string(),
  amount: z.number(),
  metadata: z.object({
    asym_operation: z.string(),
    asym_intake: z.string(),
  }),
});

const errorDetailSchema = z.object({
  code: z.string().optional(),
  cause: z.object({ code: z.string().optional() }).optional(),
});

const connectedAccountSchema = z.string().regex(CONNECTED_ACCOUNT);
const idempotencyKeySchema = z.string().min(1);

type StripeHeadersInput =
  | OneSendHeaders
  | InstanceType<typeof Stripe.errors.StripeError>["headers"]
  | undefined;

function headerValues(headers: StripeHeadersInput, name: string): string[] {
  const parsedHeaders = headersRecordSchema.safeParse(headers);

  if (!parsedHeaders.success) {
    return [];
  }

  const values: string[] = [];

  for (const [key, value] of Object.entries(parsedHeaders.data)) {
    if (key.toLowerCase() !== name || value === undefined) {
      continue;
    }

    for (const item of Array.isArray(value) ? value : [value]) {
      values.push(
        String(item)
          .replaceAll(/^[ \t]+|[ \t]+$/g, "")
          .toLowerCase(),
      );
    }
  }

  return values;
}

function replayMarked(...sources: StripeHeadersInput[]): boolean {
  return sources.some((headers) => {
    const parsedHeaders = headersRecordSchema.safeParse(headers);

    return (
      parsedHeaders.success &&
      Object.entries(parsedHeaders.data).some(
        ([key, value]) =>
          key.toLowerCase() === "idempotent-replayed" && value !== "false",
      )
    );
  });
}

function classifyResolved(
  answer: Extract<StripeAnswer, { kind: "resolved" }>,
  request: ClassifiedRequest,
): PaymentProviderAnswer {
  const { status, value } = answer;

  if (
    status === undefined ||
    !Number.isInteger(status) ||
    status < 200 ||
    status > 299
  ) {
    return unknownAnswer("stripe_unexpected_object");
  }

  const parsed = resolvedPaymentIntentSchema.safeParse(value);

  if (
    parsed.success &&
    parsed.data.amount === request.amount &&
    parsed.data.currency === request.currency &&
    parsed.data.metadata.asym_operation === request.metadata.asym_operation &&
    parsed.data.metadata.asym_intake === request.metadata.asym_intake
  ) {
    return { result: "succeeded", providerObjectId: parsed.data.id };
  }

  return unknownAnswer("stripe_unexpected_object");
}

function classifyRejected(
  cause: unknown,
  sentStatus: number | undefined,
  sentHeaders: OneSendHeaders | undefined,
): PaymentProviderAnswer {
  if (!(cause instanceof Stripe.errors.StripeError)) {
    return unknownAnswer("adapter_fault");
  }

  const parsedStatusCode = z.number().safeParse(cause.statusCode);

  const ownStatus = parsedStatusCode.success
    ? parsedStatusCode.data
    : undefined;

  const parsedDetail = errorDetailSchema.safeParse(cause.detail);

  if (
    ownStatus === undefined &&
    plainObjectSchema.safeParse(cause.detail).success
  ) {
    const codes: string[] = [];

    if (parsedDetail.success && parsedDetail.data.code !== undefined) {
      codes.push(parsedDetail.data.code);
    }

    if (parsedDetail.success && parsedDetail.data.cause?.code !== undefined) {
      codes.push(parsedDetail.data.cause.code);
    }

    if (codes.includes("ETIMEDOUT")) {
      return unknownAnswer("stripe_timeout");
    }

    if (codes.some((code) => UNREACHABLE_CODES.has(code))) {
      return unknownAnswer("stripe_unreachable");
    }

    return unknownAnswer("stripe_connection_lost");
  }

  const status =
    ownStatus !== undefined && ownStatus === sentStatus ? ownStatus : undefined;

  if (status === undefined) {
    return unknownAnswer("stripe_unclassified");
  }

  const rawType = cause.rawType;
  const replayed = replayMarked(cause.headers, sentHeaders);
  const reasons = headerValues(cause.headers, "stripe-rate-limited-reason");

  if (status === 409) {
    return unknownAnswer("stripe_idempotency_in_flight");
  }

  if (rawType === "idempotency_error") {
    return unknownAnswer("stripe_idempotency_mismatch");
  }

  if (
    status === 429 &&
    !replayed &&
    ((reasons.length === 1 && RATE_LIMITED_REASONS.has(reasons[0] ?? "")) ||
      cause.code === "lock_timeout")
  ) {
    return { result: "not_performed", errorCode: "stripe_rate_limited" };
  }

  if (
    status === 402 &&
    rawType === "card_error" &&
    (cause.payment_intent === undefined || cause.payment_intent === null)
  ) {
    return { result: "refused", errorCode: "stripe_card_error" };
  }

  if (status === 400 || status === 404) {
    return unknownAnswer("stripe_invalid_request");
  }

  if (status === 401 && !replayed) {
    return { result: "not_performed", errorCode: "stripe_authentication" };
  }

  if (status === 403) {
    return unknownAnswer("stripe_permission");
  }

  if (status >= 500 && status <= 599) {
    return unknownAnswer("stripe_server_error");
  }

  return unknownAnswer("stripe_unclassified");
}

export function classifyStripeAnswer(
  answer: StripeAnswer,
  request: ClassifiedRequest,
): PaymentProviderAnswer {
  if (answer.kind === "timed_out") {
    return unknownAnswer("stripe_timeout");
  }

  if (answer.kind === "rejected") {
    return classifyRejected(answer.error, answer.status, answer.headers);
  }

  return classifyResolved(answer, request);
}

function fetchTransport(callSignal: AbortSignal): OneSendTransport {
  return Stripe.createFetchHttpClient((input, init) =>
    fetch(input, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.any(
        [init?.signal, callSignal].filter(
          (signal): signal is AbortSignal => signal instanceof AbortSignal,
        ),
      ),
    }),
  );
}

function sentAnswer(settled: StripeAnswer, send: OneSend): StripeAnswer {
  if (settled.kind === "timed_out") {
    return settled;
  }

  return { ...settled, status: send.status(), headers: send.headers() };
}

export type ClassifiedCancel = { payment_intent: string };

function cancelRefusedFor(
  error: InstanceType<typeof Stripe.errors.StripeError>,
  request: ClassifiedCancel,
): PaymentProviderAnswer {
  const parsedIntent = resolvedCanceledIntentSchema.safeParse(
    error.payment_intent,
  );

  if (parsedIntent.success && parsedIntent.data.id === request.payment_intent) {
    if (parsedIntent.data.status === "canceled") {
      return { result: "succeeded", providerObjectId: request.payment_intent };
    }

    if (parsedIntent.data.status === "succeeded") {
      return { result: "refused", errorCode: "stripe_unexpected_state" };
    }

    if (parsedIntent.data.status === "processing") {
      return { result: "not_performed", errorCode: "stripe_cancel_in_flight" };
    }
  }

  return { result: "not_performed", errorCode: "stripe_unexpected_state" };
}

export function classifyStripeCancelAnswer(
  answer: StripeAnswer,
  request: ClassifiedCancel,
): PaymentProviderAnswer {
  if (answer.kind === "timed_out") {
    return unknownAnswer("stripe_timeout");
  }

  if (answer.kind === "rejected") {
    const error = answer.error;

    if (
      error instanceof Stripe.errors.StripeError &&
      error.statusCode === 400 &&
      answer.status === 400 &&
      error.code === "payment_intent_unexpected_state"
    ) {
      const refused = cancelRefusedFor(error, request);

      if (
        !replayMarked(error.headers, answer.headers) ||
        refused.result === "succeeded"
      ) {
        return refused;
      }
    }

    return classifyRejected(answer.error, answer.status, answer.headers);
  }

  const value = answer.value;
  const status = answer.status;

  if (
    status !== undefined &&
    Number.isInteger(status) &&
    status >= 200 &&
    status <= 299
  ) {
    const parsedIntent = resolvedCanceledIntentSchema.safeParse(value);

    if (
      parsedIntent.success &&
      parsedIntent.data.id === request.payment_intent &&
      parsedIntent.data.status === "canceled"
    ) {
      return { result: "succeeded", providerObjectId: request.payment_intent };
    }
  }

  return unknownAnswer("stripe_unexpected_object");
}

type SendInput = {
  account: string;
  idempotencyKey: string;
  timeoutMs: number;
  remainingMs?: () => number;
};

const withBalanceChange = z.looseObject({
  balance_transaction: z.object({
    id: z.string(),
    object: z.literal("balance_transaction"),
    created: z.number(),
  }),
});

const expandedRefund = z.preprocess((row) => {
  const { success, data } = withBalanceChange.safeParse(row);

  return success
    ? {
        ...data,
        balance_transaction: data.balance_transaction.id,
        balance_transaction_created: data.balance_transaction.created,
      }
    : row;
}, listedRefund);

const refundPageSchema = z.object({
  object: z.literal("list"),
  url: z.literal("/v1/refunds"),
  has_more: z.boolean(),
  data: z.array(expandedRefund).max(100),
  account: z.string().regex(CONNECTED_ACCOUNT).optional(),
  livemode: z.literal(false).optional(),
});

export async function listPaymentRefunds(
  stripe: Stripe,
  { account, paymentIntent, timeoutMs }: RefundListInput,
  signal: AbortSignal,
): Promise<ListedRefund[]> {
  if (
    !CONNECTED_ACCOUNT.test(account) ||
    !PAYMENT_INTENT_ID.test(paymentIntent)
  ) {
    throw new TypeError("A connected account and payment are required.");
  }

  const refunds = new Map<string, ListedRefund>();
  let cursor: string | undefined;

  for (let pageNumber = 0; pageNumber < 20; pageNumber++) {
    signal.throwIfAborted();

    const listParams: Stripe.RefundListParams = {
      payment_intent: paymentIntent,
      limit: 100,
      expand: ["data.balance_transaction"],
    };

    if (cursor) {
      listParams.starting_after = cursor;
    }

    const response = await stripe.refunds.list(listParams, {
      stripeAccount: account,
      maxNetworkRetries: 0,
      timeout: timeoutMs,
    });

    const page = refundPageSchema.parse(response);
    const raw = response.lastResponse;
    const status = "status" in raw ? raw.status : raw.statusCode;

    if (
      status !== 200 ||
      (raw.stripeAccount !== null &&
        raw.stripeAccount !== undefined &&
        raw.stripeAccount !== account) ||
      (page.account !== undefined && page.account !== account)
    ) {
      throw new Error("Unexpected refund list response.");
    }

    for (const refund of page.data) {
      if (
        refund.payment_intent !== paymentIntent ||
        (refund.account !== undefined && refund.account !== account) ||
        refunds.has(refund.id)
      ) {
        throw new Error("Inconsistent refund list.");
      }

      refunds.set(refund.id, refund);
    }

    if (!page.has_more) {
      return [...refunds.values()];
    }

    cursor = page.data.at(-1)?.id;

    if (!cursor) {
      break;
    }
  }

  throw new Error("Incomplete refund list.");
}

export function createStripePaymentAdapter({
  secretKey,
  transport,
}: StripePaymentAdapterOptions): PaymentProviderAdapter {
  const key = assertStripeTestModeKey(secretKey);

  async function sendOnce(
    { account, idempotencyKey, timeoutMs, remainingMs }: SendInput,
    call: (
      stripe: Stripe,
      options: Stripe.RequestOptions & { timeout: number },
    ) => Promise<Stripe.PaymentIntent | Stripe.Refund>,
    classify: (answer: StripeAnswer) => PaymentProviderAnswer,
  ): Promise<PaymentProviderAnswer> {
    const asked = Math.floor(timeoutMs);

    if (!Number.isFinite(asked) || asked < 1) {
      throw new RangeError(
        "timeoutMs must be a finite number of at least 1 millisecond.",
      );
    }

    if (!connectedAccountSchema.safeParse(account).success) {
      throw new TypeError("A connected account id (acct_...) is required.");
    }

    if (!idempotencyKeySchema.safeParse(idempotencyKey).success) {
      throw new TypeError("An idempotency key is required.");
    }

    const left = remainingMs === undefined ? asked : remainingMs();

    if (remainingMs !== undefined && !(left >= MIN_SEND_MS)) {
      return { result: "not_performed", errorCode: "lease_budget_spent" };
    }

    const timeout = Math.floor(Math.min(asked, left));
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      const expiry = new Promise<StripeAnswer>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve({ kind: "timed_out" });
        }, timeout);
      });

      const send = createOneSend(
        transport ?? fetchTransport(controller.signal),
      );

      const stripe = new Stripe(key, {
        apiVersion: STRIPE_API_VERSION,
        maxNetworkRetries: 0,
        timeout,
        httpClient: send.client,
        telemetry: false,
      });

      const settleProviderCall = async (): Promise<StripeAnswer> => {
        try {
          const value = await call(stripe, {
            idempotencyKey,
            stripeAccount: account,
            maxNetworkRetries: 0,
            timeout,
          });

          return { kind: "resolved", value };
        } catch (error) {
          return { kind: "rejected", error };
        }
      };

      const settled = await Promise.race([settleProviderCall(), expiry]);

      return classify(sentAnswer(settled, send));
    } catch {
      return unknownAnswer("adapter_fault");
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async listRefunds(input) {
      const { timeoutMs } = input;

      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
        throw new RangeError("A positive read timeout is required.");
      }

      const controller = new AbortController();

      const stripe = new Stripe(key, {
        apiVersion: STRIPE_API_VERSION,
        maxNetworkRetries: 0,
        timeout: timeoutMs,
        httpClient: transport ?? fetchTransport(controller.signal),
        telemetry: false,
      });

      let timer: ReturnType<typeof setTimeout> | undefined;

      try {
        const expiry = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("Refund list timed out."));
          }, timeoutMs);
        });

        return await Promise.race([
          listPaymentRefunds(stripe, input, controller.signal),
          expiry,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    createPayment({ params, ...input }) {
      return sendOnce(
        input,
        (stripe, options) => stripe.paymentIntents.create(params, options),
        (answer) => classifyStripeAnswer(answer, params),
      );
    },
    refundPayment({ params, ...input }) {
      return sendOnce(
        input,
        (stripe, options) => stripe.refunds.create(params, options),
        (answer) => {
          if (answer.kind === "timed_out") {
            return unknownAnswer("stripe_timeout");
          }

          if (answer.kind === "rejected") {
            return classifyRejected(
              answer.error,
              answer.status,
              answer.headers,
            );
          }

          if (
            answer.status === undefined ||
            answer.status < 200 ||
            answer.status >= 300
          ) {
            return unknownAnswer("stripe_unexpected_object");
          }

          const parsedRefund = resolvedRefundSchema.safeParse(answer.value);

          if (
            parsedRefund.success &&
            parsedRefund.data.payment_intent === params.payment_intent &&
            parsedRefund.data.amount === params.amount &&
            parsedRefund.data.metadata.asym_operation ===
              params.metadata.asym_operation &&
            parsedRefund.data.metadata.asym_intake ===
              params.metadata.asym_intake
          ) {
            return {
              result: "succeeded",
              providerObjectId: parsedRefund.data.id,
            };
          }

          return unknownAnswer("stripe_unexpected_object");
        },
      );
    },
    cancelPayment({ params, ...input }) {
      if (!PAYMENT_INTENT_ID.test(params.payment_intent)) {
        throw new TypeError("A PaymentIntent id (pi_...) is required.");
      }

      return sendOnce(
        input,
        (stripe, options) =>
          stripe.paymentIntents.cancel(
            params.payment_intent,
            { cancellation_reason: params.cancellation_reason },
            options,
          ),
        (answer) => classifyStripeCancelAnswer(answer, params),
      );
    },
  };
}
