import { Stripe } from "../../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node.js";
import {
  defined,
  entryAt,
} from "../../../../../../packages/api/tests/fixtures/defined";
import { z } from "zod";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  createOneSend,
  createStripeRecurringAdapter,
} from "../../../../../../packages/api/src/donate/recurring-operations/stripe-adapter";

const stripe = {
  products: { create: vi.fn(), retrieve: vi.fn() },
  events: { list: vi.fn() },
  customers: { create: vi.fn() },
  subscriptions: {
    create: vi.fn(),
    retrieve: vi.fn(),
    update: vi.fn(),
    cancel: vi.fn(),
  },
  subscriptionItems: { list: vi.fn() },
  invoices: { retrieve: vi.fn(), update: vi.fn(), listLineItems: vi.fn() },
  setupIntents: { create: vi.fn(), retrieve: vi.fn() },
};

const idempotent = z.object({ idempotencyKey: z.string() });

function observeClients() {
  return vi.spyOn(Stripe.resources.Subscriptions.prototype, "initialize");
}

let clients: ReturnType<typeof observeClients>;

function transportOf(
  client: Parameters<typeof Stripe.StripeResource.prototype.initialize>[0],
) {
  if (!(client instanceof Stripe)) {
    throw new TypeError("Expected a Stripe client");
  }

  const transport: unknown = client.getApiField("httpClient");

  if (
    !(transport instanceof Stripe.HttpClient) ||
    transport.getClientName() !== "fetch"
  ) {
    throw new Error("Expected a Stripe fetch transport");
  }

  return transport;
}

const group = "11111111-1111-4111-8111-111111111111";
const line = "22222222-2222-4222-8222-222222222222";
const fee = "33333333-3333-4333-8333-333333333333";
const input = { account: "acct_A", timeoutMs: 5000 };

const monthlyProduct = {
  id: "prod_AsymMonthlyGiftA",
  name: "Monthly gift",
  active: true,
  livemode: false,
};

const options: unknown = expect.objectContaining({
  stripeAccount: input.account,
  maxNetworkRetries: 0,
});

const request = {
  ...input,
  idempotencyKey: `rec:${group}:create_subscription`,
  params: {
    group_id: group,
    anchor_date: "2027-01-31",
    currency: "usd",
    items: [
      { line_id: line, amount_cents: 2000 },
      { line_id: fee, amount_cents: 3000 },
    ],
  },
};

const item = (id: string, lineId: string, amount: number) => ({
  id,
  subscription: "sub_1",
  metadata: { asym_line: lineId },
  price: {
    id: "price_1",
    livemode: false,
    unit_amount: amount,
    currency: "usd",
    product: monthlyProduct.id,
  },
});

const subscription = {
  id: "sub_1",
  livemode: false,
  status: "incomplete",
  billing_cycle_anchor: Date.parse("2027-01-31T12:00:00Z") / 1000,
  customer: "cus_1",
  latest_invoice: {
    id: "in_1",
    payments: { data: [{ payment: { payment_intent: "pi_1" } }] },
  },
  items: {
    has_more: false,
    data: [item("si_2", fee, 3000), item("si_1", line, 2000)],
  },
};

const created = {
  id: "evt_1",
  type: "customer.subscription.created",
  account: input.account,
  livemode: false,
  request: { idempotency_key: request.idempotencyKey },
  data: { object: { ...subscription, latest_invoice: "in_1" } },
};

const retry = {
  ...request,
  params: { ...request.params, recovering: true },
};

const adapter = createStripeRecurringAdapter({ secretKey: "sk_test_dummy" });

const cardChange = {
  sub_id: "sub_1",
  pm_id: "pm_1",
  setup_intent_id: "seti_1",
  customer_id: "cus_1",
};

const verifiedSetup = {
  id: "seti_1",
  livemode: false,
  status: "succeeded",
  customer: "cus_1",
  payment_method: { id: "pm_1", customer: "cus_1" },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("Unexpected provider request")),
  );
  clients = observeClients();
  vi.spyOn(Stripe.resources.Products.prototype, "create").mockImplementation(
    stripe.products.create,
  );
  vi.spyOn(Stripe.resources.Products.prototype, "retrieve").mockImplementation(
    stripe.products.retrieve,
  );
  vi.spyOn(Stripe.resources.Events.prototype, "list").mockImplementation(
    stripe.events.list,
  );
  vi.spyOn(Stripe.resources.Customers.prototype, "create").mockImplementation(
    stripe.customers.create,
  );
  vi.spyOn(
    Stripe.resources.Subscriptions.prototype,
    "create",
  ).mockImplementation(stripe.subscriptions.create);
  vi.spyOn(
    Stripe.resources.Subscriptions.prototype,
    "retrieve",
  ).mockImplementation(stripe.subscriptions.retrieve);
  vi.spyOn(
    Stripe.resources.Subscriptions.prototype,
    "update",
  ).mockImplementation(stripe.subscriptions.update);
  vi.spyOn(
    Stripe.resources.Subscriptions.prototype,
    "cancel",
  ).mockImplementation(stripe.subscriptions.cancel);
  vi.spyOn(
    Stripe.resources.SubscriptionItems.prototype,
    "list",
  ).mockImplementation(stripe.subscriptionItems.list);
  vi.spyOn(Stripe.resources.Invoices.prototype, "retrieve").mockImplementation(
    stripe.invoices.retrieve,
  );
  vi.spyOn(Stripe.resources.Invoices.prototype, "update").mockImplementation(
    stripe.invoices.update,
  );
  vi.spyOn(
    Stripe.resources.Invoices.prototype,
    "listLineItems",
  ).mockImplementation(stripe.invoices.listLineItems);
  vi.spyOn(
    Stripe.resources.SetupIntents.prototype,
    "create",
  ).mockImplementation(stripe.setupIntents.create);
  vi.spyOn(
    Stripe.resources.SetupIntents.prototype,
    "retrieve",
  ).mockImplementation(stripe.setupIntents.retrieve);

  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-31T12:00:00Z"));
  stripe.subscriptionItems.list.mockReset();
  stripe.products.create.mockReset().mockResolvedValue(monthlyProduct);
  stripe.products.retrieve.mockReset().mockResolvedValue(monthlyProduct);
  stripe.events.list
    .mockReset()
    .mockResolvedValue({ data: [], has_more: false });
  stripe.customers.create.mockResolvedValue({ id: "cus_1", livemode: false });
  stripe.subscriptions.create.mockResolvedValue(subscription);
  stripe.subscriptions.retrieve.mockReset().mockResolvedValue(subscription);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("refuses an unsent subscription outside the agreed day, including a retry after no send", async () => {
  vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));
  await expect(adapter.createSubscription(request)).resolves.toEqual({
    result: "refused",
    errorCode: "schedule_changed",
  });
  expect(stripe.products.create).not.toHaveBeenCalled();
  expect(stripe.customers.create).not.toHaveBeenCalled();
  expect(stripe.subscriptions.create).not.toHaveBeenCalled();
});

