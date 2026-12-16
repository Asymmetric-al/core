import Stripe from "stripe";
import { z } from "zod";

import {
  accountId,
  change,
  creation,
  customerId,
  invoiceId,
  itemId,
  paymentMethodId,
  productId,
  setupId,
  subscriptionId,
} from "./contract";
import { createStripeClient } from "../../stripe/client";
import { assertStripeTestModeKey } from "../../stripe/test-mode-key";

import type {
  RecurringInvoiceReader,
  RecurringProviderAdapter,
  RecurringProviderAnswer,
  RecurringProviderRequest,
  RecurringSetupAdapter,
} from "../recurring-contract";

type Request = {
  account: string;
  timeoutMs: number;
  remainingMs?: () => number;
  idempotencyKey?: string;
};

function requestTimeout(input: Request) {
  return Math.floor(
    Math.min(input.timeoutMs, input.remainingMs?.() ?? input.timeoutMs),
  );
}

function withDeadline(input: RecurringProviderRequest) {
  if (input.remainingMs) {
    return input;
  }

  const deadline = performance.now() + input.timeoutMs;

  return { ...input, remainingMs: () => deadline - performance.now() };
}

const scheduledCreation = creation.extend({
  anchor_date: z.iso.date(),
  recovering: z.boolean().default(false),
});

const staleSchedule = {
  result: "refused",
  errorCode: "schedule_changed",
} as const satisfies RecurringProviderAnswer;

const maxItems = 20;

const unverified = {
  result: "refused",
  errorCode: "setup_unverified",
} as const satisfies RecurringProviderAnswer;

function missingSetup(error: unknown) {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const { type, statusCode } = error as {
    type?: unknown;
    statusCode?: unknown;
  };

  return (
    type === "StripeInvalidRequestError" &&
    (statusCode === 400 || statusCode === 404)
  );
}

function check(condition: unknown): asserts condition {
  if (!condition) {
    throw new Error("stripe_unconfirmed");
  }
}

function price(product: string, currency: string, cents: number) {
  return {
    product,
    currency,
    unit_amount: cents,
    recurring: { interval: "month" as const },
  };
}

function bindings(
  rows: Stripe.SubscriptionItem[],
  items: { line_id: string; amount_cents: number; item_id?: string }[],
  product: string,
  currency: string,
) {
  const seen = new Set<string>();

  return items.map((line) => {
    const item = rows.find((entry) =>
      line.item_id
        ? entry.id === line.item_id
        : entry.metadata.asym_line === line.line_id,
    );

    check(
      item &&
        !seen.has(item.id) &&
        item.price.unit_amount === line.amount_cents &&
        item.price.currency === currency &&
        item.price.product === product,
    );
    seen.add(item.id);

    return {
      lineId: line.line_id,
      itemId: itemId.parse(item.id),
      priceId: item.price.id,
    };
  });
}

export function createOneSend(
  signal: AbortSignal,
  transport: typeof fetch = fetch,
) {
  let sent = false;

  return Stripe.createFetchHttpClient(async (url, init) => {
    check(!sent && !signal.aborted);
    sent = true;

    return await transport(url, {
      ...init,
      redirect: "manual",
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    });
  });
}

