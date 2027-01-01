import { Stripe } from "stripe";
import { z } from "zod";

import {
  accountId,
  change,
  collection,
  creation,
  customerId,
  dateMove,
  failureCode,
  invalidRequest,
  invoiceId,
  itemId,
  keyRefusal,
  linesEnd,
  paymentMethod,
  paymentMethodId,
  productId,
  readRefusal,
  setupId,
  skip,
  subscriptionId,
} from "./contract";
import { readInvoicePayments } from "./invoice-payments";
import { skipRenewal, skipResumesAt } from "./skip-window";
import { createStripeClient } from "../../stripe/client";
import { assertStripeTestModeKey } from "../../stripe/test-mode-key";

import type {
  RecurringCollectionPause,
  RecurringInvoiceReader,
  RecurringProviderAdapter,
  RecurringProviderAnswer,
  RecurringProviderRequest,
  RecurringSetupAdapter,
} from "../recurring-contract";
import { withAllInvoiceLines } from "./invoice-lines";

type Request = {
  account: string;
  timeoutMs: number;
  remainingMs?: () => number;
  idempotencyKey?: string;
  beforeSend?: () => void;
};

function requestTimeout(input: Request) {
  return Math.floor(
    Math.min(input.timeoutMs, input.remainingMs?.() ?? input.timeoutMs),
  );
}

function withDeadline<T extends Request>(input: T) {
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

type ScheduledCreation = z.infer<typeof scheduledCreation>;

const staleSchedule = {
  result: "refused",
  errorCode: "schedule_changed",
} as const satisfies RecurringProviderAnswer;

const maxItems = 20;

const unverified = {
  result: "refused",
  errorCode: "setup_unverified",
} as const satisfies RecurringProviderAnswer;

const unread = {
  result: "not_performed",
  errorCode: "subscription_unread",
} as const satisfies RecurringProviderAnswer;

const budgetSpent = {
  result: "not_performed",
  errorCode: "lease_budget_spent",
} as const satisfies RecurringProviderAnswer;

function collectionPause(sub: Stripe.Subscription): RecurringCollectionPause {
  return sub.pause_collection
    ? {
        behavior: sub.pause_collection.behavior,
        resumesAt: sub.pause_collection.resumes_at,
      }
    : null;
}

function heldUntil(resumesAt: number | null) {
  return resumesAt === null
    ? { behavior: "void" as const }
    : { behavior: "void" as const, resumes_at: resumesAt };
}

const collectionSet = (sub: Stripe.Subscription) =>
  ({
    result: "succeeded",
    providerObjectId: sub.id,
    status: sub.status,
    pauseCollection: collectionPause(sub),
  }) as const satisfies RecurringProviderAnswer;

const refused = (errorCode: string) =>
  ({ result: "refused", errorCode }) as const satisfies RecurringProviderAnswer;

async function readablePage<Page>(
  reading: Promise<Page>,
  handedOn: z.ZodType = keyRefusal,
) {
  try {
    return await reading;
  } catch (error) {
    if (handedOn.safeParse(error).success) {
      throw error;
    }

    return null;
  }
}

const running = z.enum(["active", "trialing", "past_due"]);
const movable = running.exclude(["past_due"]);

function dayIn(timeZone: string, seconds: number) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(seconds * 1000));

  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value;

  return `${part("year")}-${part("month")}-${part("day")}`;
}

function pausedUntil(sub: Stripe.Subscription, resumesAt: number | null) {
  return (
    sub.pause_collection?.behavior === "void" &&
    sub.pause_collection.resumes_at === resumesAt
  );
}

function pauseLapsed(sub: Stripe.Subscription) {
  const resumesAt = sub.pause_collection?.resumes_at ?? null;

  return (
    !sub.pause_collection ||
    (resumesAt !== null && resumesAt * 1000 <= Date.now())
  );
}

function skipHolds(
  sub: Stripe.Subscription,
  timeZone: string,
  date: string | null,
) {
  const pause = sub.pause_collection;

  return (
    date !== null &&
    pause?.behavior === "void" &&
    pause.resumes_at !== null &&
    dayIn(timeZone, skipRenewal(pause.resumes_at)) === date
  );
}