test("checks the date again after preparing a customer before the first subscription send", async () => {
  stripe.customers.create.mockImplementationOnce(async () => {
    vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));

    return { id: "cus_1", livemode: false };
  });

  await expect(adapter.createSubscription(request)).resolves.toEqual({
    result: "refused",
    errorCode: "schedule_changed",
  });
  expect(stripe.subscriptions.create).not.toHaveBeenCalled();
});

test("retries a same-day uncertain create with the identical Stripe key and body", async () => {
  stripe.subscriptions.create.mockRejectedValueOnce(new Error("lost"));
  await expect(adapter.createSubscription(request)).resolves.toMatchObject({
    result: "unknown",
  });

  const result = await adapter.createSubscription(retry);

  expect(result).toMatchObject({
    result: "succeeded",
    subscriptionId: "sub_1",
    latestInvoiceId: "in_1",
  });
  expect(stripe.subscriptions.create).toHaveBeenCalledTimes(2);
  const [first, replay] = stripe.subscriptions.create.mock.calls;
  expect(replay?.[0]).toEqual(first?.[0]);
  expect(replay?.[1]).toMatchObject({
    stripeAccount: "acct_A",
    idempotencyKey: request.idempotencyKey,
  });
});

test("keeps the same product and subscription body when another checkout's 24-hour key expires during recovery", async () => {
  const earlier = "44444444-4444-4444-8444-444444444444";
  const cached = new Map<string, { id: string; expires: number }>();
  const products = new Set<string>();

  stripe.products.create.mockImplementation(
    async (
      { id }: { id?: string },
      { idempotencyKey }: { idempotencyKey: string },
    ) => {
      const prior = cached.get(idempotencyKey);

      if (prior && prior.expires > Date.now()) {
        return { ...monthlyProduct, id: prior.id };
      }

      const next = id ?? `prod_${products.size + 1}`;

      if (products.has(next)) {
        throw Object.assign(new Error("Already exists"), {
          type: "StripeInvalidRequestError",
          code: "resource_already_exists",
          statusCode: 400,
        });
      }

      products.add(next);
      cached.set(idempotencyKey, {
        id: next,
        expires: Date.now() + 86_400_000,
      });

      return { ...monthlyProduct, id: next };
    },
  );

  vi.setSystemTime(new Date("2027-01-30T12:00:00Z"));
  stripe.customers.create.mockRejectedValueOnce(new Error("interrupted"));
  await expect(
    adapter.createSubscription({
      ...request,
      idempotencyKey: `rec:${earlier}:create_subscription`,
      params: {
        ...request.params,
        group_id: earlier,
        anchor_date: "2027-01-30",
      },
    }),
  ).resolves.toMatchObject({ result: "unknown" });
  expect(stripe.subscriptions.create).not.toHaveBeenCalled();

  vi.setSystemTime(new Date("2027-01-31T11:59:00Z"));
  stripe.subscriptions.create.mockRejectedValueOnce(new Error("lost"));
  await expect(adapter.createSubscription(request)).resolves.toMatchObject({
    result: "unknown",
  });
  expect(stripe.subscriptions.create).toHaveBeenCalledOnce();
  vi.setSystemTime(new Date("2027-01-31T12:02:00Z"));

  const restarted = createStripeRecurringAdapter({
    secretKey: "sk_test_dummy",
  });

  const result = await restarted.createSubscription(retry);

  expect(stripe.subscriptions.create).toHaveBeenCalledTimes(2);
  const [first, second] = stripe.subscriptions.create.mock.calls;
  expect(second?.[0]).toEqual(first?.[0]);
  expect(products.size).toBe(1);
  expect(result).toMatchObject({
    result: "succeeded",
    productId: monthlyProduct.id,
  });
  expect(stripe.products.retrieve).toHaveBeenCalledWith(
    monthlyProduct.id,
    {},
    options,
  );
  expect(stripe.products.retrieve.mock.calls[0]?.[2]).not.toHaveProperty(
    "idempotencyKey",
  );
  expect(
    stripe.products.create.mock.calls.map(
      ([, opts]) => idempotent.parse(opts).idempotencyKey,
    ),
  ).toEqual([
    `rec:${earlier}:create_product`,
    `rec:${group}:create_product`,
    `rec:${group}:create_product`,
  ]);

  for (const [, opts] of stripe.subscriptions.create.mock.calls) {
    expect(idempotent.parse(opts).idempotencyKey).toBe(request.idempotencyKey);
  }
});

test("accepts a provisioned account product without recreating it and rejects foreign product evidence", async () => {
  const params = { ...request.params, recurring_product_id: "prod_existing" };

  const rows = subscription.items.data.map((row) => ({
    ...row,
    price: { ...row.price, product: "prod_existing" },
  }));

  stripe.subscriptions.create.mockResolvedValueOnce({
    ...subscription,
    items: { has_more: false, data: rows },
  });
  await expect(
    adapter.createSubscription({ ...request, params }),
  ).resolves.toMatchObject({
    result: "succeeded",
    productId: "prod_existing",
  });
  expect(stripe.products.create).not.toHaveBeenCalled();
  expect(stripe.products.retrieve).not.toHaveBeenCalled();

  for (const invalid of [
    { id: "prod_other" },
    { livemode: true },
    { active: false },
    { name: "Unrelated" },
  ]) {
    stripe.products.create.mockRejectedValueOnce({
      type: "StripeInvalidRequestError",
      code: "resource_already_exists",
      statusCode: 400,
    });
    stripe.products.retrieve.mockResolvedValueOnce({
      ...monthlyProduct,
      ...invalid,
    });
    await expect(adapter.createSubscription(request)).resolves.toEqual({
      result: "unknown",
      errorCode: "stripe_unconfirmed",
    });
  }

  expect(stripe.products.retrieve).toHaveBeenCalledTimes(4);
  expect(stripe.subscriptions.create).toHaveBeenCalledOnce();
});