export function createStripeRecurringAdapter({
  secretKey,
}: {
  secretKey: string;
}): RecurringProviderAdapter & RecurringInvoiceReader & RecurringSetupAdapter {
  const key = assertStripeTestModeKey(secretKey);

  async function sendRequest<T>(
    input: Request,
    invoke: (stripe: Stripe, options: Stripe.RequestOptions) => Promise<T>,
    idempotencyKey = input.idempotencyKey,
  ) {
    const stripeAccount = accountId.parse(input.account);

    const timeout = requestTimeout(input);

    check(Number.isSafeInteger(timeout) && timeout > 0);

    const signal = AbortSignal.timeout(timeout);

    const limits = {
      timeout,
      maxNetworkRetries: 0,
      httpClient: createOneSend(signal),
      telemetry: false,
    };

    const stripe = createStripeClient(key, limits);

    const options = {
      stripeAccount,
      timeout,
      maxNetworkRetries: 0,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };

    return await invoke(stripe, options);
  }

  async function call<T extends { livemode: boolean }>(
    input: Request,
    invoke: (stripe: Stripe, options: Stripe.RequestOptions) => Promise<T>,
    idempotencyKey = input.idempotencyKey,
  ) {
    const result = await sendRequest(input, invoke, idempotencyKey);

    check(result.livemode === false);

    return result;
  }

  async function subscriptionItems(input: Request, sub: Stripe.Subscription) {
    if (!sub.items.has_more) {
      check(sub.items.data.length <= maxItems);

      return sub.items.data;
    }

    const subscription = subscriptionId.parse(sub.id);
    const rows: Stripe.SubscriptionItem[] = [];
    const seen = new Set<string>();

    while (rows.length < maxItems) {
      const cursor = rows.at(-1)?.id;

      const page = await sendRequest(
        input,
        (s, o) =>
          s.subscriptionItems.list(
            {
              subscription,
              limit: maxItems,
              ...(cursor ? { starting_after: cursor } : {}),
            },
            o,
          ),
        "",
      ).catch(() => null);

      check(
        page &&
          typeof page.has_more === "boolean" &&
          page.data.length > 0 &&
          rows.length + page.data.length <= maxItems,
      );

      for (const entry of page.data) {
        const id = itemId.parse(entry.id);

        check(
          entry.subscription === subscription &&
            entry.price.livemode === false &&
            !seen.has(id),
        );
        seen.add(id);
        rows.push(entry);
      }

      if (!page.has_more) {
        return rows;
      }
    }

    throw new Error("stripe_unconfirmed");
  }

  function operation(
    send: (input: RecurringProviderRequest) => Promise<RecurringProviderAnswer>,
  ): RecurringProviderAdapter["createSubscription"] {
    return async (input) => {
      try {
        return await send(input);
      } catch (error) {
        if (
          error instanceof Stripe.errors.StripeCardError &&
          error.statusCode === 402
        ) {
          return { result: "refused", errorCode: "stripe_card_error" };
        }

        return { result: "unknown", errorCode: "stripe_unconfirmed" };
      }
    };
  }

  return {
    createSubscription: operation(async (given) => {
      const input = withDeadline(given);
      const req = scheduledCreation.parse(input.params);

      const stale = () =>
        !req.recovering &&
        new Date().toISOString().slice(0, 10) !== req.anchor_date;

      check(
        input.idempotencyKey === `rec:${req.group_id}:create_subscription` &&
          new Set(req.items.map((i) => i.line_id)).size === req.items.length,
      );

      if (stale()) {
        return staleSchedule;
      }

      const product =
        req.recurring_product_id ??
        productId.parse(
          (
            await call(
              input,
              (s, o) => s.products.create({ name: "Monthly gift" }, o),
              `acct:${input.account}:false:recurring_product`,
            )
          ).id,
        );

      if (stale()) {
        return staleSchedule;
      }

      const customer =
        req.customer_id ??
        customerId.parse(
          (
            await call(
              input,
              (s, o) => s.customers.create({}, o),
              `rec:${req.group_id}:create_customer`,
            )
          ).id,
        );

      if (stale()) {
        return staleSchedule;
      }

      const sub = await call(input, (s, o) =>
        s.subscriptions.create(
          {
            customer,
            payment_behavior: "default_incomplete",
            payment_settings: {
              payment_method_types: ["card"],
              save_default_payment_method: "on_subscription",
            },
            items: req.items.map((line) => ({
              metadata: { asym_line: line.line_id },
              price_data: price(product, req.currency, line.amount_cents),
            })),
            expand: [
              "latest_invoice.confirmation_secret",
              "latest_invoice.payments",
            ],
          },
          o,
        ),
      );

      const invoice = sub.latest_invoice;

      check(
        sub.customer === customer &&
          Number.isSafeInteger(sub.billing_cycle_anchor) &&
          new Date(sub.billing_cycle_anchor * 1000)
            .toISOString()
            .slice(0, 10) === req.anchor_date &&
          invoice &&
          typeof invoice !== "string",
      );

      const rows = await subscriptionItems(input, sub);
      check(rows.length === req.items.length);

      const pi = invoice.payments?.data.find(
        (entry) => entry.payment.payment_intent,
      )?.payment.payment_intent;

      return {
        result: "succeeded",
        providerObjectId: subscriptionId.parse(sub.id),
        subscriptionId: sub.id,
        customerId: customer,
        productId: product,
        latestInvoiceId: invoiceId.parse(invoice.id),
        paymentIntentId: typeof pi === "string" ? pi : (pi?.id ?? null),
        status: sub.status,
        items: bindings(rows, req.items, product, req.currency),
      };
    }),
    updateItemAmount: operation(async (given) => {
      const input = withDeadline(given);
      const req = change.parse(input.params);

      const sub = await call(input, (s, o) =>
        s.subscriptions.update(
          req.sub_id,
          {
            proration_behavior: "none",
            items: req.items.map((line) => ({
              id: line.item_id,
              price_data: price(
                req.recurring_product_id,
                req.currency,
                line.amount_cents,
              ),
            })),
          },
          o,
        ),
      );

      check(sub.id === req.sub_id);
      const rows = await subscriptionItems(input, sub);

      return {
        result: "succeeded",
        providerObjectId: sub.id,
        items: bindings(
          rows,
          req.items,
          req.recurring_product_id,
          req.currency,
        ),
      };
    }),
    setPaymentMethod: operation(async (input) => {
      const id = subscriptionId.parse(input.params.sub_id);
      const requested = paymentMethodId.safeParse(input.params.pm_id);
      const customer = customerId.safeParse(input.params.customer_id);
      const intent = setupId.safeParse(input.params.setup_intent_id);

      if (!requested.success || !customer.success || !intent.success) {
        return unverified;
      }

      let setup: Stripe.SetupIntent;

      try {
        setup = await call(
          input,
          (s, o) =>
            s.setupIntents.retrieve(
              intent.data,
              { expand: ["payment_method"] },
              o,
            ),
          "",
        );
      } catch (error) {
        if (missingSetup(error)) {
          return unverified;
        }

        return { result: "not_performed", errorCode: "setup_unavailable" };
      }

      const method = setup.payment_method;

      if (
        setup.id !== intent.data ||
        setup.status !== "succeeded" ||
        setup.customer !== customer.data ||
        !method ||
        typeof method === "string" ||
        method.customer !== customer.data ||
        method.id !== requested.data
      ) {
        return unverified;
      }

      const pm = paymentMethodId.parse(method.id);

      const timeoutMs = requestTimeout(input);

      if (timeoutMs < 1) {
        return { result: "not_performed", errorCode: "lease_budget_spent" };
      }

      const sub = await call(
        {
          account: input.account,
          idempotencyKey: input.idempotencyKey,
          timeoutMs,
        },
        (s, o) =>
          s.subscriptions.update(
            id,
            { default_payment_method: pm, proration_behavior: "none" },
            o,
          ),
      );

      check(sub.id === id && sub.default_payment_method === pm);

      return { result: "succeeded", providerObjectId: id };
    }),
    cancelSubscription: operation(async (input) => {
      const id = subscriptionId.parse(input.params.sub_id);

      const sub = await call(input, (s, o) =>
        s.subscriptions.cancel(id, { invoice_now: false, prorate: false }, o),
      );

      check(sub.id === id && sub.status === "canceled");

      return { result: "succeeded", providerObjectId: id, status: sub.status };
    }),
    disableInvoiceAutoAdvance: operation(async (input) => {
      const id = invoiceId.parse(input.params.invoice_id);

      const invoice = await call(input, (s, o) =>
        s.invoices.update(id, { auto_advance: false }, o),
      );

      check(
        invoice.id === id &&
          invoice.auto_advance === false &&
          invoice.next_payment_attempt === null,
      );

      return { result: "succeeded", providerObjectId: id };
    }),
    async createSetupIntent(input) {
      const customer = customerId.parse(input.customerId);

      const setup = await call(input, (s, o) =>
        s.setupIntents.create(
          { customer, payment_method_types: ["card"], usage: "off_session" },
          o,
        ),
      );

      check(setup.client_secret);

      return {
        setupIntentId: setupId.parse(setup.id),
        clientSecret: setup.client_secret,
      };
    },
    async retrieveSetupIntent(input) {
      const id = setupId.parse(input.setupIntentId);

      const setup = await call(input, (s, o) =>
        s.setupIntents.retrieve(id, {}, o),
      );

      check(setup.id === id);

      return setup;
    },
    async retrieveInvoiceWithPayments(input) {
      const id = invoiceId.parse(input.invoiceId);

      const invoice = await call(input, (s, o) =>
        s.invoices.retrieve(id, { expand: ["payments"] }, o),
      );

      check(invoice.id === id);

      return invoice;
    },
    async retrieveInvoiceClientSecret(input) {
      const id = invoiceId.parse(input.invoiceId);

      const invoice = await call(input, (s, o) =>
        s.invoices.retrieve(id, { expand: ["confirmation_secret"] }, o),
      );

      check(invoice.id === id);

      return invoice.confirmation_secret?.client_secret ?? null;
    },
  };
}
