import { beforeEach, expect, it, vi } from "vitest";

import {
  createOneSend,
  createStripeRecurringAdapter,
} from "../../../../../../packages/api/src/donate/recurring-operations/stripe-adapter";

const stripe = vi.hoisted(() => ({
  products: { create: vi.fn() },
  customers: { create: vi.fn() },
  subscriptions: { create: vi.fn(), update: vi.fn(), cancel: vi.fn() },
  invoices: { retrieve: vi.fn(), update: vi.fn() },
  setupIntents: { create: vi.fn(), retrieve: vi.fn() },
}));

const clients = vi.hoisted(() => vi.fn(() => stripe));

vi.mock("../../../../../../packages/api/src/stripe/client", () => ({
  createStripeClient: clients,
}));

vi.mock("../../../../../../packages/api/src/stripe/test-mode-key", () => ({
  assertStripeTestModeKey: vi.fn(),
}));

const group = "11111111-1111-4111-8111-111111111111";
const line = "22222222-2222-4222-8222-222222222222";
const fee = "33333333-3333-4333-8333-333333333333";
const input = { account: "acct_A", timeoutMs: 5000 };

const options = expect.objectContaining({
  stripeAccount: input.account,
  maxNetworkRetries: 0,
});

const request = {
  ...input,
  idempotencyKey: `rec:${group}:create_subscription`,
  params: {
    group_id: group,
    currency: "usd",
    items: [
      { line_id: line, amount_cents: 2000 },
      { line_id: fee, amount_cents: 3000 },
    ],
  },
};

const item = (id: string, lineId: string, amount: number) => ({
  id,
  metadata: { asym_line: lineId },
  price: {
    id: "price_1",
    unit_amount: amount,
    currency: "usd",
    product: "prod_1",
  },
});

const subscription = {
  id: "sub_1",
  livemode: false,
  status: "incomplete",
  customer: "cus_1",
  latest_invoice: {
    id: "in_1",
    payments: { data: [{ payment: { payment_intent: "pi_1" } }] },
  },
  items: { data: [item("si_2", fee, 3000), item("si_1", line, 2000)] },
};

const adapter = createStripeRecurringAdapter({ secretKey: "" });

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
  stripe.products.create.mockResolvedValue({ id: "prod_1", livemode: false });
  stripe.customers.create.mockResolvedValue({ id: "cus_1", livemode: false });
  stripe.subscriptions.create.mockResolvedValue(subscription);
});

it("refuses a second transport send even if the first response was lost", async () => {
  const transport = vi.fn().mockRejectedValue(new Error("network unavailable"));
  const http = createOneSend(new AbortController().signal, transport);

  const send = () =>
    http.makeRequest("example.test", "443", "/", "POST", {}, "", "https", 5000);

  await expect(send()).rejects.toThrow();
  await expect(send()).rejects.toThrow();
  expect(transport).toHaveBeenCalledOnce();
});