test("never writes on a later day when an expired claim has no matching Stripe create", async () => {
  vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));
  stripe.subscriptions.create.mockResolvedValue({
    ...subscription,
    billing_cycle_anchor: Date.now() / 1000,
  });
  stripe.events.list.mockResolvedValueOnce({
    data: [{ ...created, request: { idempotency_key: "other" } }],
    has_more: false,
  });

  const result = await adapter.createSubscription(retry);

  expect(stripe.subscriptions.create).not.toHaveBeenCalled();
  expect(stripe.products.create).not.toHaveBeenCalled();
  expect(stripe.customers.create).not.toHaveBeenCalled();
  expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
  expect(result).toEqual({
    result: "unknown",
    errorCode: "stripe_unconfirmed",
  });
});

test.each(["product", "customer"])(
  "does not post a subscription when a same-day recovery crosses midnight during %s preparation",
  async (step) => {
    const prepare = step === "product" ? stripe.products : stripe.customers;

    prepare.create.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));

      return step === "product"
        ? monthlyProduct
        : { id: "cus_1", livemode: false };
    });

    await expect(adapter.createSubscription(retry)).resolves.toEqual({
      result: "unknown",
      errorCode: "stripe_unconfirmed",
    });
    expect(stripe.subscriptions.create).not.toHaveBeenCalled();

    expect(stripe.customers.create).toHaveBeenCalledTimes(
      step === "product" ? 0 : 1,
    );
  },
);

test.each([
  {
    when: "2027-01-31T23:59:59Z",
    recovering: true,
    sends: 1,
    result: "succeeded",
  },
  {
    when: "2027-02-01T00:00:00Z",
    recovering: true,
    sends: 0,
    result: "unknown",
  },
  {
    when: "2027-02-01T00:00:00Z",
    recovering: false,
    sends: 0,
    result: "refused",
  },
])(
  "checks the date at transport time for an SDK request queued on the agreed day at $when (recovering $recovering)",
  async ({ when, recovering, sends, result }) => {
    const transport = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", transport);

    stripe.subscriptions.create.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date(when));
      const http = transportOf(defined(clients.mock.calls.at(-1))[0]);

      await http.makeRequest(
        "example.test",
        "443",
        "/v1/subscriptions",
        "POST",
        {},
        "",
        "https",
        5000,
      );

      return subscription;
    });

    const outcome = await adapter.createSubscription(
      recovering ? retry : request,
    );

    expect(stripe.subscriptions.create).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledTimes(sends);
    expect(outcome.result).toBe(result);
  },
);

test("recovers a lost reply after midnight only from the exact connected create event and original invoice", async () => {
  stripe.subscriptions.create.mockRejectedValueOnce(new Error("lost"));
  await expect(adapter.createSubscription(request)).resolves.toMatchObject({
    result: "unknown",
  });
  vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));
  stripe.events.list
    .mockResolvedValueOnce({
      data: [{ ...created, id: "evt_2", request: null }],
      has_more: true,
    })
    .mockResolvedValueOnce({ data: [created], has_more: false });

  await expect(adapter.createSubscription(retry)).resolves.toEqual({
    result: "succeeded",
    providerObjectId: "sub_1",
    subscriptionId: "sub_1",
    customerId: "cus_1",
    productId: monthlyProduct.id,
    latestInvoiceId: "in_1",
    paymentIntentId: "pi_1",
    status: "incomplete",
    items: [
      { lineId: line, itemId: "si_1", priceId: "price_1" },
      { lineId: fee, itemId: "si_2", priceId: "price_1" },
    ],
  });
  expect(stripe.products.create).toHaveBeenCalledOnce();
  expect(stripe.customers.create).toHaveBeenCalledOnce();
  expect(stripe.subscriptions.create).toHaveBeenCalledOnce();
  expect(stripe.events.list).toHaveBeenCalledTimes(2);
  expect(stripe.events.list).toHaveBeenLastCalledWith(
    {
      type: "customer.subscription.created",
      created: { gte: Date.parse("2027-01-31T00:00:00Z") / 1000 },
      limit: 100,
      starting_after: "evt_2",
    },
    options,
  );
  expect(stripe.subscriptions.retrieve).toHaveBeenCalledExactlyOnceWith(
    "sub_1",
    { expand: ["latest_invoice.payments"] },
    options,
  );

  for (const [, opts] of stripe.events.list.mock.calls) {
    expect(opts).not.toHaveProperty("idempotencyKey");
  }

  expect(stripe.subscriptions.retrieve.mock.calls[0]?.[2]).not.toHaveProperty(
    "idempotencyKey",
  );
});

test("keeps unproven, ambiguous or mismatched earlier subscriptions unconfirmed without another send", async () => {
  vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));
  const unconfirmed = { result: "unknown", errorCode: "stripe_unconfirmed" };

  for (const data of [
    [],
    [{ ...created, account: "acct_B" }],
    [{ ...created, livemode: true }],
    [{ ...created, type: "customer.subscription.updated" }],
    [
      {
        ...created,
        data: { object: { ...created.data.object, livemode: true } },
      },
    ],
    [
      created,
      {
        ...created,
        id: "evt_2",
        data: { object: { ...subscription, id: "sub_2" } },
      },
    ],
  ]) {
    stripe.events.list.mockResolvedValueOnce({ data, has_more: false });
    await expect(adapter.createSubscription(retry)).resolves.toEqual(
      unconfirmed,
    );
  }

  expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();

  stripe.events.list.mockResolvedValue({ data: [created], has_more: false });

  for (const evidence of [
    { id: "sub_2" },
    { customer: "cus_2" },
    { livemode: true },
    { billing_cycle_anchor: Date.parse("2027-02-01T00:00:00Z") / 1000 },
    { latest_invoice: { ...subscription.latest_invoice, id: "in_2" } },
    {
      items: {
        has_more: false,
        data: [item("si_1", line, 3000), item("si_2", fee, 2000)],
      },
    },
    {
      items: {
        has_more: false,
        data: subscription.items.data.map((row) => ({
          ...row,
          price: { ...row.price, product: "prod_other" },
        })),
      },
    },
  ]) {
    stripe.subscriptions.retrieve.mockResolvedValueOnce({
      ...subscription,
      ...evidence,
    });
    await expect(adapter.createSubscription(retry)).resolves.toEqual(
      unconfirmed,
    );
  }

  expect(stripe.subscriptions.retrieve).toHaveBeenCalledTimes(7);

  for (const known of [
    { customer_id: "cus_2" },
    { recurring_product_id: "prod_other" },
  ]) {
    await expect(
      adapter.createSubscription({
        ...retry,
        params: { ...retry.params, ...known },
      }),
    ).resolves.toEqual(unconfirmed);
  }

  expect(stripe.subscriptions.create).not.toHaveBeenCalled();
});