function cardProblem(method: Stripe.PaymentMethod | null) {
  const holder = method?.customer ?? null;

  if (!method?.card || holder === null) {
    return "card_missing";
  }

  const now = new Date();
  const month = now.getUTCFullYear() * 12 + now.getUTCMonth();

  return method.card.exp_year * 12 + method.card.exp_month - 1 < month
    ? "card_expired"
    : null;
}

function pauseEndsBy(sub: Stripe.Subscription, renewal: number) {
  const pause = sub.pause_collection;

  return (
    !pause ||
    (pause.behavior === "void" &&
      pause.resumes_at !== null &&
      pause.resumes_at <= renewal)
  );
}

const testMode = z.literal(false);
const morePages = z.boolean();
const referenceId = z.string();

function isReferenceId(
  reference: string | { id: string } | null | undefined,
): reference is string {
  return referenceId.safeParse(reference).success;
}

function check(condition: boolean): asserts condition {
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
      item !== undefined &&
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
      httpClient: createOneSend(signal, (url, init) => {
        input.beforeSend?.();

        return fetch(url, init);
      }),
      telemetry: false,
    };

    const stripe = createStripeClient(key, limits);

    const options: Stripe.RequestOptions = {
      stripeAccount,
      timeout,
      maxNetworkRetries: 0,
    };

    if (idempotencyKey) {
      options.idempotencyKey = idempotencyKey;
    }

    return await invoke(stripe, options);
  }

  async function call<T extends { livemode: boolean }>(
    input: Request,
    invoke: (stripe: Stripe, options: Stripe.RequestOptions) => Promise<T>,
    idempotencyKey = input.idempotencyKey,
  ) {
    const result = await sendRequest(input, invoke, idempotencyKey);

    check(testMode.safeParse(result.livemode).success);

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

      const params: Stripe.SubscriptionItemListParams = {
        subscription,
        limit: maxItems,
      };

      if (cursor) {
        params.starting_after = cursor;
      }

      const page = await readablePage(
        sendRequest(input, (s, o) => s.subscriptionItems.list(params, o), ""),
      );

      check(
        page !== null &&
          morePages.safeParse(page.has_more).success &&
          page.data.length > 0 &&
          rows.length + page.data.length <= maxItems,
      );

      for (const entry of page.data) {
        const id = itemId.parse(entry.id);

        check(
          entry.subscription === subscription &&
            testMode.safeParse(entry.price.livemode).success &&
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

        return {
          result: "unknown",
          errorCode: failureCode("stripe_unconfirmed").parse(error),
        };
      }
    };
  }

  async function createProduct(input: RecurringProviderRequest, group: string) {
    const id = `prod_AsymMonthlyGift${input.account.slice("acct_".length)}`;
    const name = "Monthly gift";

    let product: Stripe.Product;

    try {
      product = await call(
        input,
        (s, o) => s.products.create({ id, name }, o),
        `rec:${group}:create_product`,
      );
    } catch (error) {
      const parsed = invalidRequest.safeParse(error);

      if (
        !parsed.success ||
        parsed.data.statusCode !== 400 ||
        parsed.data.code !== "resource_already_exists"
      ) {
        throw error;
      }

      product = await call(input, (s, o) => s.products.retrieve(id, {}, o), "");
    }

    check(
      product.id === id &&
        z.literal(true).safeParse(product.active).success &&
        product.name === name,
    );

    return productId.parse(product.id);
  }

  async function recoverCreation(
    input: RecurringProviderRequest,
    req: ScheduledCreation,
  ) {
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let original: Stripe.Subscription | undefined;

    for (;;) {
      const params: Stripe.EventListParams = {
        type: "customer.subscription.created",
        created: { gte: Date.parse(req.anchor_date) / 1000 },
        limit: 100,
      };

      if (cursor) {
        params.starting_after = cursor;
      }

      const page: Stripe.ApiList<Stripe.Event> = await sendRequest(
        input,
        (s, o) => s.events.list(params, o),
        "",
      );

      for (const event of page.data) {
        if (event.request?.idempotency_key !== input.idempotencyKey) {
          continue;
        }

        check(
          !original &&
            event.type === "customer.subscription.created" &&
            testMode.safeParse(event.livemode).success &&
            (event.account === undefined || event.account === input.account),
        );
        original = event.data.object;
      }

      if (!morePages.parse(page.has_more)) {
        break;
      }

      cursor = page.data.at(-1)?.id;
      check(cursor !== undefined && cursor.length > 0 && !cursors.has(cursor));
      cursors.add(cursor);
    }

    check(
      original !== undefined && testMode.safeParse(original.livemode).success,
    );
    const id = subscriptionId.parse(original.id);
    const customer = customerId.parse(original.customer);
    const product = productId.parse(original.items.data[0]?.price.product);

    const invoice = invoiceId.parse(
      isReferenceId(original.latest_invoice)
        ? original.latest_invoice
        : original.latest_invoice?.id,
    );

    check(
      (!req.customer_id || req.customer_id === customer) &&
        (!req.recurring_product_id || req.recurring_product_id === product),
    );

    const sub = await call(
      input,
      (s, o) =>
        s.subscriptions.retrieve(
          id,
          { expand: ["latest_invoice.payments"] },
          o,
        ),
      "",
    );

    check(
      sub.id === id &&
        sub.billing_cycle_anchor === original.billing_cycle_anchor &&
        !isReferenceId(sub.latest_invoice) &&
        sub.latest_invoice?.id === invoice,
    );

    return { sub, customer, product };
  }

  async function createOnAgreedDay(
    input: RecurringProviderRequest,
    req: ScheduledCreation,
  ) {
    const stale = () =>
      new Date().toISOString().slice(0, 10) !== req.anchor_date;

    if (stale()) {
      return null;
    }

    const product =
      req.recurring_product_id ?? (await createProduct(input, req.group_id));

    if (stale()) {
      return null;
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
      return null;
    }

    let expiredBeforeSend = false;

    const subscriptionRequest = {
      ...input,
      beforeSend() {
        expiredBeforeSend = stale();
        check(!expiredBeforeSend);
      },
    };

    try {
      const sub = await call(subscriptionRequest, (s, o) =>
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

      return { sub, customer, product };
    } catch (error) {
      if (expiredBeforeSend) {
        return null;
      }

      throw error;
    }
  }

  async function readSubscription(
    input: Request,
    id: string,
    expand: ("latest_invoice" | "default_payment_method")[],
  ) {
    let sub: Stripe.Subscription;

    try {
      sub = await call(
        input,
        (s, o) => s.subscriptions.retrieve(id, { expand }, o),
        "",
      );
    } catch (error) {
      return {
        ...unread,
        errorCode: failureCode(unread.errorCode).parse(error),
      };
    }

    const [first] = sub.items.data;

    if (
      sub.id !== id ||
      !first ||
      sub.items.data.some(
        (entry) => entry.current_period_end !== first.current_period_end,
      )
    ) {
      return unread;
    }

    return {
      sub,
      starts: first.current_period_start,
      ends: first.current_period_end,
    };
  }

  function invoiceHold(
    read: Exclude<
      Awaited<ReturnType<typeof readSubscription>>,
      { result: "not_performed" }
    >,
    awaited: (day: (timeZone: string) => string) => boolean,
  ) {
    const latest = read.sub.latest_invoice;

    if (latest === null || isReferenceId(latest)) {
      return unread;
    }

    return latest.status === "draft" &&
      awaited((timeZone) => dayIn(timeZone, read.starts))
      ? ({ result: "not_performed", errorCode: "invoice_draft" } as const)
      : null;
  }

  async function setCollection(
    input: RecurringProviderRequest,
    before: Stripe.Subscription,
    resumesAt: number | null | undefined,
    idempotencyKey = input.idempotencyKey,
  ) {
    const after = await call(
      input,
      (s, o) =>
        s.subscriptions.update(
          before.id,
          {
            pause_collection:
              resumesAt === undefined ? "" : heldUntil(resumesAt),
            proration_behavior: "none",
          },
          o,
        ),
      idempotencyKey,
    );

    check(
      after.id === before.id &&
        (resumesAt === undefined
          ? !after.pause_collection
          : pausedUntil(after, resumesAt)) &&
        after.billing_cycle_anchor === before.billing_cycle_anchor &&
        after.status === before.status,
    );

    return after;
  }

  return {
    createSubscription: operation(async (given) => {
      const input = withDeadline(given);
      const req = scheduledCreation.parse(input.params);

      check(
        input.idempotencyKey === `rec:${req.group_id}:create_subscription` &&
          new Set(req.items.map((i) => i.line_id)).size === req.items.length,
      );

      const sent = await createOnAgreedDay(input, req);

      if (!sent && !req.recovering) {
        return staleSchedule;
      }

      const { sub, customer, product } =
        sent ?? (await recoverCreation(input, req));

      const invoice = sub.latest_invoice;

      check(
        sub.customer === customer &&
          Number.isSafeInteger(sub.billing_cycle_anchor) &&
          new Date(sub.billing_cycle_anchor * 1000)
            .toISOString()
            .slice(0, 10) === req.anchor_date,
      );

      if (isReferenceId(invoice) || !invoice) {
        throw new Error("stripe_unconfirmed");
      }

      const rows = await subscriptionItems(input, sub);
      check(rows.length === req.items.length);

      const pi = invoice.payments?.data.find((entry) =>
        Boolean(entry.payment.payment_intent),
      )?.payment.payment_intent;

      return {
        result: "succeeded",
        providerObjectId: subscriptionId.parse(sub.id),
        subscriptionId: sub.id,
        customerId: customer,
        productId: product,
        latestInvoiceId: invoiceId.parse(invoice.id),
        paymentIntentId: isReferenceId(pi) ? pi : (pi?.id ?? null),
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
        const parsed = invalidRequest.safeParse(error);

        if (
          parsed.success &&
          (parsed.data.statusCode === 400 || parsed.data.statusCode === 404)
        ) {
          return unverified;
        }

        return {
          result: "not_performed",
          errorCode: failureCode("setup_unavailable").parse(error),
        };
      }

      const method = setup.payment_method;

      if (
        setup.id !== intent.data ||
        setup.status !== "succeeded" ||
        setup.customer !== customer.data ||
        isReferenceId(method) ||
        !method ||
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

      const saved = paymentMethod.safeParse(method).data;

      return saved?.card
        ? { result: "succeeded", providerObjectId: id, paymentMethod: saved }
        : { result: "succeeded", providerObjectId: id };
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
    skipOccurrence: operation(async (given) => {
      const input = withDeadline(given);
      const req = skip.parse(input.params);

      const read = await readSubscription(input, req.sub_id, [
        "latest_invoice",
      ]);

      if ("errorCode" in read) {
        return read;
      }

      if (!running.safeParse(read.sub.status).success) {
        return refused("subscription_inactive");
      }

      const renewal = [read.ends, read.starts].find(
        (moment) => dayIn(req.giving_tz, moment) === req.gift_date,
      );

      const resumesAt =
        renewal === undefined ? undefined : skipResumesAt(renewal);

      if (resumesAt !== undefined && pausedUntil(read.sub, resumesAt)) {
        return collectionSet(read.sub);
      }

      if (req.confirm_only) {
        return refused("skip_not_set");
      }

      if (resumesAt === undefined || renewal !== read.ends) {
        return refused("renewal_date_changed");
      }

      if (!pauseEndsBy(read.sub, renewal)) {
        return refused("collection_paused");
      }

      if (requestTimeout(input) < 1) {
        return budgetSpent;
      }

      return (
        invoiceHold(read, () => true) ??
        collectionSet(await setCollection(input, read.sub, resumesAt))
      );
    }),
    pauseCollection: operation(async (given) => {
      const input = withDeadline(given);
      const req = collection.parse(input.params);

      const read = await readSubscription(input, req.sub_id, [
        "latest_invoice",
      ]);

      if ("errorCode" in read) {
        return read;
      }

      const pauseCollection = collectionPause(read.sub);

      if (!running.safeParse(read.sub.status).success) {
        return refused("subscription_inactive");
      }

      if (pausedUntil(read.sub, null)) {
        return collectionSet(read.sub);
      }

      if (req.confirm_only) {
        return { ...refused("pause_not_set"), pauseCollection };
      }

      if (
        !pauseLapsed(read.sub) &&
        !skipHolds(read.sub, req.giving_tz, req.skip_date)
      ) {
        return { ...refused("collection_changed"), pauseCollection };
      }

      if (req.hold) {
        return { result: "not_performed", errorCode: "invoice_awaited" };
      }

      const held = invoiceHold(
        read,
        (day) => !req.paused_dates.includes(day(req.giving_tz)),
      );

      if (held) {
        return held;
      }

      if (requestTimeout(input) < 1) {
        return budgetSpent;
      }

      const clear = pauseCollection
        ? await setCollection(
            input,
            read.sub,
            undefined,
            `${input.idempotencyKey}:clear`,
          )
        : read.sub;

      return collectionSet(await setCollection(input, clear, null));
    }),
    resumeCollection: operation(async (given) => {
      const input = withDeadline(given);
      const req = collection.parse(input.params);

      const read = await readSubscription(input, req.sub_id, [
        "latest_invoice",
        "default_payment_method",
      ]);

      if ("errorCode" in read) {
        return read;
      }

      const pauseCollection = collectionPause(read.sub);

      if (!running.safeParse(read.sub.status).success) {
        return refused("subscription_inactive");
      }

      const renewal = [read.ends, read.starts].find(
        (moment) => dayIn(req.giving_tz, moment) === req.skip_date,
      );

      const skipUntil =
        renewal === undefined || skipResumesAt(renewal) * 1000 <= Date.now()
          ? undefined
          : skipResumesAt(renewal);

      if (
        skipUntil === undefined
          ? !read.sub.pause_collection
          : pausedUntil(read.sub, skipUntil)
      ) {
        return collectionSet(read.sub);
      }

      if (!pauseLapsed(read.sub) && !pausedUntil(read.sub, null)) {
        return { ...refused("collection_changed"), pauseCollection };
      }

      if (req.hold) {
        return { result: "not_performed", errorCode: "invoice_awaited" };
      }

      const held = invoiceHold(read, (day) =>
        req.paused_dates.includes(day(req.giving_tz)),
      );

      if (held) {
        return held;
      }

      if (req.automatic) {
        const method = read.sub.default_payment_method;

        if (isReferenceId(method)) {
          return unread;
        }

        const problem = cardProblem(method);

        if (problem) {
          return { ...refused(problem), pauseCollection };
        }
      }

      if (requestTimeout(input) < 1) {
        return budgetSpent;
      }

      return collectionSet(
        await setCollection(
          input,
          read.sub,
          skipUntil,
          skipUntil === undefined
            ? input.idempotencyKey
            : `${input.idempotencyKey}:skip`,
        ),
      );
    }),
    checkCollection: operation(async (given) => {
      const input = withDeadline(given);

      const read = await readSubscription(
        input,
        subscriptionId.parse(input.params.sub_id),
        [],
      );

      return "errorCode" in read ? read : collectionSet(read.sub);
    }),
    changeNextDate: operation(async (given) => {
      const input = withDeadline(given);
      const req = dateMove.parse(input.params);

      const read = await readSubscription(input, req.sub_id, [
        "latest_invoice",
      ]);

      if ("errorCode" in read) {
        return read;
      }

      const dateSet = (sub: Stripe.Subscription) =>
        ({
          result: "succeeded",
          providerObjectId: sub.id,
          status: sub.status,
        }) as const satisfies RecurringProviderAnswer;

      const moved = [
        read.ends,
        read.starts,
        read.sub.billing_cycle_anchor,
      ].some((moment) => dayIn(req.giving_tz, moment) === req.to_date);

      if (moved && running.safeParse(read.sub.status).success) {
        return dateSet(read.sub);
      }

      if (!movable.safeParse(read.sub.status).success) {
        return refused("subscription_inactive");
      }

      if (req.confirm_only) {
        return refused("next_date_not_set");
      }

      if (read.sub.pause_collection) {
        return refused("collection_paused");
      }

      const movedBy =
        (Date.parse(req.to_date) - Date.parse(req.from_date)) / 1000;

      const renewal = read.ends + movedBy;

      if (
        dayIn(req.giving_tz, read.ends) !== req.from_date ||
        dayIn(req.giving_tz, renewal) !== req.to_date
      ) {
        return refused("renewal_date_changed");
      }

      const held = invoiceHold(read, () => true);

      if (held) {
        return held;
      }

      if (requestTimeout(input) < 1) {
        return budgetSpent;
      }

      const after = await call(input, (s, o) =>
        s.subscriptions.update(
          read.sub.id,
          { trial_end: renewal, proration_behavior: "none" },
          o,
        ),
      );

      check(
        after.id === read.sub.id &&
          after.items.data.length > 0 &&
          after.items.data.every(
            (entry) => entry.current_period_end === renewal,
          ),
      );

      return dateSet(after);
    }),
    endLines: operation(async (given) => {
      const input = withDeadline(given);
      const req = linesEnd.parse(input.params);
      const read = await readSubscription(input, req.sub_id, []);

      if ("errorCode" in read) {
        return read;
      }

      if (!running.safeParse(read.sub.status).success) {
        return refused("subscription_inactive");
      }

      const ended = new Set(req.remove.map((line) => line.item_id));
      const before = await subscriptionItems(input, read.sub);
      const present = before.filter((entry) => ended.has(entry.id));

      const repriced = req.items.filter(
        (line) =>
          before.find((entry) => entry.id === line.item_id)?.price
            .unit_amount !== line.amount_cents,
      );

      const linesEnded = (rows: Stripe.SubscriptionItem[]) => {
        check(!rows.some((entry) => ended.has(entry.id)));

        return {
          result: "succeeded",
          providerObjectId: req.sub_id,
          items: bindings(
            rows,
            req.items,
            req.recurring_product_id,
            req.currency,
          ),
        } as const satisfies RecurringProviderAnswer;
      };

      if (present.length === 0 && repriced.length === 0) {
        return linesEnded(before);
      }

      if (present.length === before.length) {
        return refused("no_item_left");
      }

      if (requestTimeout(input) < 1) {
        return budgetSpent;
      }

      const after = await call(input, (s, o) =>
        s.subscriptions.update(
          req.sub_id,
          {
            proration_behavior: "none",
            items: [
              ...present.map(({ id }) => ({ id, deleted: true })),
              ...repriced.map((line) => ({
                id: line.item_id,
                price_data: price(
                  req.recurring_product_id,
                  req.currency,
                  line.amount_cents,
                ),
              })),
            ],
          },
          o,
        ),
      );

      check(after.id === req.sub_id);

      return linesEnded(await subscriptionItems(input, after));
    }),
    async createSetupIntent(input) {
      const customer = customerId.parse(input.customerId);

      const setup = await call(input, (s, o) =>
        s.setupIntents.create(
          { customer, payment_method_types: ["card"], usage: "off_session" },
          o,
        ),
      );

      if (!setup.client_secret) {
        throw new Error("stripe_unconfirmed");
      }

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
      const timed = withDeadline(input);

      const invoice = await readInvoicePayments((expand) =>
        call(timed, (s, o) => s.invoices.retrieve(id, { expand }, o)),
      );

      check(invoice.id === id);

      return await withAllInvoiceLines(invoice, async (params) => {
        const page = await readablePage(
          sendRequest(
            timed,
            (s, o) => s.invoices.listLineItems(id, params, o),
            "",
          ),
          readRefusal,
        );

        check(page !== null);

        return page;
      });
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