it("uses one connected call per key and binds the returned items by line, independent of order", async () => {
  expect(await adapter.createSubscription(request)).toMatchObject({
    result: "succeeded",
    subscriptionId: "sub_1",
    latestInvoiceId: "in_1",
    paymentIntentId: "pi_1",
    items: expect.arrayContaining([
      { lineId: line, itemId: "si_1", priceId: "price_1" },
      { lineId: fee, itemId: "si_2", priceId: "price_1" },
    ]),
  });
  expect(stripe.products.create).toHaveBeenCalledWith(
    { name: "Monthly gift" },
    expect.objectContaining({
      idempotencyKey: "acct:acct_A:false:recurring_product",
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
            product: "prod_1",
            currency: "usd",
            unit_amount: 2000,
            recurring: { interval: "month" },
          },
        },
        {
          metadata: { asym_line: fee },
          price_data: {
            product: "prod_1",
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
    new Set(
      vi
        .mocked(clients)
        .mock.calls.map(
          (args: unknown[]) => (args[1] as { httpClient: unknown }).httpClient,
        ),
    ).size,
  ).toBe(3);
});

it("requires an exact subscription item mapping and does not repeat customer creation", async () => {
  stripe.subscriptions.create.mockResolvedValue({
    ...subscription,
    items: { data: [item("si_1", line, 2000), item("si_2", line, 3000)] },
  });
  expect(
    await adapter.createSubscription({
      ...request,
      params: {
        ...request.params,
        customer_id: "cus_1",
        recurring_product_id: "prod_1",
      },
    }),
  ).toMatchObject({ result: "unknown" });
  expect(stripe.customers.create).not.toHaveBeenCalled();
  expect(stripe.products.create).not.toHaveBeenCalled();
});

it("changes only the named item without proration, then saves a card without billing the failed invoice", async () => {
  const params = {
    sub_id: "sub_1",
    currency: "usd",
    recurring_product_id: "prod_1",
    items: [{ line_id: line, item_id: "si_1", amount_cents: 4000 }],
  };

  stripe.subscriptions.update.mockResolvedValue({
    ...subscription,
    items: { data: [item("si_1", line, 4000)] },
    default_payment_method: "pm_1",
  });
  expect(await adapter.updateItemAmount({ ...request, params })).toMatchObject({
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
            product: "prod_1",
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
  expect(
    await adapter.setPaymentMethod({ ...request, params: cardChange }),
  ).toMatchObject({ result: "succeeded" });
  expect(stripe.setupIntents.retrieve).toHaveBeenCalledWith(
    "seti_1",
    { expand: ["payment_method"] },
    expect.not.objectContaining({ idempotencyKey: expect.anything() }),
  );
  expect(stripe.subscriptions.update).toHaveBeenLastCalledWith(
    "sub_1",
    { proration_behavior: "none", default_payment_method: "pm_1" },
    options,
  );
  expect(stripe.invoices.update).not.toHaveBeenCalled();
});

it("refuses a card change at once unless the stored setup succeeded for the gift's own customer and names the same card", async () => {
  const cases: [Record<string, unknown>, unknown][] = [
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

    expect(await adapter.setPaymentMethod({ ...request, params })).toEqual({
      result: "refused",
      errorCode: "setup_unverified",
    });
  }

  expect(stripe.subscriptions.update).not.toHaveBeenCalled();

  stripe.setupIntents.retrieve.mockReset();
  stripe.setupIntents.retrieve.mockRejectedValue(new Error("network"));
  expect(
    await adapter.setPaymentMethod({ ...request, params: cardChange }),
  ).toMatchObject({ result: "not_performed" });
  expect(stripe.subscriptions.update).not.toHaveBeenCalled();
});

it("reports an unsent card change when the setup lookup uses the remaining budget", async () => {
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

it("keeps a card change uncertain if the subscription write loses its reply", async () => {
  stripe.setupIntents.retrieve.mockResolvedValueOnce(verifiedSetup);
  stripe.subscriptions.update.mockRejectedValueOnce(new Error("network"));

  expect(
    await adapter.setPaymentMethod({ ...request, params: cardChange }),
  ).toMatchObject({ result: "unknown" });
  expect(stripe.subscriptions.update).toHaveBeenCalledOnce();
});

it("turns off automatic collection and cancels without a final invoice", async () => {
  stripe.invoices.update.mockResolvedValue({
    id: "in_1",
    livemode: false,
    auto_advance: false,
    next_payment_attempt: null,
  });
  expect(
    await adapter.disableInvoiceAutoAdvance({
      ...request,
      params: { invoice_id: "in_1" },
    }),
  ).toMatchObject({ result: "succeeded" });
  expect(stripe.invoices.update).toHaveBeenCalledWith(
    "in_1",
    { auto_advance: false },
    options,
  );
  stripe.subscriptions.cancel.mockResolvedValue({
    ...subscription,
    status: "canceled",
  });
  expect(
    await adapter.cancelSubscription({
      ...request,
      params: { sub_id: "sub_1" },
    }),
  ).toMatchObject({ result: "succeeded" });
  expect(stripe.subscriptions.cancel).toHaveBeenCalledWith(
    "sub_1",
    { invoice_now: false, prorate: false },
    options,
  );
});

it("passes a parameters object before connected retrieval options and keeps confirmation data out of payment reads", async () => {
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
    { expand: ["payments"] },
    options,
  );
  stripe.invoices.retrieve.mockResolvedValue({
    id: "in_1",
    livemode: false,
    confirmation_secret: { client_secret: "opaque" },
  });
  expect(
    await adapter.retrieveInvoiceClientSecret({ ...input, invoiceId: "in_1" }),
  ).toBe("opaque");
  expect(stripe.invoices.retrieve).toHaveBeenLastCalledWith(
    "in_1",
    { expand: ["confirmation_secret"] },
    options,
  );
});

it("stops between calls when time runs out and never leaks a provider exception", async () => {
  const remainingMs = vi.fn().mockReturnValueOnce(2000).mockReturnValue(0);
  expect(
    await adapter.createSubscription({ ...request, remainingMs }),
  ).not.toHaveProperty("result", "succeeded");
  expect(stripe.subscriptions.create).not.toHaveBeenCalled();
  stripe.products.create.mockRejectedValue(new Error("private provider data"));
  expect(await adapter.createSubscription(request)).toEqual({
    result: "unknown",
    errorCode: "stripe_unconfirmed",
  });
});