test("spends only the remaining lease on recovery and never treats an incomplete event scan as proof", async () => {
  vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));
  let budget = 1234;

  stripe.events.list.mockImplementationOnce(async () => {
    budget = 0;

    return { data: [created], has_more: true };
  });

  await expect(
    adapter.createSubscription({ ...retry, remainingMs: () => budget }),
  ).resolves.toEqual({
    result: "unknown",
    errorCode: "stripe_unconfirmed",
  });
  expect(stripe.events.list).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.objectContaining({ timeout: 1234, stripeAccount: input.account }),
  );
  expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
  expect(stripe.subscriptions.create).not.toHaveBeenCalled();
});

test.each([false, true])(
  "withholds the first invoice if Stripe anchored on the next day (recovering %s)",
  async (recovering) => {
    stripe.subscriptions.create.mockResolvedValueOnce({
      ...subscription,
      billing_cycle_anchor: Date.parse("2027-02-01T00:00:00Z") / 1000,
    });
    await expect(
      adapter.createSubscription({
        ...request,
        params: { ...request.params, recovering },
      }),
    ).resolves.toEqual({ result: "unknown", errorCode: "stripe_unconfirmed" });
    expect(stripe.subscriptions.create).toHaveBeenCalledOnce();
  },
);

function manyItems(count: number) {
  const items = Array.from({ length: count }, (_, index) => ({
    line_id: `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`,
    amount_cents: 2000,
  }));

  const rows = items.map((entry, index) =>
    item(`si_${index}`, entry.line_id, entry.amount_cents),
  );

  const sub = {
    ...subscription,
    items: { data: rows.slice(0, 10), has_more: true },
  };

  return {
    params: { ...request.params, items },
    rows,
    sub,
  };
}

test.each([11, 20])(
  "recovers %i identical prices from complete, reordered subscription item pages",
  async (count) => {
    const { params, rows, sub } = manyItems(count);
    const listed = rows.toReversed();
    stripe.subscriptions.create.mockResolvedValueOnce(sub);
    stripe.subscriptionItems.list
      .mockResolvedValueOnce({ data: listed.slice(0, 10), has_more: true })
      .mockResolvedValueOnce({ data: listed.slice(10), has_more: false });
    const result = await adapter.createSubscription({ ...request, params });

    expect(result).toMatchObject({
      result: "succeeded",
      paymentIntentId: "pi_1",
      items: params.items.map(({ line_id }, index) => ({
        lineId: line_id,
        itemId: `si_${index}`,
        priceId: "price_1",
      })),
    });
    expect(stripe.subscriptions.create).toHaveBeenCalledOnce();
    expect(stripe.subscriptionItems.list).toHaveBeenCalledTimes(2);
    expect(stripe.subscriptionItems.list).toHaveBeenNthCalledWith(
      1,
      { subscription: "sub_1", limit: 20 },
      options,
    );
    expect(stripe.subscriptionItems.list).toHaveBeenNthCalledWith(
      2,
      {
        subscription: "sub_1",
        limit: 20,
        starting_after: entryAt(listed, 9).id,
      },
      options,
    );

    for (const [, opts] of stripe.subscriptionItems.list.mock.calls) {
      expect(opts).not.toHaveProperty("idempotencyKey");
    }
  },
);

test("verifies the changed item outside the embedded page by its frozen item ID", async () => {
  const { params, rows, sub } = manyItems(11);
  stripe.subscriptions.update.mockResolvedValueOnce(sub);
  stripe.subscriptionItems.list.mockResolvedValueOnce({
    data: rows.toReversed(),
    has_more: false,
  });
  const last = entryAt(params.items, 10);

  const result = await adapter.updateItemAmount({
    ...request,
    params: {
      sub_id: sub.id,
      currency: "usd",
      recurring_product_id: monthlyProduct.id,
      items: [{ ...last, item_id: "si_10" }],
    },
  });

  expect(result).toMatchObject({
    result: "succeeded",
    items: [{ lineId: last.line_id, itemId: "si_10" }],
  });
  expect(stripe.subscriptions.update).toHaveBeenCalledOnce();
  expect(stripe.subscriptionItems.list).toHaveBeenCalledExactlyOnceWith(
    { subscription: "sub_1", limit: 20 },
    options,
  );
});

test("stops reading pages at the original deadline and keeps a sent create uncertain", async () => {
  const { params, rows, sub } = manyItems(11);
  let budget = 5000;
  stripe.subscriptions.create.mockImplementationOnce(async () => {
    budget = 85;

    return sub;
  });
  stripe.subscriptionItems.list.mockImplementationOnce(async () => {
    budget = 0;

    return { data: rows.slice(0, 10), has_more: true };
  });
  await expect(
    adapter.createSubscription({
      ...request,
      params,
      remainingMs: () => budget,
    }),
  ).resolves.toEqual({ result: "unknown", errorCode: "stripe_unconfirmed" });
  expect(stripe.subscriptionItems.list).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.objectContaining({ timeout: 85 }),
  );
});

test("withholds confirmation for incomplete, ambiguous, mispriced or foreign item evidence", async () => {
  const { params, rows, sub } = manyItems(11);
  const last = entryAt(rows, 10);
  const first = rows.slice(0, 10);

  const invalid = [
    first,
    [...first, { ...last, metadata: {} }],
    [...first, { ...last, metadata: entryAt(first, 0).metadata }],
    [...first, { ...last, id: entryAt(first, 0).id }],
    [...first, { ...last, subscription: "sub_other" }],
    [...first, { ...last, price: { ...last.price, livemode: true } }],
    [...first, { ...last, price: { ...last.price, unit_amount: 1000 } }],
  ];

  for (const data of invalid) {
    stripe.subscriptions.create.mockResolvedValueOnce(sub);
    stripe.subscriptionItems.list.mockResolvedValueOnce({
      data,
      has_more: false,
    });
    await expect(
      adapter.createSubscription({ ...request, params }),
    ).resolves.toEqual({
      result: "unknown",
      errorCode: "stripe_unconfirmed",
    });
  }

  expect(stripe.subscriptionItems.list).toHaveBeenCalledTimes(invalid.length);
});

test("does not chase pages past the approved twenty-line limit", async () => {
  const { params, rows, sub } = manyItems(20);
  stripe.subscriptions.create.mockResolvedValueOnce(sub);
  stripe.subscriptionItems.list.mockResolvedValueOnce({
    data: rows,
    has_more: true,
  });
  await expect(
    adapter.createSubscription({ ...request, params }),
  ).resolves.toMatchObject({
    result: "unknown",
  });
  expect(stripe.subscriptionItems.list).toHaveBeenCalledOnce();
});

test("refuses a second transport send even if the first response was lost", async () => {
  const transport = vi.fn().mockRejectedValue(new Error("network unavailable"));
  const http = createOneSend(new AbortController().signal, transport);

  const send = () =>
    http.makeRequest("example.test", "443", "/", "POST", {}, "", "https", 5000);

  await expect(send()).rejects.toThrow("network unavailable");
  await expect(send()).rejects.toThrow("stripe_unconfirmed");
  expect(transport).toHaveBeenCalledOnce();
});

test("uses one connected call per key and binds the returned items by line, independent of order", async () => {
  const result = await adapter.createSubscription(request);

  const items: unknown = expect.arrayContaining([
    { lineId: line, itemId: "si_1", priceId: "price_1" },
    { lineId: fee, itemId: "si_2", priceId: "price_1" },
  ]);

  expect(result).toMatchObject({
    result: "succeeded",
    subscriptionId: "sub_1",
    latestInvoiceId: "in_1",
    paymentIntentId: "pi_1",
    items,
  });
  expect(stripe.products.create).toHaveBeenCalledWith(
    { id: monthlyProduct.id, name: "Monthly gift" },
    expect.objectContaining({
      idempotencyKey: `rec:${group}:create_product`,
      stripeAccount: "acct_A",
    }),
  );
  expect(stripe.customers.create).toHaveBeenCalledWith(
    {},
    expect.objectContaining({
      idempotencyKey: `rec:${group}:create_customer`,
      stripeAccount: "acct_A",
    }),
  );
  expect(stripe.subscriptions.create).toHaveBeenCalledExactlyOnceWith(
    {
      customer: "cus_1",
      payment_behavior: "default_incomplete",
      payment_settings: {
        payment_method_types: ["card"],
        save_default_payment_method: "on_subscription",
      },
      expand: ["latest_invoice.confirmation_secret", "latest_invoice.payments"],
      items: [
        {
          metadata: { asym_line: line },
          price_data: {
            product: monthlyProduct.id,
            currency: "usd",
            unit_amount: 2000,
            recurring: { interval: "month" },
          },
        },
        {
          metadata: { asym_line: fee },
          price_data: {
            product: monthlyProduct.id,
            currency: "usd",
            unit_amount: 3000,
            recurring: { interval: "month" },
          },
        },
      ],
    },
    expect.objectContaining({
      stripeAccount: "acct_A",
      idempotencyKey: request.idempotencyKey,
      maxNetworkRetries: 0,
    }),
  );
  expect(
    new Set(clients.mock.calls.map(([client]) => transportOf(client))).size,
  ).toBe(3);
});

test("requires an exact subscription item mapping and does not repeat customer creation", async () => {
  stripe.subscriptions.create.mockResolvedValue({
    ...subscription,
    items: { data: [item("si_1", line, 2000), item("si_2", line, 3000)] },
  });
  await expect(
    adapter.createSubscription({
      ...request,
      params: {
        ...request.params,
        customer_id: "cus_1",
        recurring_product_id: monthlyProduct.id,
      },
    }),
  ).resolves.toMatchObject({ result: "unknown" });
  expect(stripe.customers.create).not.toHaveBeenCalled();
  expect(stripe.products.create).not.toHaveBeenCalled();
});

test.each(["updateItemAmount", "setPaymentMethod"] as const)(
  "%s brings no gift back: the provider refuses it for a cancelled subscription, and nothing else is sent",
  async (change) => {
    stripe.setupIntents.retrieve.mockResolvedValue(verifiedSetup);
    stripe.subscriptions.update.mockRejectedValueOnce(
      new Stripe.errors.StripeInvalidRequestError({
        type: "invalid_request_error",
        code: "invalid_canceled_subscription_fields",
        statusCode: 400,
        message:
          "A canceled subscription can only update its cancellation_details and metadata.",
      }),
    );

    await expect(
      adapter[change]({
        ...request,
        params:
          change === "setPaymentMethod"
            ? cardChange
            : {
                sub_id: "sub_1",
                currency: "usd",
                recurring_product_id: monthlyProduct.id,
                items: [{ line_id: line, item_id: "si_1", amount_cents: 4000 }],
              },
      }),
    ).resolves.toEqual({
      result: "unknown",
      errorCode: "stripe_unconfirmed",
    });
    expect(stripe.subscriptions.update).toHaveBeenCalledOnce();
    expect(stripe.subscriptions.update.mock.calls[0]?.[0]).toBe("sub_1");

    for (const send of [
      stripe.subscriptions.create,
      stripe.subscriptions.cancel,
      stripe.invoices.update,
      stripe.customers.create,
      stripe.products.create,
      stripe.setupIntents.create,
    ]) {
      expect(send).not.toHaveBeenCalled();
    }
  },
);

test("changes only the named item without proration, then saves a card without billing the failed invoice", async () => {
  const params = {
    sub_id: "sub_1",
    currency: "usd",
    recurring_product_id: monthlyProduct.id,
    items: [{ line_id: line, item_id: "si_1", amount_cents: 4000 }],
  };

  stripe.subscriptions.update.mockResolvedValue({
    ...subscription,
    items: { data: [item("si_1", line, 4000)] },
    default_payment_method: "pm_1",
  });
  await expect(
    adapter.updateItemAmount({ ...request, params }),
  ).resolves.toMatchObject({
    result: "succeeded",
  });
  expect(stripe.subscriptions.update).toHaveBeenCalledWith(
    "sub_1",
    {
      proration_behavior: "none",
      items: [
        {
          id: "si_1",
          price_data: {
            product: monthlyProduct.id,
            currency: "usd",
            unit_amount: 4000,
            recurring: { interval: "month" },
          },
        },
      ],
    },
    options,
  );
  stripe.setupIntents.retrieve.mockResolvedValue(verifiedSetup);
  const cardKey = `rec:${group}:pm:55555555-5555-4555-8555-555555555555:set_pm`;
  await expect(
    adapter.setPaymentMethod({
      ...request,
      idempotencyKey: cardKey,
      params: cardChange,
    }),
  ).resolves.toMatchObject({ result: "succeeded" });
  const anyKey: unknown = expect.anything();
  expect(stripe.setupIntents.retrieve).toHaveBeenCalledWith(
    "seti_1",
    { expand: ["payment_method"] },
    expect.not.objectContaining({ idempotencyKey: anyKey }),
  );
  expect(stripe.subscriptions.update).toHaveBeenLastCalledWith(
    "sub_1",
    { proration_behavior: "none", default_payment_method: "pm_1" },
    expect.objectContaining({
      stripeAccount: input.account,
      maxNetworkRetries: 0,
      idempotencyKey: cardKey,
    }),
  );
  expect(stripe.invoices.update).not.toHaveBeenCalled();
});

test("refuses a card change at once unless the stored setup succeeded for the gift's own customer and names the same card", async () => {
  type CardParams = Parameters<typeof adapter.setPaymentMethod>[0]["params"];

  const cases: [CardParams, unknown][] = [
    [cardChange, { ...verifiedSetup, status: "requires_payment_method" }],
    [cardChange, { ...verifiedSetup, customer: "cus_other" }],
    [
      cardChange,
      {
        ...verifiedSetup,
        payment_method: { id: "pm_1", customer: "cus_other" },
      },
    ],
    [cardChange, { ...verifiedSetup, payment_method: "pm_1" }],
    [{ ...cardChange, pm_id: "pm_caller" }, verifiedSetup],
    [{ ...cardChange, setup_intent_id: undefined }, verifiedSetup],
    [
      cardChange,
      Object.assign(new Error("No such setupintent"), {
        type: "StripeInvalidRequestError",
        code: "resource_missing",
        statusCode: 404,
      }),
    ],
  ];

  for (const [params, setup] of cases) {
    stripe.setupIntents.retrieve.mockReset();

    if (setup instanceof Error) {
      stripe.setupIntents.retrieve.mockRejectedValue(setup);
    } else {
      stripe.setupIntents.retrieve.mockResolvedValue(setup);
    }

    await expect(
      adapter.setPaymentMethod({ ...request, params }),
    ).resolves.toEqual({
      result: "refused",
      errorCode: "setup_unverified",
    });
  }

  expect(stripe.subscriptions.update).not.toHaveBeenCalled();

  stripe.setupIntents.retrieve.mockReset();
  stripe.setupIntents.retrieve.mockRejectedValue(new Error("network"));
  await expect(
    adapter.setPaymentMethod({ ...request, params: cardChange }),
  ).resolves.toMatchObject({ result: "not_performed" });
  expect(stripe.subscriptions.update).not.toHaveBeenCalled();
});

test("reports an unsent card change when the setup lookup uses the remaining budget", async () => {
  let budget = 5000;
  stripe.setupIntents.retrieve.mockImplementationOnce(async () => {
    budget = 0.5;

    return verifiedSetup;
  });

  const result = await adapter.setPaymentMethod({
    ...request,
    params: cardChange,
    remainingMs: () => budget,
  });

  expect(stripe.setupIntents.retrieve).toHaveBeenCalledOnce();
  expect(stripe.subscriptions.update).not.toHaveBeenCalled();
  expect(result).toEqual({
    result: "not_performed",
    errorCode: "lease_budget_spent",
  });
});

test("keeps a card change uncertain if the subscription write loses its reply", async () => {
  stripe.setupIntents.retrieve.mockResolvedValueOnce(verifiedSetup);
  stripe.subscriptions.update.mockRejectedValueOnce(new Error("network"));

  await expect(
    adapter.setPaymentMethod({ ...request, params: cardChange }),
  ).resolves.toMatchObject({ result: "unknown" });
  expect(stripe.subscriptions.update).toHaveBeenCalledOnce();
});

test("turns off automatic collection and cancels without a final invoice", async () => {
  stripe.invoices.update.mockResolvedValue({
    id: "in_1",
    livemode: false,
    auto_advance: false,
    next_payment_attempt: null,
  });
  await expect(
    adapter.disableInvoiceAutoAdvance({
      ...request,
      params: { invoice_id: "in_1" },
    }),
  ).resolves.toMatchObject({ result: "succeeded" });
  expect(stripe.invoices.update).toHaveBeenCalledWith(
    "in_1",
    { auto_advance: false },
    options,
  );
  stripe.subscriptions.cancel.mockResolvedValue({
    ...subscription,
    status: "canceled",
  });
  await expect(
    adapter.cancelSubscription({
      ...request,
      params: { sub_id: "sub_1" },
    }),
  ).resolves.toMatchObject({ result: "succeeded" });
  expect(stripe.subscriptions.cancel).toHaveBeenCalledWith(
    "sub_1",
    { invoice_now: false, prorate: false },
    options,
  );
});

test("passes a parameters object before connected retrieval options and keeps confirmation data out of payment reads", async () => {
  stripe.setupIntents.create.mockResolvedValue({
    id: "seti_1",
    livemode: false,
    client_secret: "opaque",
  });
  await adapter.createSetupIntent({
    ...input,
    customerId: "cus_1",
    idempotencyKey: "rec_setup:test",
  });
  expect(stripe.setupIntents.create).toHaveBeenCalledWith(
    { customer: "cus_1", payment_method_types: ["card"], usage: "off_session" },
    options,
  );
  stripe.setupIntents.retrieve.mockResolvedValue({
    id: "seti_1",
    livemode: false,
  });
  await adapter.retrieveSetupIntent({ ...input, setupIntentId: "seti_1" });
  expect(stripe.setupIntents.retrieve).toHaveBeenCalledWith(
    "seti_1",
    {},
    options,
  );
  stripe.invoices.retrieve.mockResolvedValue({
    id: "in_1",
    livemode: false,
    payments: { data: [] },
  });
  await adapter.retrieveInvoiceWithPayments({ ...input, invoiceId: "in_1" });
  expect(stripe.invoices.retrieve).toHaveBeenCalledWith(
    "in_1",
    {
      expand: [
        "payments",
        "payments.data.payment.payment_intent",
        "parent.subscription_details.subscription.default_payment_method",
      ],
    },
    options,
  );
  stripe.invoices.retrieve.mockResolvedValue({
    id: "in_1",
    livemode: false,
    confirmation_secret: { client_secret: "opaque" },
  });
  await expect(
    adapter.retrieveInvoiceClientSecret({ ...input, invoiceId: "in_1" }),
  ).resolves.toBe("opaque");
  expect(stripe.invoices.retrieve).toHaveBeenLastCalledWith(
    "in_1",
    { expand: ["confirmation_secret"] },
    options,
  );
});

test("reads the rest of a paid invoice's lines when its own list is cut short (AL-3339 ISM-28)", async () => {
  const first = { id: "il_1", amount: 100 };
  const all = [first, { id: "il_2", amount: 200 }];

  stripe.invoices.retrieve.mockResolvedValue({
    id: "in_1",
    livemode: false,
    lines: { object: "list", has_more: true, data: [first] },
  });
  stripe.invoices.listLineItems.mockResolvedValue({
    object: "list",
    has_more: false,
    data: all,
  });

  await expect(
    adapter.retrieveInvoiceWithPayments({ ...input, invoiceId: "in_1" }),
  ).resolves.toMatchObject({
    id: "in_1",
    lines: { has_more: false, data: all },
  });
  expect(stripe.invoices.listLineItems).toHaveBeenCalledWith(
    "in_1",
    { limit: 100 },
    options,
  );

  stripe.invoices.listLineItems.mockResolvedValue({
    object: "list",
    has_more: true,
    data: all,
  });

  await expect(
    adapter.retrieveInvoiceWithPayments({ ...input, invoiceId: "in_1" }),
  ).resolves.toMatchObject({ lines: { has_more: true, data: [first] } });

  stripe.invoices.listLineItems.mockRejectedValue(new Error("timeout"));

  await expect(
    adapter.retrieveInvoiceWithPayments({ ...input, invoiceId: "in_1" }),
  ).rejects.toThrow("stripe_unconfirmed");
});

const savedCard = {
  id: "pm_1",
  object: "payment_method",
  type: "card",
  customer: "cus_1",
  billing_details: { name: "Private Name" },
  card: {
    brand: "visa",
    last4: "4242",
    exp_month: 1,
    exp_year: 2027,
    fingerprint: "PrivatePrint",
    country: "US",
  },
};

const cardOnly = {
  id: "pm_1",
  type: "card",
  card: { brand: "visa", last4: "4242", exp_month: 1, exp_year: 2027 },
};

const paidInvoice = (paidWith: unknown, saved: unknown) => ({
  id: "in_1",
  livemode: false,
  parent: {
    subscription_details: {
      subscription: { id: "sub_1", default_payment_method: saved },
    },
  },
  payments: {
    data: [
      {
        status: "paid",
        payment: {
          type: "payment_intent",
          payment_intent: {
            id: "pi_1",
            client_secret: "opaque",
            payment_method: paidWith,
          },
        },
      },
    ],
  },
});

const readPayments = {
  data: [
    {
      status: "paid",
      payment: { type: "payment_intent", payment_intent: "pi_1" },
    },
  ],
};

test.each([
  ["the saved card", "pm_1", savedCard, { payment_method: cardOnly }],
  [
    "a bank account",
    "pm_1",
    { id: "pm_1", type: "us_bank_account" },
    { payment_method: { id: "pm_1", type: "us_bank_account" } },
  ],
  [
    "a card with a malformed expiry",
    "pm_1",
    { ...savedCard, card: { ...savedCard.card, exp_month: 13 } },
    { payment_method: { id: "pm_1", type: "card" } },
  ],
  [
    "another method than the saved one",
    "pm_2",
    savedCard,
    { payment_method: cardOnly },
  ],
  ["no saved method", "pm_1", null, { payment_method: { id: "pm_1" } }],
  ["no payment method", null, savedCard, { payment_method: cardOnly }],
  ["no payment method and none saved", null, null, {}],
])(
  "an invoice paid with %s names only what a gift keeps",
  async (_, paidWith, saved, expected) => {
    stripe.invoices.retrieve.mockResolvedValue(paidInvoice(paidWith, saved));

    const invoice = await adapter.retrieveInvoiceWithPayments({
      ...input,
      invoiceId: "in_1",
    });

    expect(invoice).toEqual({
      id: "in_1",
      livemode: false,
      payments: readPayments,
      ...expected,
    });
  },
);

test.each<[number, Error]>([
  [
    400,
    new Stripe.errors.StripeInvalidRequestError({
      type: "invalid_request_error",
      message: "This property of in_1 cannot be expanded.",
      statusCode: 400,
    }),
  ],
  [
    403,
    new Stripe.errors.StripePermissionError({
      type: "invalid_request_error",
      message: "This key cannot read payment methods of acct_A.",
      statusCode: 403,
    }),
  ],
])(
  "reads the payments alone when the provider refuses the card with %i",
  async (status, refusal) => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    stripe.invoices.retrieve
      .mockRejectedValueOnce(refusal)
      .mockResolvedValueOnce({
        id: "in_1",
        livemode: false,
        payments: readPayments,
      });
    await expect(
      adapter.retrieveInvoiceWithPayments({ ...input, invoiceId: "in_1" }),
    ).resolves.toEqual({ id: "in_1", livemode: false, payments: readPayments });
    expect(stripe.invoices.retrieve).toHaveBeenLastCalledWith(
      "in_1",
      { expand: ["payments"] },
      options,
    );
    expect(warnings.mock.calls).toEqual([
      ["[recurring] invoice_card_read_refused", { status }],
    ]);
  },
);

test.each([401, 429, 500])(
  "a provider answer of %i is left to the retry",
  async (statusCode) => {
    stripe.invoices.retrieve.mockRejectedValue(
      Stripe.errors.StripeError.generate({
        type: "api_error",
        message: "refused",
        statusCode,
      }),
    );
    await expect(
      adapter.retrieveInvoiceWithPayments({ ...input, invoiceId: "in_1" }),
    ).rejects.toThrow("refused");
    expect(stripe.invoices.retrieve).toHaveBeenCalledOnce();
  },
);

type FailedStep = [
  step: string,
  otherCode: string,
  result: "unknown" | "not_performed",
  failing: ReturnType<typeof vi.fn>,
  send: () => ReturnType<typeof adapter.cancelSubscription>,
];

test.each<FailedStep>([
  [
    "a new gift's product",
    "stripe_unconfirmed",
    "unknown",
    stripe.products.create,
    () => adapter.createSubscription(request),
  ],
  [
    "a new gift's customer",
    "stripe_unconfirmed",
    "unknown",
    stripe.customers.create,
    () => adapter.createSubscription(request),
  ],
  [
    "a new gift's subscription",
    "stripe_unconfirmed",
    "unknown",
    stripe.subscriptions.create,
    () => adapter.createSubscription(request),
  ],
  [
    "the next page of a new gift's items",
    "stripe_unconfirmed",
    "unknown",
    stripe.subscriptionItems.list,
    () => {
      const { params, sub } = manyItems(11);
      stripe.subscriptions.create.mockResolvedValueOnce(sub);

      return adapter.createSubscription({ ...request, params });
    },
  ],
  [
    "the search for a gift already made",
    "stripe_unconfirmed",
    "unknown",
    stripe.events.list,
    () => {
      vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));

      return adapter.createSubscription(retry);
    },
  ],
  [
    "a new amount",
    "stripe_unconfirmed",
    "unknown",
    stripe.subscriptions.update,
    () =>
      adapter.updateItemAmount({
        ...request,
        params: {
          sub_id: "sub_1",
          currency: "usd",
          recurring_product_id: monthlyProduct.id,
          items: [{ line_id: line, item_id: "si_1", amount_cents: 4000 }],
        },
      }),
  ],
  [
    "the check of a new card",
    "setup_unavailable",
    "not_performed",
    stripe.setupIntents.retrieve,
    () => adapter.setPaymentMethod({ ...request, params: cardChange }),
  ],
  [
    "the change to a new card",
    "stripe_unconfirmed",
    "unknown",
    stripe.subscriptions.update,
    () => {
      stripe.setupIntents.retrieve.mockResolvedValueOnce(verifiedSetup);

      return adapter.setPaymentMethod({ ...request, params: cardChange });
    },
  ],
  [
    "a stop",
    "stripe_unconfirmed",
    "unknown",
    stripe.subscriptions.cancel,
    () =>
      adapter.cancelSubscription({ ...request, params: { sub_id: "sub_1" } }),
  ],
  [
    "the end of an invoice's automatic retries",
    "stripe_unconfirmed",
    "unknown",
    stripe.invoices.update,
    () =>
      adapter.disableInvoiceAutoAdvance({
        ...request,
        params: { invoice_id: "in_1" },
      }),
  ],
])(
  "names a refused key (401) at %s and changes nothing else in the answer; a 403 or a 500 is answered as before",
  async (_step, otherCode, result, failing, send) => {
    const answers = [];

    for (const statusCode of [401, 403, 500]) {
      failing.mockRejectedValueOnce(
        Stripe.errors.StripeError.generate({
          type: "invalid_request_error",
          message: "private provider data",
          statusCode,
        }),
      );
      answers.push(await send());
    }

    expect(answers).toEqual([
      { result, errorCode: "stripe_authentication" },
      { result, errorCode: otherCode },
      { result, errorCode: otherCode },
    ]);
  },
);

test.each([401, 403])(
  "hands on a key refused with %i at a later page of an invoice's lines",
  async (statusCode) => {
    stripe.invoices.retrieve.mockResolvedValue({
      id: "in_1",
      livemode: false,
      lines: { object: "list", has_more: true, data: [{ id: "il_1" }] },
    });
    stripe.invoices.listLineItems.mockRejectedValue(
      Stripe.errors.StripeError.generate({
        type: "invalid_request_error",
        message: "private provider data",
        statusCode,
      }),
    );

    await expect(
      adapter.retrieveInvoiceWithPayments({ ...input, invoiceId: "in_1" }),
    ).rejects.toMatchObject({ statusCode });
  },
);

test("an unavailable provider is not asked a second time", async () => {
  stripe.invoices.retrieve.mockRejectedValue(new Error("offline"));
  await expect(
    adapter.retrieveInvoiceWithPayments({ ...input, invoiceId: "in_1" }),
  ).rejects.toThrow("offline");
  expect(stripe.invoices.retrieve).toHaveBeenCalledOnce();
});

test("a confirmed card change answers with the new card, or without details when there are none", async () => {
  stripe.subscriptions.update.mockResolvedValue({
    id: "sub_1",
    livemode: false,
    default_payment_method: "pm_1",
  });
  stripe.setupIntents.retrieve
    .mockResolvedValueOnce({ ...verifiedSetup, payment_method: savedCard })
    .mockResolvedValueOnce(verifiedSetup);
  await expect(
    adapter.setPaymentMethod({ ...request, params: cardChange }),
  ).resolves.toEqual({
    result: "succeeded",
    providerObjectId: "sub_1",
    paymentMethod: cardOnly,
  });
  await expect(
    adapter.setPaymentMethod({ ...request, params: cardChange }),
  ).resolves.toEqual({ result: "succeeded", providerObjectId: "sub_1" });
});

test("stops between calls when time runs out and never leaks a provider exception", async () => {
  const remainingMs = vi.fn().mockReturnValueOnce(2000).mockReturnValue(0);
  await expect(
    adapter.createSubscription({ ...request, remainingMs }),
  ).resolves.not.toHaveProperty("result", "succeeded");
  expect(stripe.subscriptions.create).not.toHaveBeenCalled();
  stripe.products.create.mockRejectedValue(new Error("private provider data"));
  await expect(adapter.createSubscription(request)).resolves.toEqual({
    result: "unknown",
    errorCode: "stripe_unconfirmed",
  });
});
